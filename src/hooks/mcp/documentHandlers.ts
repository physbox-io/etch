import { useStore } from '../../store/useStore';
import { exportToSVGString } from '../../utils/svgParser';
import { importSVG } from '../../utils/svgImporter';
import { placeUnscaled } from '../../utils/svgHandoff';
import { resolveSheetedSvg, splitIntoSheets, type DeclaredSheetSpec } from '../../utils/sheetedSvg';
import { generateGCode, type GCodeOptions } from '../../utils/gcodeExporter';
import { CLIP_ART_INDEX } from '../../utils/clipArtLibrary';
import { DITHER_LABELS } from '../../utils/imageProcessor';
import { jobTools, machineKind, toolCatalog } from '../../utils/tooling';
import { materialCatalog } from '../../utils/materials';
import { BOOLEAN_OP_LABEL } from '../../utils/booleanOps';
import { BRUSH_PROFILES } from '../../utils/sweepPath';
import { hasFreshOutline } from '../../utils/textVectorizer';
import { buildSnapshotSvg, rasterizeSvg } from '../../utils/svgSnapshot';
import { getBedBBox, bedBoxOfAll, isOutsideStock } from '../../utils/geom';
import { ORNAMENTS } from '../../utils/ornaments';
import { cutTopologyProblems } from '../../utils/cutTopology';
import type { EtchDocument } from '../../types/etch';
import {
  asNonEmptyString,
  asNumber,
  asRecord,
  asString,
  registerAliases,
  round3,
  type MCPHandler,
} from './types';

const getState: MCPHandler = (_msg, store) => ({
  ok: true,
  document: store.document,
  selectedIds: store.selectedIds,
  activeTool: store.activeTool,
  elementCount: store.document.elements.length,
});

const setDocument: MCPHandler = (msg, store) => {
  const doc = asRecord(msg.document);
  if (!doc) return { ok: false, error: 'document is required' };

  // Merged onto the current document rather than replacing it outright:
  // an agent that only wants to resize the stock or switch machine sends
  // those fields alone, and dropping the layers it left out would leave
  // nothing to cut. sanitizeDoc in the store repairs whatever is left.
  const merged = { ...store.document, ...doc } as EtchDocument;
  if (doc.machine === 'cnc' && !Array.isArray(doc.tools) && (!merged.tools || merged.tools.length <= 1)) {
    merged.tools = store.cncTools;
  }
  store.setDocument(merged);
  const next = useStore.getState().document;
  return { ok: true, elementCount: next.elements.length, document: next };
};

/*
  The lightweight read, and the one to reach for first.

  etch_get_state hands back the whole document, and that document carries
  every path's `d` string and every imported picture's base64 — a sheet with
  one photograph on it runs to megabytes, most of which tells an agent
  nothing it can act on. This is the shape of the job: what is on it, how big
  each thing is, where it sits, and which layer will machine it.
*/
const getSummary: MCPHandler = (_msg, store) => {
  const doc = store.document;
  const byLayer = new Map<string, number>();
  for (const el of doc.elements) byLayer.set(el.layerId, (byLayer.get(el.layerId) || 0) + 1);

  return {
    ok: true,
    document: {
      name: doc.name,
      stock: { width: doc.width, height: doc.height, units: 'mm' },
      material: doc.material,
      stockThickness: doc.stockThickness,
      machine: doc.machine,
      origin: doc.origin,
      hasNoteCard: Boolean(doc.notecard),
    },
    layers: doc.layers.map((l) => ({
      id: l.id,
      name: l.name,
      operation: l.operation,
      visible: l.visible,
      locked: l.locked,
      elementCount: byLayer.get(l.id) || 0,
    })),
    /*
     * Which elements make up one thing. Omitted entirely when nothing is
     * grouped, rather than sent as an empty array, so the common summary
     * does not grow a line that says nothing — and so an agent reading one
     * can tell "no objects" from "this build has no objects".
     */
    ...((doc.objects ?? []).length
      ? {
          objects: doc.objects!.map((o) => ({
            id: o.id,
            name: o.name,
            elementIds: doc.elements.filter((el) => el.objectId === o.id).map((el) => el.id),
          })),
        }
      : {}),
    elements: doc.elements.map((el) => {
      const b = getBedBBox(el);
      return {
        id: el.id,
        name: el.name,
        type: el.type,
        layerId: el.layerId,
        // Rounded to a micron: these are millimetres, and a reader chasing
        // float noise at the 12th decimal is reading nothing.
        x: round3(b.minX),
        y: round3(b.minY),
        width: round3(b.width),
        height: round3(b.height),
        rotation: el.rotation || 0,
        ...(el.objectId ? { objectId: el.objectId } : {}),
        ...(el.type === 'text' ? { text: (el as { text?: string }).text } : {}),
        ...(el.sweep ? { sweep: { widths: el.sweep.widths, cap: el.sweep.cap ?? 'round' } } : {}),
      };
    }),
    extent: (() => {
      const box = bedBoxOfAll(doc.elements);
      if (!box) return null;
      return {
        x: round3(box.minX),
        y: round3(box.minY),
        width: round3(box.maxX - box.minX),
        height: round3(box.maxY - box.minY),
      };
    })(),
    elementCount: doc.elements.length,
  };
};

/*
  The pre-flight check, and the counterpart to Mesh's collision check: the
  faults that make a job come out wrong but leave the canvas looking fine.
  Every one of these still exports happily to G-code, which is exactly why
  they are worth being told about before the machine runs.
*/
const validateDocument: MCPHandler = (_msg, store) => {
  const doc = store.document;
  const layerIds = new Set(doc.layers.map((l) => l.id));
  const problems: { severity: 'error' | 'warning'; elementId?: string; message: string }[] = [];

  for (const el of doc.elements) {
    if (!layerIds.has(el.layerId)) {
      problems.push({
        severity: 'error',
        elementId: el.id,
        message: `'${el.name || el.id}' is on layer '${el.layerId}', which does not exist — it has no operation, speed or power and will not machine.`,
      });
      continue;
    }
    if (isOutsideStock(el, doc.width, doc.height)) {
      problems.push({
        severity: 'error',
        elementId: el.id,
        message: `'${el.name || el.id}' extends past the ${doc.width}x${doc.height}mm stock. It is still exported, so the machine will drive to coordinates with no material under them.`,
      });
    }
    const layer = doc.layers.find((l) => l.id === el.layerId)!;
    if (!layer.visible) {
      problems.push({
        severity: 'warning',
        elementId: el.id,
        message: `'${el.name || el.id}' is on hidden layer '${layer.name}'. Hiding is a view setting, not an exclusion — it will still be cut.`,
      });
    }
    const b = getBedBBox(el);
    if (b.width < 0.01 && b.height < 0.01) {
      problems.push({
        severity: 'warning',
        elementId: el.id,
        message: `'${el.name || el.id}' is smaller than 0.01mm in both directions — most likely a stray click rather than geometry.`,
      });
    }
    if (el.type === 'text' && layer.operation !== 'ghost' && !hasFreshOutline(el)) {
      problems.push({
        severity: 'warning',
        elementId: el.id,
        message: `'${el.name || el.id}' has no vector outline yet and will be skipped by G-code generation — convert it to outlines before exporting.`,
      });
    }
  }

  if (doc.machine === 'cnc') {
    const layerMap = new Map(doc.layers.map((l) => [l.id, l]));
    const pockets = doc.elements
      .filter((el) => {
        const l = layerMap.get(el.layerId);
        return l && l.operation === 'fill' && l.zDepth > 0;
      })
      .map((el) => ({
        el,
        zDepth: layerMap.get(el.layerId)!.zDepth,
        box: getBedBBox(el),
      }));
    if (pockets.length > 0) {
      for (const el of doc.elements) {
        const l = layerMap.get(el.layerId);
        if (!l || l.operation !== 'etch' || !(l.zDepth > 0)) continue;
        const eb = getBedBBox(el);
        if (eb.width <= 0 && eb.height <= 0) continue;
        const covering = pockets.find(
          (p) =>
            p.zDepth > l.zDepth &&
            eb.minX >= p.box.minX - 0.01 &&
            eb.minY >= p.box.minY - 0.01 &&
            eb.minX + eb.width <= p.box.minX + p.box.width + 0.01 &&
            eb.minY + eb.height <= p.box.minY + p.box.height + 0.01
        );
        if (covering) {
          problems.push({
            severity: 'warning',
            elementId: el.id,
            message: `'${el.name || el.id}' (${l.zDepth}mm etch) lies inside deeper pocket '${covering.el.name || covering.el.id}' (${covering.zDepth}mm fill) — the pocket pass will mill away the engraving.`,
          });
        }
      }
    }
  }

  for (const layer of doc.layers) {
    // Only when the stock thickness is actually set — an unset thickness is
    // its own problem and not one to report as a shallow cut.
    if (layer.operation === 'cut' && doc.machine === 'cnc' && doc.stockThickness && layer.zDepth < doc.stockThickness) {
      problems.push({
        severity: 'warning',
        message: `Cut layer '${layer.name}' goes ${layer.zDepth}mm deep into ${doc.stockThickness}mm stock, so it will score rather than cut through.`,
      });
    }
  }

  for (const p of cutTopologyProblems(doc.elements, doc.layers)) {
    problems.push({ severity: 'warning', elementId: p.elementId, message: p.message });
  }

  if (doc.elements.length === 0) {
    problems.push({ severity: 'warning', message: 'The document is empty — there is nothing to machine.' });
  }

  return {
    ok: problems.every((p) => p.severity !== 'error'),
    problems,
    errorCount: problems.filter((p) => p.severity === 'error').length,
    warningCount: problems.filter((p) => p.severity === 'warning').length,
  };
};

const getScreenshot: MCPHandler = async (msg, store) => {
  const svg = window.document.querySelector('svg[data-etch-canvas]') as SVGSVGElement | null;
  if (!svg) return { ok: false, error: 'Canvas not mounted' };
  const doc = store.document;
  const rawScale = asNumber(msg.scale);
  const scale = rawScale !== undefined && rawScale > 0 ? Math.min(rawScale, 8) : 2;
  try {
    const prepared = buildSnapshotSvg(svg, {
      bedWidth: doc.width,
      bedHeight: doc.height,
      scale,
      background: '#ffffff',
    });
    const dataUrl = await rasterizeSvg(prepared);
    return { ok: true, dataUrl, width: prepared.width, height: prepared.height };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
};

const getNoteCard: MCPHandler = (_msg, store) => ({
  ok: true,
  markdown: store.document.notecard || '',
});

// One card per document, not the positioned array Mesh and Volt keep: an
// Etch card is a field ON the document, so it travels with the piece into a
// preset and back out again rather than living in a session's overlays.
const setNoteCard: MCPHandler = (msg, store) => {
  const markdown = asString(msg.markdown);
  if (markdown === undefined) return { ok: false, error: 'markdown must be a string' };
  store.setNotecard(markdown);
  return { ok: true };
};

const setSvg: MCPHandler = async (msg, store) => {
  const svgContent = asNonEmptyString(msg.svg) ?? asNonEmptyString(msg.svgContent);
  if (!svgContent) return { ok: false, error: 'svg is required' };

  const doc = store.document;
  const trueSize = msg.trueSize === true;
  const rawThickness = asNumber(msg.thicknessMm);
  const thickness = rawThickness !== undefined && rawThickness > 0 ? rawThickness : null;
  const machine = msg.machine === 'laser' || msg.machine === 'cnc' ? msg.machine : null;
  const material = materialCatalog().find((m) => m.id === msg.material)?.id ?? null;
  const docName = asNonEmptyString(msg.name);

  if (trueSize) {
    const declaredSheets = Array.isArray(msg.sheets) ? (msg.sheets as DeclaredSheetSpec[]) : null;
    const stacked = resolveSheetedSvg(svgContent, declaredSheets, thickness);
    if (stacked) {
      const imported = importSVG(stacked.cleanedSvg);
      const split = splitIntoSheets(
        imported,
        stacked.bands,
        docName || doc.name || 'Sheet',
        {
          gridSize: doc.gridSize,
          snapToGrid: doc.snapToGrid,
          origin: doc.origin,
          machine: machine ?? doc.machine,
          material: material ?? doc.material,
        }
      );
      store.openJob(split.document);
      if (imported.elements.some((el) => el.type === 'text')) {
        await useStore.getState().vectorizeText();
      }
      const resolvedThickness = thickness ?? stacked.bands.thicknessMm;
      return {
        ok: true,
        importedCount: imported.elements.length,
        sheetCount: stacked.bands.count,
        perSheet: split.perSheet,
        ...(resolvedThickness ? { stockThicknessMm: resolvedThickness } : {}),
        ...(machine ? { machine } : {}),
        ...(material ? { material } : {}),
        warnings: imported.warnings,
      };
    }
  }

  const result = importSVG(svgContent);
  const append = msg.append === true;
  const effectiveThickness = thickness ?? doc.stockThickness ?? 3;
  // Reuse matching existing layers (same operation and colour) when
  // possible; otherwise rename colliding IDs and derive sensible zDepth
  // from stock thickness for cut layers vs shallow engraving for etch.
  const taken = new Set(doc.layers.map((l) => l.id));
  const remapped = new Map<string, string>();
  const newLayers: typeof result.layers = [];
  for (const l of result.layers) {
    const match = doc.layers.find(
      (existing) =>
        existing.operation === l.operation &&
        existing.color.toLowerCase() === l.color.toLowerCase()
    );
    if (match) {
      remapped.set(l.id, match.id);
      continue;
    }
    let targetId = l.id;
    if (taken.has(targetId)) {
      let n = 2;
      while (taken.has(`${l.id}_${n}`)) n++;
      targetId = `${l.id}_${n}`;
    }
    taken.add(targetId);
    remapped.set(l.id, targetId);
    newLayers.push({
      ...l,
      id: targetId,
      zDepth: l.operation === 'cut' ? effectiveThickness + 0.3 : 0.3,
    });
  }
  const placed = trueSize ? placeUnscaled(result.elements, result.bounds, doc.width, doc.height) : null;
  const rawElements = (placed ? placed.elements : result.elements).map((el) => ({
    ...el,
    layerId: remapped.get(el.layerId) ?? el.layerId,
  }));
  store.setDocument({
    ...doc,
    ...(!append ? { id: `doc_svg_${Date.now()}`, notecard: undefined } : {}),
    ...(docName ? { name: docName } : {}),
    ...(thickness ? { stockThickness: thickness } : {}),
    ...(machine ? { machine } : {}),
    ...(material ? { material } : {}),
    layers: [...doc.layers, ...newLayers],
    elements: append ? [...doc.elements, ...rawElements] : rawElements,
  });
  if (rawElements.some((el) => el.type === 'text')) {
    await useStore.getState().vectorizeText();
  }
  return {
    ok: true,
    importedCount: result.elements.length,
    sheetCount: 1,
    ...(thickness ? { stockThicknessMm: thickness } : {}),
    ...(machine ? { machine } : {}),
    ...(material ? { material } : {}),
    warnings: [...result.warnings, ...(placed?.note ? [placed.note] : [])],
  };
};

const exportSvg: MCPHandler = (_msg, store) => ({
  ok: true,
  svg: exportToSVGString(store.document),
});

const generateGcodeHandler: MCPHandler = (msg, store) => {
  // Same rack the UI is showing: an MCP-driven export must not quietly
  // fall back to the stock tools the operator edited away from.
  const opts = (asRecord(msg.options) ?? {}) as Partial<GCodeOptions>;
  const gcode = generateGCode(store.document, {
    customCncTools: jobTools(store.document, store.cncTools),
    ...opts,
  });
  return { ok: true, gcode };
};

const listCapabilities: MCPHandler = (_msg, store) => {
  const machine = machineKind(store.document);
  return {
    ok: true,
    machine,
    // A laser's catalogue is deliberately empty — that is how "this
    // machine has no tools to change" is expressed, not an error.
    tools: toolCatalog(machine, jobTools(store.document, store.cncTools)).map((t) => ({
      id: t.id,
      name: t.name,
      diameter: t.diameter,
      bestFor: t.bestFor,
    })),
    materials: materialCatalog().map((m) => ({ id: m.id, name: m.name })),
    layerOperations: ['cut', 'etch', 'fill', 'shade'],
    imageModes: ['vector', 'halftone', 'scanline', 'shade'],
    // Shade mode only: the other three threshold the picture, and
    // handing a thresholder an already-dithered image traces the dots.
    imageDitherModes: Object.keys(DITHER_LABELS),
    booleanOps: Object.keys(BOOLEAN_OP_LABEL),
    // Grows or shrinks a closed outline by a uniform distance in mm; see etch_combine.
    offsetOps: ['offset', 'inset', 'outset'],
    // Sweeps a constant or variable width profile along a curve; see etch_combine.
    sweepOps: ['sweep', 'unsweep'],
    brushProfiles: BRUSH_PROFILES.filter((p) => p.id !== 'none').map((p) => p.id),
    // Bridges the separate pieces of a selection into one part; see etch_combine.
    joinOps: ['join', 'unjoin'],
    generators: [
      'test-grid',
      'registration-holes',
      'pack-parts',
      'living-hinge',
      'perforation',
      ...ORNAMENTS.map((o) => o.id),
    ],
    clipartCount: CLIP_ART_INDEX.length,
    drawingTools: [
      'select',
      'freehand',
      'grid-freehand',
      'bezier',
      'node-edit',
      'line',
      'rect',
      'circle',
      'polygon',
      'star',
      'text',
      'mandala',
      // 'fill' clicks inside enclosed lines; 'erase' masks part of a layer
      // out of the job without changing the drawing. Both were in the
      // toolbar before they were in this list.
      'fill',
      'erase',
    ],
    /*
     * How a part is held to the sheet, which is machine-specific: a tab is
     * material left at the bottom of a cut, which a beam cannot leave, and
     * a bridge is a stretch of line left uncut, which a router does not
     * need. Both are `etch_update_layer` fields on a cut layer.
     */
    holding: machine === 'laser' ? 'bridges' : 'tabs',
  };
};

export const documentHandlers = registerAliases([
  [['etch_get_state', 'GET_STATE'], getState],
  [['etch_set_document', 'SET_DOCUMENT'], setDocument],
  [['etch_get_summary', 'GET_SUMMARY'], getSummary],
  [['etch_validate_document', 'VALIDATE_DOCUMENT'], validateDocument],
  [['etch_get_screenshot', 'SCREENSHOT'], getScreenshot],
  [['etch_get_note_card', 'GET_NOTE_CARD'], getNoteCard],
  [['etch_set_note_card', 'SET_NOTE_CARD'], setNoteCard],
  [['etch_set_svg', 'SET_SVG'], setSvg],
  [['etch_export_svg', 'EXPORT_SVG'], exportSvg],
  [['etch_generate_gcode', 'GENERATE_GCODE'], generateGcodeHandler],
  [['etch_list_capabilities', 'LIST_CAPABILITIES'], listCapabilities],
]);
