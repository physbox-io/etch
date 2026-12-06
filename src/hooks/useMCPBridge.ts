import { useEffect } from 'react';
import { getStoredAuthToken } from '../utils/apiClient';
import { tabSession } from '../utils/tabSession';
import { createEtchMachineHandlers, setCurrentDocument } from '../utils/machineMcp';
import { useStore, type RepeatRequest } from '../store/useStore';
import { exportToSVGString } from '../utils/svgParser';
import { importSVG } from '../utils/svgImporter';
import { placeUnscaled } from '../utils/svgHandoff';
import { resolveSheetedSvg, splitIntoSheets, type DeclaredSheetSpec } from '../utils/sheetedSvg';
import { generateGCode } from '../utils/gcodeExporter';
import { PRESET_ETCHINGS } from '../presets/presetEtchings';
import { CLIP_ART_INDEX, buildSymbolElement, loadClipArtItem } from '../utils/clipArtLibrary';
import {
  DEFAULT_IMAGE_OPTIONS,
  loadImageElement,
  processImageCanvas,
  type ImageProcessOptions,
} from '../utils/imageProcessor';
import { planImageImport } from '../utils/imageImport';
import { jobTools, machineKind, toolCatalog } from '../utils/tooling';
import { materialCatalog } from '../utils/materials';
import { BOOLEAN_OP_LABEL, type BooleanOp } from '../utils/booleanOps';
import { MIN_OFFSET_MM } from '../utils/offsetShape';
import {
  BRUSH_PROFILES,
  sweepElement,
  parseWidthsInput,
  widthsForBrushProfile,
} from '../utils/sweepPath';
import { hasFreshOutline } from '../utils/textVectorizer';
import { DEFAULT_TEST_GRID, buildTestGrid, type TestGridOptions } from '../utils/testGrid';
import { DITHER_LABELS } from '../utils/imageProcessor';
import { buildSnapshotSvg, rasterizeSvg } from '../utils/svgSnapshot';
import { getBedBBox, bedBoxOfAll, isOutsideStock } from '../utils/geom';
import { floodFillRegion, fillElement, fillTargetLayerId, isFloodFillFailure } from '../utils/floodFill';
import { DEFAULT_ERASER_WIDTH_MM, MIN_ERASER_WIDTH_MM } from '../utils/eraseMask';
import type { Pt } from '../utils/pathFlatten';
import type { EtchElement, FillSettings } from '../types/etch';
import { TEXTURES } from '../utils/textureFill';
import { defaultRegistration, planRegistration } from '../utils/registration';
import { defaultLivingHinge, planLivingHinge } from '../utils/livingHinge';
import { defaultPerforation, planPerforation } from '../utils/perforation';
import { ORNAMENTS, ornamentById, planOrnament, defaultOrnamentRegion } from '../utils/ornaments';
import { cutTopologyProblems } from '../utils/cutTopology';

/** Millimetres, to the micron — past that it is float noise, not a dimension. */
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Read a number an agent sent, falling back when it sent nothing.
 *
 * Accepts the string form as well as the number. An agent sends `"0.1"` about
 * half the time — it is JSON on the wire and the model on the other end is not
 * consistent about quoting — and refusing that is being strict rather than
 * being careful: the value is a perfectly good tenth of a millimetre. What is
 * NOT accepted is a string that is not a number, which comes back as NaN and is
 * caught by the caller's own check.
 */
const num = (v: unknown, fallback: number): number => {
  if (v === undefined || v === null || v === '') return fallback;
  return typeof v === 'number' ? v : Number(v);
};

/**
 * One MCP command, applied to the store.
 *
 * Deliberately outside the hook: it touches nothing but the store and the
 * utilities, so keeping it in the effect's closure bought nothing and cost the
 * whole agent-facing surface its tests. Agents drive Etch through here, and a
 * command that silently stops working is one nobody notices until a job comes
 * out wrong.
 */
/**
 * One command off the bridge, as it arrives.
 *
 * A JSON object from an agent: the keys are whatever that command takes, and
 * every handler below reads the ones it needs and checks them. Typed as `any`
 * values rather than `unknown` deliberately — the checking happens per command,
 * in prose the agent gets back as an error, and an `unknown` here would buy a
 * cast at each of a hundred field reads and no safety at all.
 */
type MCPMessage = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Whatever a command chooses to answer with. Always carries `ok`. */
export type MCPResult = Record<string, unknown> & { ok: boolean };

/*
 * The machine commands, shared with Volt and Mesh.
 *
 * Built once, outside the handler, because the gate they check has to be the
 * same object the navbar's arm button toggles.
 *
 * Everything that can move an axis goes through that gate: a person clicks
 * "Allow Claude to move this machine" in the app, once, and the agent works
 * inside that window. Reading state, trimming a running cut, pausing,
 * cancelling and e-stopping are all ungated — refusing a stop would be worse
 * than having no gate at all.
 */
const machineHandlers = createEtchMachineHandlers();

/*
 * Every name the switch in handleMCPCommand answers, for LIST_COMMANDS.
 *
 * A list kept beside a switch is a list that drifts: a new case nobody adds
 * here is a command an agent asking "what can this tab do?" is never told
 * about. tests/mcpBridge.test.ts reads the case labels out of this file and
 * fails unless they equal this list, so the two cannot part.
 */
export const SWITCH_COMMANDS: readonly string[] = [
  'etch_get_state', 'GET_STATE',
  'etch_set_document', 'SET_DOCUMENT',
  'etch_get_summary', 'GET_SUMMARY',
  'etch_validate_document', 'VALIDATE_DOCUMENT',
  'etch_update_element', 'UPDATE_ELEMENT',
  'etch_get_screenshot', 'SCREENSHOT',
  'etch_get_note_card', 'GET_NOTE_CARD',
  'etch_set_note_card', 'SET_NOTE_CARD',
  'etch_set_svg', 'SET_SVG',
  'etch_export_svg', 'EXPORT_SVG',
  'etch_list_presets', 'LIST_PRESETS',
  'etch_load_preset', 'LOAD_PRESET',
  'etch_save_preset', 'SAVE_PRESET',
  'etch_delete_preset', 'DELETE_PRESET',
  'etch_add_element', 'ADD_ELEMENT',
  'etch_delete_element', 'DELETE_ELEMENT',
  'etch_generate_gcode', 'GENERATE_GCODE',
  'etch_list_clipart', 'LIST_CLIPART',
  'etch_add_clipart', 'ADD_CLIPART',
  'etch_add_image', 'ADD_IMAGE',
  'etch_fill_region', 'FILL_REGION',
  'etch_erase', 'ERASE',
  'etch_list_sheets', 'LIST_SHEETS',
  'etch_select_sheet', 'SELECT_SHEET',
  'etch_new_sheet', 'NEW_SHEET',
  'etch_close_sheet', 'CLOSE_SHEET',
  'etch_add_registration', 'ADD_REGISTRATION',
  'etch_make_ornament', 'MAKE_ORNAMENT',
  'etch_make_living_hinge', 'MAKE_LIVING_HINGE',
  'etch_make_perforation', 'MAKE_PERFORATION',
  'etch_update_layer', 'UPDATE_LAYER',
  'etch_combine', 'COMBINE',
  'etch_make_test_grid', 'MAKE_TEST_GRID',
  'etch_list_capabilities', 'LIST_CAPABILITIES',
];

/** Every command this tab takes: the switch's, the machine ones, and this one. */
export function listCommands(): string[] {
  return [...new Set([...SWITCH_COMMANDS, ...Object.keys(machineHandlers), 'LIST_COMMANDS'])].sort();
}

/*
 * Which TAB this is, sent with the HELLO. Several tabs of one app all connect
 * to the one hub, and without a name for each the hub lists them as "unknown
 * (old client)" and cannot address one: an agent's command goes to whichever
 * connected last, and a document built in one tab is not there when the next
 * command lands in another. Same fields, same shape as Mesh's.
 */
export function tabIdentity(): { sessionId: string; label: string; href: string; startedAt: number } {
  const { id, startedAt } = tabSession();
  const href = typeof location !== 'undefined' ? location.href : '';
  const port = typeof location !== 'undefined' ? location.port : '';
  return { sessionId: id, label: `Etch :${port} ${id.slice(4)}`, href, startedAt };
}

export async function handleMCPCommand(cmd: string, msg: MCPMessage): Promise<MCPResult> {
  const store = useStore.getState();

  // The machine handlers outlive any one call, so they are pointed at the
  // document this one is answering about rather than closing over a stale one.
  setCurrentDocument(
    store.document,
    jobTools(store.document, store.cncTools),
    store.bedProbeGrid,
    store.setBedProbeGrid
  );

  // Route lowercase machine aliases (e.g. `etch_machine_trim`, `etch_machine_status`)
  // through the shared `machineHandlers` so ArmingGate and safety checks always run.
  const machineCmd = cmd.startsWith('etch_machine_') ? cmd.slice('etch_'.length).toUpperCase() : cmd;
  const machineHandler = machineHandlers[machineCmd];
  if (machineHandler) {
    try {
      return (await machineHandler(msg ?? {})) as MCPResult;
    } catch (e) {
      // Returned rather than thrown: a refusal is an answer the agent has to
      // read and act on — arm the machine, open a document, re-zero — and an
      // exception here would surface as a bridge fault instead.
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // Ahead of the switch so it is not one of its cases: the list is of them.
  if (cmd === 'LIST_COMMANDS') {
    return { ok: true, commands: listCommands() };
  }

  switch (cmd) {
    case 'etch_get_state':
    case 'GET_STATE':
      return {
        ok: true,
        document: store.document,
        selectedIds: store.selectedIds,
        activeTool: store.activeTool,
        elementCount: store.document.elements.length,
      };

    case 'etch_set_document':
    case 'SET_DOCUMENT': {
      const doc = msg.document;
      if (!doc || typeof doc !== 'object') return { ok: false, error: 'document is required' };

      // Merged onto the current document rather than replacing it outright:
      // an agent that only wants to resize the stock or switch machine sends
      // those fields alone, and dropping the layers it left out would leave
      // nothing to cut. sanitizeDoc in the store repairs whatever is left.
      const merged = { ...store.document, ...doc };
      if (doc.machine === 'cnc' && !Array.isArray(doc.tools) && (!merged.tools || merged.tools.length <= 1)) {
        merged.tools = store.cncTools;
      }
      store.setDocument(merged);
      const next = useStore.getState().document;
      return { ok: true, elementCount: next.elements.length, document: next };
    }

    /*
      The lightweight read, and the one to reach for first.

      etch_get_state hands back the whole document, and that document carries
      every path's `d` string and every imported picture's base64 — a sheet with
      one photograph on it runs to megabytes, most of which tells an agent
      nothing it can act on. This is the shape of the job: what is on it, how big
      each thing is, where it sits, and which layer will machine it.
    */
    case 'etch_get_summary':
    case 'GET_SUMMARY': {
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
    }

    /*
      The pre-flight check, and the counterpart to Mesh's collision check: the
      faults that make a job come out wrong but leave the canvas looking fine.
      Every one of these still exports happily to G-code, which is exactly why
      they are worth being told about before the machine runs.
    */
    case 'etch_validate_document':
    case 'VALIDATE_DOCUMENT': {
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
    }

    /*
      One element, changed in place. Without this the only way to nudge a single
      shape was to send the whole elements array back through etch_set_document,
      which silently discards anything that changed on the canvas in between.
    */
    case 'etch_update_element':
    case 'UPDATE_ELEMENT': {
      // elementId first: 'id' is also the request envelope's own key, and a
      // payload that carried one used to overwrite it.
      const id = msg.elementId || msg.id;
      if (typeof id !== 'string' || !id) return { ok: false, error: 'id is required' };
      const updates = msg.updates;
      if (!updates || typeof updates !== 'object') return { ok: false, error: 'updates must be an object of element fields' };
      const existing = store.document.elements.find((el) => el.id === id);
      if (!existing) return { ok: false, error: `No element with id '${id}'` };
      // id and type are identity, not properties: changing either in place
      // would leave a rect carrying a circle's fields.
      if ('id' in updates || 'type' in updates) {
        return { ok: false, error: "An element's id and type cannot be changed — delete it and add the replacement" };
      }
      store.updateElement(id, updates);
      const next = useStore.getState().document.elements.find((el) => el.id === id);
      return { ok: true, element: next };
    }

    case 'etch_get_screenshot':
    case 'SCREENSHOT': {
      const svg = window.document.querySelector('svg[data-etch-canvas]') as SVGSVGElement | null;
      if (!svg) return { ok: false, error: 'Canvas not mounted' };
      const doc = store.document;
      const scale = typeof msg.scale === 'number' && msg.scale > 0 ? Math.min(msg.scale, 8) : 2;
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
    }

    case 'etch_get_note_card':
    case 'GET_NOTE_CARD':
      return { ok: true, markdown: store.document.notecard || '' };

    // One card per document, not the positioned array Mesh and Volt keep: an
    // Etch card is a field ON the document, so it travels with the piece into a
    // preset and back out again rather than living in a session's overlays.
    case 'etch_set_note_card':
    case 'SET_NOTE_CARD': {
      const markdown = msg.markdown;
      if (typeof markdown !== 'string') return { ok: false, error: 'markdown must be a string' };
      store.setNotecard(markdown);
      return { ok: true };
    }

    case 'etch_set_svg':
    case 'SET_SVG': {
      const svgContent = msg.svg || msg.svgContent;
      if (!svgContent) return { ok: false, error: 'svg is required' };

      const doc = store.document;
      const trueSize = msg.trueSize === true;
      const thickness = typeof msg.thicknessMm === 'number' && msg.thicknessMm > 0 ? msg.thicknessMm : null;
      const machine = msg.machine === 'laser' || msg.machine === 'cnc' ? msg.machine : null;
      const material = materialCatalog().find((m) => m.id === msg.material)?.id ?? null;

      if (trueSize) {
        const declaredSheets = Array.isArray(msg.sheets) ? (msg.sheets as DeclaredSheetSpec[]) : null;
        const stacked = resolveSheetedSvg(svgContent, declaredSheets, thickness);
        if (stacked) {
          const imported = importSVG(stacked.cleanedSvg);
          const split = splitIntoSheets(
            imported,
            stacked.bands,
            (typeof msg.name === 'string' && msg.name) || doc.name || 'Sheet',
            {
              gridSize: doc.gridSize,
              snapToGrid: doc.snapToGrid,
              origin: doc.origin,
              machine: machine ?? doc.machine,
              material: material ?? doc.material,
            },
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
      const rawElements = (placed ? placed.elements : result.elements).map(
        (el) => ({ ...el, layerId: remapped.get(el.layerId) ?? el.layerId })
      );
      store.setDocument({
        ...doc,
        ...(!append ? { id: `doc_svg_${Date.now()}`, notecard: undefined } : {}),
        ...(typeof msg.name === 'string' && msg.name ? { name: msg.name } : {}),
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
    }

    case 'etch_export_svg':
    case 'EXPORT_SVG': {
      const svg = exportToSVGString(store.document);
      return { ok: true, svg };
    }

    case 'etch_list_presets':
    case 'LIST_PRESETS':
      return {
        ok: true,
        presets: PRESET_ETCHINGS.map((p) => ({
          id: p.id,
          name: p.name,
          category: p.category,
          description: p.description,
        })),
        // The operator's own saved documents were missing here, so an agent
        // could neither see nor reload work the user had saved — it only ever
        // knew about the built-in templates.
        userPresets: store.userPresetNames.map((name) => ({
          id: `user:${name}`,
          name,
          category: 'Saved',
        })),
      };

    case 'etch_load_preset':
    case 'LOAD_PRESET': {
      const presetId = msg.presetId || msg.preset;
      if (typeof presetId !== 'string' || !presetId) return { ok: false, error: 'preset is required' };

      // Through the store rather than setDocument directly: loadPreset clones
      // the template (so later edits are not edits of the preset itself) and
      // records which preset is active, and it is the one path that knows about
      // 'user:' saves.
      const known =
        presetId.startsWith('user:')
          ? store.userPresetNames.includes(presetId.slice('user:'.length))
          : PRESET_ETCHINGS.some((p) => p.id === presetId);
      if (!known) return { ok: false, error: `Preset '${presetId}' not found` };

      store.loadPreset(presetId);
      const loaded = useStore.getState().document;
      return { ok: true, loadedPreset: loaded.name, elementCount: loaded.elements.length };
    }

    case 'etch_save_preset':
    case 'SAVE_PRESET': {
      const name = String(msg.name || msg.preset || '').trim();
      if (!name) return { ok: false, error: 'name is required' };
      // Saves every sheet of the job under the one name; the error says why not
      // (a browser out of room for a shaded photograph is the usual reason).
      const error = store.saveUserPresetByName(name);
      const saved = useStore.getState().userPresetNames.includes(name);
      if (error || !saved) return { ok: false, error: error ?? `Could not save preset '${name}'` };
      const sheets = useStore.getState().tabs.length;
      return {
        ok: true,
        preset: `user:${name}`,
        sheetsSaved: sheets,
        userPresets: useStore.getState().userPresetNames,
      };
    }

    case 'etch_delete_preset':
    case 'DELETE_PRESET': {
      const raw = String(msg.name || msg.preset || '').trim();
      if (!raw) return { ok: false, error: 'name is required' };
      // Accepts either form, since list and load both speak in 'user:' ids.
      const name = raw.startsWith('user:') ? raw.slice('user:'.length) : raw;
      if (!store.userPresetNames.includes(name)) {
        return { ok: false, error: `No saved preset named '${name}'` };
      }
      store.deleteUserPreset(name);
      return { ok: true, deleted: name, userPresets: useStore.getState().userPresetNames };
    }

    case 'etch_add_element':
    case 'ADD_ELEMENT': {
      const el = msg.element;
      if (!el || typeof el !== 'object' || Array.isArray(el)) {
        return { ok: false, error: 'element descriptor required' };
      }

      // A symbol named by id but sent without path data machines as
      // nothing, which looks exactly like an add that worked. Fill it in
      // from the library rather than making the caller know that a symbol
      // is really a path plus a viewBox scale.
      if (el.type === 'symbol' && el.symbolId && !el.d) {
        const symbol = await loadClipArtItem(el.symbolId);
        if (!symbol) return { ok: false, error: `Clip art '${el.symbolId}' not found` };
        const built = buildSymbolElement(symbol, {
          docWidth: store.document.width,
          docHeight: store.document.height,
          layerId: el.layerId || store.activeLayerId || store.document.layers[0]?.id,
          strokeColor: el.strokeColor,
          size: el.w ?? el.h,
          x: el.x,
          y: el.y,
          rotation: el.rotation,
          id: el.id,
        });
        store.addElement({ ...built, name: el.name || built.name });
        return { ok: true, addedId: built.id };
      }

      const resolvedLayerId = el.layerId || 'cut';
      const targetLayer = store.document.layers.find((l) => l.id === resolvedLayerId);
      const defaultStroke = targetLayer?.color || '#ef4444';
      const elType = el.type || 'rect';
      const isClosedShape = ['rect', 'circle', 'polygon', 'star', 'path', 'text'].includes(elType);
      const defaultMachining =
        el.machining === undefined && targetLayer?.operation === 'fill' && isClosedShape
          ? 'filled'
          : undefined;

      let fullEl = {
        id: el.id || `el_${Date.now()}`,
        name: el.name || 'Agent Element',
        type: elType,
        layerId: resolvedLayerId,
        // Centre of the stock, not a fixed 100,100 — which is off the
        // material entirely on anything smaller than the default bed.
        x: el.x ?? store.document.width / 2,
        y: el.y ?? store.document.height / 2,
        rotation: el.rotation ?? 0,
        scaleX: el.scaleX ?? 1,
        scaleY: el.scaleY ?? 1,
        opacity: el.opacity ?? 1,
        strokeWidth: el.strokeWidth ?? 0.5,
        strokeColor: el.strokeColor || defaultStroke,
        fillColor: el.fillColor || 'none',
        ...(defaultMachining ? { machining: defaultMachining } : {}),
        visible: true,
        locked: false,
        ...el,
      };
      // Allow an agent to attach a width profile or named brush directly when
      // adding a curve (`widths: [6, 12, 5, 9, 0]`, `brush: 'snake', widthMm: 12`,
      // or `sweep: { widths: [...] }`), so creating and sweeping a spine does
      // not need a second round trip.
      const brushName = el.brush ?? el.profile ?? el.sweep?.profile;
      const brushWidthMm = num(el.widthMm ?? el.sizeMm, 6);
      const fromBrush =
        typeof brushName === 'string' && brushName !== 'none'
          ? widthsForBrushProfile(
              brushName as (typeof BRUSH_PROFILES)[number]['id'],
              brushWidthMm,
              typeof el.widths === 'string' ? el.widths : undefined,
            )
          : null;
      const rawWidths =
        el.widths ??
        fromBrush ??
        (el.sweep && !el.sweep.spineD ? el.sweep.widths : undefined);
      if (rawWidths !== undefined) {
        const cap = (el.cap ?? el.sweep?.cap ?? 'round') as 'round' | 'flat';
        if (cap !== 'round' && cap !== 'flat') {
          return { ok: false, error: "cap must be 'round' or 'flat'" };
        }
        const smoothingMm = Math.max(0, num(el.smoothingMm ?? el.sweep?.smoothingMm, 0));
        const parsed = parseWidthsInput(rawWidths);
        if ('error' in parsed) return { ok: false, error: parsed.error };
        const baseSpine = { ...fullEl };
        delete baseSpine.widths;
        delete baseSpine.brush;
        delete baseSpine.profile;
        delete baseSpine.widthMm;
        delete baseSpine.sizeMm;
        delete baseSpine.smoothingMm;
        delete baseSpine.cap;
        delete baseSpine.sweep;
        const swept = sweepElement(baseSpine, parsed, cap, smoothingMm);
        if ('error' in swept) return { ok: false, error: swept.error };
        fullEl = {
          ...baseSpine,
          type: 'path',
          x: swept.x,
          y: swept.y,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          d: swept.d,
          bezierNodes: swept.bezierNodes,
          sweep: { widths: swept.widths, cap: swept.cap, spineD: swept.spineD },
          madeFrom: { label: 'Sweep', elements: [baseSpine], origin: { x: swept.x, y: swept.y } },
        };
      }
      store.addElement(fullEl);
      return { ok: true, addedId: fullEl.id };
    }

    case 'etch_generate_gcode':
    case 'GENERATE_GCODE': {
      // Same rack the UI is showing: an MCP-driven export must not quietly
      // fall back to the stock tools the operator edited away from.
      const gcode = generateGCode(store.document, {
        customCncTools: jobTools(store.document, store.cncTools),
        ...(msg.options || {}),
      });
      return { ok: true, gcode };
    }

    case 'etch_list_clipart':
    case 'LIST_CLIPART':
      return {
        ok: true,
        clipart: CLIP_ART_INDEX.map((s) => ({
          id: s.id,
          name: s.name,
          category: s.category,
        })),
      };

    case 'etch_delete_element':
    case 'DELETE_ELEMENT': {
      const ids: string[] = Array.isArray(msg.ids)
        ? msg.ids.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
        : typeof (msg.elementId || msg.id) === 'string' && (msg.elementId || msg.id)
          ? [msg.elementId || msg.id]
          : [];
      if (ids.length === 0) return { ok: false, error: 'id (or ids) is required' };
      const existing = new Set(store.document.elements.map((e) => e.id));
      const toDelete = ids.filter((id) => existing.has(id));
      if (toDelete.length === 0) return { ok: false, error: `No matching element found for ${ids.join(', ')}` };
      store.deleteElements(toDelete);
      return { ok: true, deletedIds: toDelete, remainingCount: useStore.getState().document.elements.length };
    }

    case 'etch_add_clipart':
    case 'ADD_CLIPART': {
      const symbol = await loadClipArtItem(msg.symbolId);
      if (!symbol) return { ok: false, error: `Clip art '${msg.symbolId}' not found` };

      const doc = store.document;
      const layerId = doc.layers.some((l) => l.id === msg.layerId)
        ? msg.layerId
        : store.activeLayerId || doc.layers[0]?.id;
      const el = buildSymbolElement(symbol, {
        docWidth: doc.width,
        docHeight: doc.height,
        layerId,
        strokeColor: doc.layers.find((l) => l.id === layerId)?.color,
        size: msg.size,
        x: msg.x,
        y: msg.y,
        rotation: msg.rotation,
      });
      store.addElement(el);
      return { ok: true, addedId: el.id, sizeMm: el.w };
    }

    case 'etch_add_image':
    case 'ADD_IMAGE': {
      /**
       * The four import modes, driven by an agent instead of the dialog.
       *
       * Bytes only: a remote URL drawn into a canvas taints it and
       * `getImageData` then throws, so an http source would fail here in a
       * way that looks like a broken image rather than a same-origin rule.
       */
      const raw: string = msg.image || msg.dataUrl || '';
      if (!raw) return { ok: false, error: 'image (base64 or data: URL) is required' };
      const src = raw.startsWith('data:') ? raw : `data:image/png;base64,${raw}`;

      const doc = store.document;
      let img: HTMLImageElement;
      try {
        img = await loadImageElement(src);
      } catch {
        return { ok: false, error: 'Could not decode that image. Send PNG or JPEG bytes.' };
      }

      // Size defaults to the aspect-preserving fit the dialog offers, so an
      // agent that sends only bytes still gets something sensibly scaled to
      // the stock rather than a 100×100 mm square of stretched picture.
      const ratio = (img.naturalWidth || img.width || 1) / (img.naturalHeight || img.height || 1);
      const fitW = Math.round(Math.min(doc.width * 0.6, 100));
      const requested = (msg.options || {}) as Partial<ImageProcessOptions>;
      const options: ImageProcessOptions = {
        ...DEFAULT_IMAGE_OPTIONS,
        targetWidth: fitW,
        targetHeight: Math.max(1, Math.round(fitW / ratio)),
        ...requested,
      };
      if (requested.targetWidth && !requested.targetHeight) {
        options.targetHeight = Math.max(1, Math.round(requested.targetWidth / ratio));
      } else if (requested.targetHeight && !requested.targetWidth) {
        options.targetWidth = Math.max(1, Math.round(requested.targetHeight * ratio));
      }

      const layerId = doc.layers.some((l) => l.id === msg.layerId)
        ? msg.layerId
        : store.activeLayerId || doc.layers[0]?.id;
      if (!layerId) return { ok: false, error: 'This document has no layers to import onto.' };

      const { imageData } = processImageCanvas(img, options, 300);
      const { element, newShadeLayer, outline, newCutLayer } = planImageImport(
        doc,
        imageData,
        options,
        layerId,
        jobTools(store.document, store.cncTools)
      );
      if (!element && !outline) {
        return {
          ok: false,
          error: options.cutout
            ? `Nothing was found to cut out: everything matched the backdrop. Lower cutoutTolerance, ` +
              `or set cutoutBackground to 'white' or 'black' if the picture's edges are not backdrop.`
            : `Nothing was traced from this image at a threshold of ${options.threshold}. ` +
              `Raise the threshold or contrast, or set invert if the artwork is light on dark.`,
        };
      }

      // Optional explicit placement (`x`, `y` in mm) shifts both the image and
      // any cutout outline together from their default centered position.
      const hasX = typeof msg.x === 'number' && Number.isFinite(msg.x);
      const hasY = typeof msg.y === 'number' && Number.isFinite(msg.y);
      const placedElement =
        element && (hasX || hasY)
          ? { ...element, x: hasX ? msg.x : element.x, y: hasY ? msg.y : element.y }
          : element;
      const dx = placedElement && element ? placedElement.x - element.x : 0;
      const dy = placedElement && element ? placedElement.y - element.y : 0;
      const placedOutline =
        outline && (dx !== 0 || dy !== 0)
          ? { ...outline, x: outline.x + dx, y: outline.y + dy }
          : outline;

      // The layers first: an element added to a document without its layer
      // would reference one that does not exist yet, and an element on a
      // missing layer draws on the canvas but is never machined.
      if (newShadeLayer) store.addLayer(newShadeLayer);
      if (newCutLayer) store.addLayer(newCutLayer);
      if (placedElement) store.addElement(placedElement);
      if (placedOutline) store.addElement(placedOutline);
      return {
        ok: true,
        addedId: element?.id,
        mode: options.mode,
        layerId: element?.layerId,
        createdShadeLayer: newShadeLayer?.id,
        // The cut line around a cut-out subject, when options.cutout was set.
        outlineId: outline?.id,
        outlineLayerId: outline?.layerId,
        createdCutLayer: newCutLayer?.id,
        sizeMm: { width: options.targetWidth, height: options.targetHeight },
      };
    }

    case 'etch_fill_region':
    case 'FILL_REGION': {
      /*
       * The paint bucket, by coordinate. An agent has no pointer, so "click
       * inside the petal" is "fill at this point in mm". Same code as the
       * tool, so the region an agent gets is the region a click would.
       */
      const x = Number(msg.x);
      const y = Number(msg.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { ok: false, error: 'x and y (mm, document space) are required' };
      }
      const doc = store.document;
      const result = floodFillRegion(doc, { x, y });
      if (isFloodFillFailure(result)) return { ok: false, error: result.error };
      const layerId =
        doc.layers.some((l) => l.id === msg.layerId) ? msg.layerId : fillTargetLayerId(doc, store.activeLayerId);
      const layer = doc.layers.find((l) => l.id === layerId);
      const el = fillElement(result, layerId, layer?.color ?? '#3b82f6');
      store.addElement(el);
      const notes: string[] = [];
      if (result.openToStock) {
        notes.push('The region reached the edge of the stock: the point was outside every closed shape, so this is the background.');
      }
      if (result.sealed) notes.push('A hairline gap in the outline was sealed to keep the fill in.');
      const elBox = getBedBBox(el);
      return {
        ok: true,
        addedId: el.id,
        layerId,
        areaMm2: round3(result.areaMm2),
        bounds: {
          x: round3(elBox.minX),
          y: round3(elBox.minY),
          width: round3(elBox.width),
          height: round3(elBox.height),
        },
        openToStock: result.openToStock,
        sealed: result.sealed,
        note: notes.join(' ') || undefined,
      };
    }

    case 'etch_erase':
    case 'ERASE': {
      /*
       * The eraser, by coordinate. An agent has no pointer, so "rub this bit
       * out" is a centreline and a width — the same element the tool draws, so
       * what an agent masks is what a stroke would have masked.
       *
       * It is the only way to take part of something out of a job without
       * editing the drawing, which for an agent matters more than for a person:
       * an agent that "fixed" an overhang by rewriting a traced photo's path
       * has destroyed the photo, and nothing says what it used to be.
       */
      const raw = Array.isArray(msg.points) ? msg.points : [];
      const points = raw
        .map((p: { x?: unknown; y?: unknown }) => ({ x: Number(p?.x), y: Number(p?.y) }))
        .filter((p: Pt) => Number.isFinite(p.x) && Number.isFinite(p.y));
      if (points.length === 0) {
        return { ok: false, error: 'points must be one or more {x, y} in mm, document space' };
      }
      const width = Number(msg.width ?? DEFAULT_ERASER_WIDTH_MM);
      if (!Number.isFinite(width) || width < MIN_ERASER_WIDTH_MM) {
        return { ok: false, error: `width must be at least ${MIN_ERASER_WIDTH_MM} mm` };
      }
      const doc = store.document;
      const layerId = doc.layers.some((l) => l.id === msg.layerId)
        ? msg.layerId
        : store.activeLayerId || doc.layers[0]?.id;
      if (!layerId) return { ok: false, error: 'This document has no layers to erase on' };

      const ox = points[0].x;
      const oy = points[0].y;
      const d =
        'M 0 0' +
        points
          .slice(1)
          .map((p: Pt) => ` L ${(p.x - ox).toFixed(3)} ${(p.y - oy).toFixed(3)}`)
          .join('');
      const el = {
        id: msg.id || `erase_${Date.now()}`,
        name: msg.name || 'Eraser',
        type: 'erase',
        layerId,
        x: ox,
        y: oy,
        d,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        opacity: 1,
        strokeWidth: width,
        fillColor: 'none',
        visible: true,
        locked: false,
      } as EtchElement;
      store.addElement(el);
      return {
        ok: true,
        addedId: el.id,
        layerId,
        layerName: doc.layers.find((l) => l.id === layerId)?.name,
        widthMm: width,
        note:
          `Masks "${doc.layers.find((l) => l.id === layerId)?.name}" only. Nothing underneath is ` +
          `changed — delete this element and all of it is machined again.`,
      };
    }

    case 'etch_list_sheets':
    case 'LIST_SHEETS': {
      /*
       * The sheets of the job. One document is edited at a time — that has not
       * changed — but a layered piece is several, and an agent driving one
       * needs to know which it is on before it draws anything.
       */
      const state = useStore.getState();
      return {
        ok: true,
        activeSheetId: state.activeTabId,
        sheets: state.tabs.map((t) => {
          // The live document for the open sheet: its parked copy is a snapshot
          // from the last switch and would under-report everything just drawn.
          const doc = t.id === state.activeTabId ? state.document : t.document;
          return {
            id: t.id,
            name: doc.name,
            active: t.id === state.activeTabId,
            width: doc.width,
            height: doc.height,
            material: doc.material,
            stockThickness: doc.stockThickness,
            machine: doc.machine ?? 'laser',
            elementCount: doc.elements.length,
            layers: doc.layers.length,
          };
        }),
      };
    }

    case 'etch_select_sheet':
    case 'SELECT_SHEET': {
      const state = useStore.getState();
      const id =
        typeof msg.sheetId === 'string'
          ? msg.sheetId
          : typeof msg.index === 'number'
            ? state.tabs[msg.index]?.id
            : undefined;
      if (!id || !state.tabs.some((t) => t.id === id)) {
        return { ok: false, error: `No such sheet. Open sheets: ${state.tabs.map((t) => t.id).join(', ')}` };
      }
      store.switchTab(id);
      const now = useStore.getState();
      return { ok: true, activeSheetId: now.activeTabId, name: now.document.name };
    }

    case 'etch_new_sheet':
    case 'NEW_SHEET': {
      /*
       * Duplicate is the important half: sheet two of a layered piece is sheet
       * one with the middle changed, and rebuilding its frame and registration
       * holes from scratch is both work and a chance to get them a millimetre
       * out.
       */
      const id = msg.duplicate ? store.duplicateTab() : store.newTab();
      if (typeof msg.name === 'string' && msg.name.trim()) {
        useStore.getState().renameTab(id, msg.name);
      }
      const now = useStore.getState();
      return { ok: true, sheetId: id, name: now.document.name, sheets: now.tabs.length };
    }

    case 'etch_close_sheet':
    case 'CLOSE_SHEET': {
      const state = useStore.getState();
      const id = typeof msg.sheetId === 'string' ? msg.sheetId : state.activeTabId;
      if (!state.tabs.some((t) => t.id === id)) return { ok: false, error: `No sheet with id '${id}'` };
      if (state.tabs.length <= 1) {
        return { ok: false, error: 'This is the only sheet — there is always one open document.' };
      }
      store.closeTab(id);
      const now = useStore.getState();
      return { ok: true, activeSheetId: now.activeTabId, sheets: now.tabs.length };
    }

    case 'etch_add_registration':
    case 'ADD_REGISTRATION': {
      /*
       * Pin holes for a stack of sheets.
       *
       * The reason this is worth a tool of its own rather than three
       * `etch_add_element` calls: the positions come from the stock by a rule,
       * so an agent running it across six documents of the same size puts them
       * on the same millimetre every time — which is the entire point, and
       * exactly what hand-placed circles get wrong.
       */
      const doc = store.document;
      const derived = defaultRegistration(doc, jobTools(store.document, store.cncTools));
      const count = msg.count === 2 ? 2 : msg.count === 3 || msg.count === undefined ? 3 : null;
      if (count === null) return { ok: false, error: 'count must be 2 or 3' };
      const diameterMm = Number(msg.diameterMm ?? derived.diameterMm);
      const insetMm = Number(msg.insetMm ?? derived.insetMm);
      if (!Number.isFinite(diameterMm) || !Number.isFinite(insetMm)) {
        return { ok: false, error: 'diameterMm and insetMm must be numbers, in mm' };
      }
      const plan = planRegistration(doc, { count, diameterMm, insetMm }, jobTools(store.document, store.cncTools));
      if (!plan.fits) return { ok: false, error: plan.notes.join(' ') };
      store.addRegistrationHoles(plan);
      return {
        ok: true,
        addedIds: plan.elements.map((el) => el.id),
        layerId: plan.layerId,
        holes: plan.holes.map((h) => ({ x: round3(h.x), y: round3(h.y), r: round3(h.r) })),
        note: plan.notes.join(' ') || undefined,
      };
    }

    case 'etch_make_ornament':
    case 'MAKE_ORNAMENT': {
      /*
       * One tool for the four decorative generators rather than four.
       *
       * They take the same three things — which one, where, and its own
       * settings — and the settings are described by the generator itself, so
       * a separate tool per ornament would be four copies of this that differ
       * only in a string.
       */
      const kind = String(msg.kind ?? '');
      const spec = ornamentById(kind);
      if (!spec) {
        return {
          ok: false,
          error: `kind must be one of: ${ORNAMENTS.map((o) => o.id).join(', ')}`,
        };
      }
      const doc = store.document;
      const derived = defaultOrnamentRegion(doc);
      const region = {
        x: num(msg.x, derived.x),
        y: num(msg.y, derived.y),
        width: num(msg.width, derived.width),
        height: num(msg.height, derived.height),
      };
      for (const [k, v] of Object.entries(region)) {
        if (!Number.isFinite(v)) return { ok: false, error: `${k} must be a number, in mm` };
      }
      // Only the keys this ornament actually has; anything else is a typo the
      // caller should hear about rather than have silently ignored.
      const opts: Record<string, number | string> = { ...spec.defaults };
      const sent = (msg.options ?? {}) as Record<string, unknown>;
      for (const [k, v] of Object.entries(sent)) {
        const field = spec.fields.find((f) => f.key === k);
        if (!field) {
          return {
            ok: false,
            error: `${spec.id} has no option "${k}". It takes: ${spec.fields.map((f) => f.key).join(', ')}`,
          };
        }
        if (field.kind === 'path') {
          // An element id, not a number. Empty means "no path", which is how
          // an agent takes a vine back off the shape it was following.
          const id = String(v);
          if (id && !doc.elements.some((el) => el.id === id)) {
            return { ok: false, error: `${k} must be the id of an element on this sheet` };
          }
          opts[k] = id;
        } else if (field.kind === 'choice') {
          const allowed = field.options.map((o) => o.value);
          if (!allowed.includes(String(v))) {
            return { ok: false, error: `${k} must be one of: ${allowed.join(', ')}` };
          }
          opts[k] = String(v);
        } else {
          const n = num(v, NaN);
          if (!Number.isFinite(n)) return { ok: false, error: `${k} must be a number` };
          opts[k] = n;
        }
      }
      const plan = planOrnament(doc, spec, region, opts, jobTools(store.document, store.cncTools));
      if (!plan.fits) return { ok: false, error: plan.notes.join(' ') };
      store.addOrnament(plan);
      return {
        ok: true,
        addedIds: plan.elements.map((el) => el.id),
        layerId: plan.layer.id,
        operation: plan.layer.operation,
        subpaths: plan.subpaths,
        note: plan.notes.join(' ') || undefined,
      };
    }

    case 'etch_make_living_hinge':
    case 'MAKE_LIVING_HINGE': {
      /*
       * A hinge is four hundred slits on an exact pitch, which is the kind of
       * thing an agent should ask for by name rather than emit as four hundred
       * elements. The layout rules — alternate rows offset half a period, no
       * slit reaching the edge — are what make it bend rather than tear, and
       * they are not obvious enough to expect a caller to reproduce.
       */
      const doc = store.document;
      const derived = defaultLivingHinge(doc);
      const opts = {
        x: num(msg.x, derived.x),
        y: num(msg.y, derived.y),
        width: num(msg.width, derived.width),
        height: num(msg.height, derived.height),
        axis: msg.axis === 'y' ? 'y' as const : 'x' as const,
        slitLengthMm: num(msg.slitLengthMm, derived.slitLengthMm),
        bridgeMm: num(msg.bridgeMm, derived.bridgeMm),
        pitchMm: num(msg.pitchMm, derived.pitchMm),
      };
      for (const [k, v] of Object.entries(opts)) {
        if (typeof v === 'number' && !Number.isFinite(v)) {
          return { ok: false, error: `${k} must be a number, in mm` };
        }
      }
      const plan = planLivingHinge(doc, opts, jobTools(store.document, store.cncTools));
      if (!plan.fits) return { ok: false, error: plan.notes.join(' ') };
      store.addLivingHinge(plan);
      return {
        ok: true,
        addedIds: plan.elements.map((el) => el.id),
        layerId: plan.layer.id,
        rows: plan.rows,
        slits: plan.slits,
        minBendRadiusMm: round3(plan.minBendRadiusMm),
        note: plan.notes.join(' ') || undefined,
      };
    }

    case 'etch_make_perforation':
    case 'MAKE_PERFORATION': {
      const doc = store.document;
      const derived = defaultPerforation(doc);
      const lattice = msg.lattice === 'grid' ? 'grid' as const : 'hex' as const;
      const shape = msg.shape === 'slot' ? 'slot' as const : 'round' as const;
      const ramp = msg.ramp === 'linear' || msg.ramp === 'radial' ? msg.ramp : 'none' as const;
      const axis = msg.axis === 'y' ? ('y' as const) : msg.axis === 'x' ? ('x' as const) : undefined;
      const opts = {
        x: num(msg.x, derived.x),
        y: num(msg.y, derived.y),
        width: num(msg.width, derived.width),
        height: num(msg.height, derived.height),
        lattice,
        shape,
        ramp,
        sizeMm: num(msg.sizeMm, derived.sizeMm),
        slotLengthMm: num(msg.slotLengthMm, derived.slotLengthMm),
        pitchMm: num(msg.pitchMm, derived.pitchMm),
        ...(axis ? { axis } : {}),
      };
      for (const [k, v] of Object.entries(opts)) {
        if (typeof v === 'number' && !Number.isFinite(v)) {
          return { ok: false, error: `${k} must be a number, in mm` };
        }
      }
      const plan = planPerforation(doc, opts, jobTools(store.document, store.cncTools));
      if (!plan.fits) return { ok: false, error: plan.notes.join(' ') };
      store.addPerforation(plan);
      return {
        ok: true,
        addedIds: plan.elements.map((el) => el.id),
        layerId: plan.layer.id,
        holes: plan.holes,
        minWebMm: round3(plan.minWebMm),
        openAreaPercent: round3(plan.openArea * 100),
        note: plan.notes.join(' ') || undefined,
      };
    }

    case 'etch_update_layer':
    case 'UPDATE_LAYER': {
      /*
       * Layer settings, one layer at a time.
       *
       * They were only reachable by sending the whole `layers` array through
       * `SET_DOCUMENT`, which discards anything that changed on the canvas
       * between the read and the write — the same trap `UPDATE_ELEMENT` exists
       * to avoid. It is also where holding lives: `tabs` on a router, `bridges`
       * on a laser, and both decide whether the part is still attached when the
       * job ends.
       */
      const layerId = msg.layerId || msg.id;
      if (typeof layerId !== 'string' || !layerId) return { ok: false, error: 'layerId is required' };
      const updates = msg.updates;
      if (!updates || typeof updates !== 'object') {
        return { ok: false, error: 'updates must be an object of layer fields' };
      }
      if (!store.document.layers.some((l) => l.id === layerId)) {
        return { ok: false, error: `No layer with id '${layerId}'` };
      }
      if ('id' in updates) {
        return { ok: false, error: "A layer's id cannot be changed — elements are homed by it" };
      }
      store.updateLayer(layerId, updates);
      return {
        ok: true,
        layer: useStore.getState().document.layers.find((l) => l.id === layerId),
      };
    }

    case 'etch_combine':
    case 'COMBINE': {
      /*
       * Booleans, driven by ids rather than by the selection.
       *
       * An agent has no pointer, so "select these two and press Subtract"
       * has to be one call. The ids are set as the selection first because
       * the order *is* the operation: the first id is the base, and for
       * subtract it is the shape being cut into.
       */
      const rawOp = (msg.op || msg.operation) as string;
      // 'papercut' was the op's first name; it still answers to it.
      const op = (rawOp === 'papercut' ? 'fretwork' : rawOp) as
        | BooleanOp
        | 'fretwork'
        | 'lace'
        | 'fill'
        | 'unfill'
        | 'repeat'
        | 'join'
        | 'unjoin'
        | 'offset'
        | 'inset'
        | 'outset'
        | 'sweep'
        | 'unsweep';
      if (op === 'offset' || op === 'inset' || op === 'outset') {
        /*
         * Grow or shrink a selection by a distance in mm, adding the offset
         * outline alongside the originals (`offsetShape.ts`).
         *
         * Exposed under `inset`, `outset` and signed `offset` so an agent can
         * either name the direction explicitly (`op: 'inset', sizeMm: 2`) or
         * pass a signed distance (`op: 'offset', distanceMm: -2`).
         */
        const ids: string[] = msg.elementIds || msg.ids || store.selectedIds;
        if (!Array.isArray(ids) || ids.length < 1) {
          return { ok: false, error: 'elementIds must name at least one shape to offset' };
        }
        const known = new Set(store.document.elements.map((el) => el.id));
        const missing = ids.filter((id) => !known.has(id));
        if (missing.length) {
          return { ok: false, error: `No such element: ${missing.join(', ')}` };
        }
        const rawDist = msg.distanceMm ?? msg.deltaMm ?? msg.offsetMm ?? msg.sizeMm;
        const dist = num(rawDist, NaN);
        if (!Number.isFinite(dist) || Math.abs(dist) < MIN_OFFSET_MM) {
          return {
            ok: false,
            error: 'Provide distanceMm (or sizeMm) in mm — positive to grow (outset), negative to shrink (inset).',
          };
        }
        const deltaMm =
          op === 'inset' ? -Math.abs(dist) : op === 'outset' ? Math.abs(dist) : dist;

        // If any selected shape is text whose glyph outlines have not been
        // built yet, build them first so `offsetElements` sees its contours.
        const needsVectorize = store.document.elements.some(
          (el) => ids.includes(el.id) && el.type === 'text' && !hasFreshOutline(el)
        );
        if (needsVectorize) await store.vectorizeText(ids);

        const beforeIds = new Set(useStore.getState().document.elements.map((el) => el.id));
        useStore.getState().setSelectedIds(ids);
        useStore.getState().offsetSelected(deltaMm);
        const after = useStore.getState();
        const created = after.document.elements.find((el) => !beforeIds.has(el.id));
        if (!created) {
          return { ok: false, error: after.offsetNotice || 'Nothing was offset.' };
        }
        return {
          ok: true,
          addedId: created.id,
          deltaMm: round3(deltaMm),
          note: after.offsetNotice ?? undefined,
        };
      }
      if (op === 'sweep' || op === 'unsweep') {
        /*
         * Sweep a constant or variable width profile along an open curve
         * (`sweepPath.ts`), or unsweep a swept shape back to its spine.
         *
         * The swept path is a closed cubic-Bézier outline (`el.d`) that works
         * with booleans, inset/outset and fill, while keeping its centreline
         * spine and widths in `el.sweep` so the node editor or a later sweep
         * call can bend or re-taper it without starting over.
         */
        const ids: string[] = msg.elementIds || msg.ids || store.selectedIds;
        if (!Array.isArray(ids) || ids.length < 1) {
          return { ok: false, error: 'elementIds must name at least one curve or swept shape' };
        }
        const known = new Set(store.document.elements.map((el) => el.id));
        const missing = ids.filter((id) => !known.has(id));
        if (missing.length) {
          return { ok: false, error: `No such element: ${missing.join(', ')}` };
        }

        const before = store.historyIndex;
        const beforeIds = new Set(store.document.elements.map((el) => el.id));
        store.setSelectedIds(ids);

        if (op === 'unsweep') {
          useStore.getState().unsweepSelected();
          const after = useStore.getState();
          if (after.historyIndex === before) {
            return { ok: false, error: after.sweepNotice || 'Nothing selected is a swept curve.' };
          }
          const present = new Set(after.document.elements.map((el) => el.id));
          return {
            ok: true,
            restoredIds: after.selectedIds,
            consumed: ids.filter((id) => !present.has(id)),
            note: after.sweepNotice ?? undefined,
          };
        }

        const brushName = msg.brush ?? msg.profile;
        const brushWidthMm = num(msg.widthMm ?? msg.sizeMm, 6);
        const fromBrush =
          typeof brushName === 'string' && brushName !== 'none'
            ? widthsForBrushProfile(
                brushName as (typeof BRUSH_PROFILES)[number]['id'],
                brushWidthMm,
                typeof msg.widths === 'string' ? msg.widths : undefined,
              )
            : null;
        const rawWidths =
          msg.widths ??
          fromBrush ??
          (msg.startMm !== undefined && msg.endMm !== undefined
            ? [msg.startMm, msg.endMm]
            : msg.widthMm ?? msg.sizeMm);
        const cap = (msg.cap ?? 'round') as 'round' | 'flat';
        if (cap !== 'round' && cap !== 'flat') {
          return { ok: false, error: "cap must be 'round' or 'flat'" };
        }
        const smoothingMm = Math.max(0, num(msg.smoothingMm, 0));
        useStore.getState().sweepSelected(rawWidths, cap, smoothingMm);
        const after = useStore.getState();
        if (after.historyIndex === before) {
          return { ok: false, error: after.sweepNotice || 'Nothing was swept.' };
        }
        const present = new Set(after.document.elements.map((el) => el.id));
        const created = after.document.elements.filter((el) => !beforeIds.has(el.id));
        return {
          ok: true,
          addedId: created[0]?.id,
          ...(created.length > 1 ? { addedIds: created.map((el) => el.id) } : {}),
          consumed: ids.filter((id) => !present.has(id)),
          note: after.sweepNotice ?? undefined,
        };
      }
      if (op === 'unfill') {
        // Takes a fill, fretwork or lace back off: the cut is replaced by the
        // shapes it was made from, and a texture is deleted.
        const ids: string[] = msg.elementIds || msg.ids || store.selectedIds;
        if (!Array.isArray(ids) || ids.length < 1) {
          return { ok: false, error: 'elementIds must name the filled shape, the cut, or the texture' };
        }
        const beforeIds = new Set(store.document.elements.map((el) => el.id));
        store.setSelectedIds(ids);
        useStore.getState().removeFillSelected();
        const after = useStore.getState();
        const afterIds = new Set(after.document.elements.map((el) => el.id));
        const removedIds = [...beforeIds].filter((id) => !afterIds.has(id));
        if (removedIds.length === 0) return { ok: false, error: after.combineNotice || 'Nothing had a fill to remove.' };
        return { ok: true, removedIds, restoredIds: [...afterIds].filter((id) => !beforeIds.has(id)) };
      }
      if (op === 'repeat') {
        /*
         * Symmetry & Repeat. Not a combine, but on this tool for the reason
         * join is: the tool count the website advertises does not move. Adds
         * copies; the originals stay. Fields left out are the panel's.
         */
        const ids: string[] = msg.elementIds || msg.ids || store.selectedIds;
        if (!Array.isArray(ids) || ids.length < 1) {
          return { ok: false, error: 'elementIds must name at least one element to repeat' };
        }
        const known = new Set(store.document.elements.map((el) => el.id));
        const missing = ids.filter((id) => !known.has(id));
        if (missing.length) return { ok: false, error: `No such element: ${missing.join(', ')}` };
        const req = (msg.repeat ?? {}) as Record<string, unknown>;
        const kinds = ['radial', 'mirror', 'linear', 'grid'];
        if (req.kind !== undefined && !kinds.includes(req.kind as string)) {
          return { ok: false, error: `repeat.kind must be one of ${kinds.join(', ')}` };
        }
        const beforeIds = new Set(store.document.elements.map((el) => el.id));
        store.setSelectedIds(ids);
        useStore.getState().applyRepeatToSelected(req as RepeatRequest);
        const after = useStore.getState();
        const addedIds = after.document.elements.filter((el) => !beforeIds.has(el.id)).map((el) => el.id);
        if (addedIds.length === 0) return { ok: false, error: after.repeatNotice || 'Nothing was added.' };
        return { ok: true, addedIds, note: after.repeatNotice ?? undefined };
      }
      if (op === 'join' || op === 'unjoin') {
        /*
         * Join rides on combine rather than being a tool of its own because it
         * is the same question — make these one shape — asked of shapes that
         * do not overlap. Unlike the booleans it takes one id: a single line
         * of text is already several pieces.
         */
        const ids: string[] = msg.elementIds || msg.ids || store.selectedIds;
        if (!Array.isArray(ids) || ids.length < 1) {
          return { ok: false, error: 'elementIds must name at least one element' };
        }
        const known = new Set(store.document.elements.map((el) => el.id));
        const missing = ids.filter((id) => !known.has(id));
        if (missing.length) {
          return { ok: false, error: `No such element: ${missing.join(', ')}` };
        }

        const before = store.historyIndex;
        const beforeIds = new Set(store.document.elements.map((el) => el.id));
        store.setSelectedIds(ids);
        if (op === 'join') useStore.getState().joinSelected();
        else useStore.getState().unjoinSelected();

        let after = useStore.getState();
        if (after.historyIndex === before) {
          return { ok: false, error: after.joinNotice || `Nothing was ${op}ed.` };
        }
        // Joined or unjoined text is rebuilt from the font; wait for it, so
        // the next read of the document sees the bridges (or their absence)
        // rather than a stale outline.
        await after.vectorizeText();
        after = useStore.getState();
        const present = new Set(after.document.elements.map((el) => el.id));
        const created = after.document.elements.find((el) => !beforeIds.has(el.id));
        return {
          ok: true,
          ...(created ? { addedId: created.id } : {}),
          consumed: ids.filter((id) => !present.has(id)),
          // For unjoin: the pieces that came back, now selected.
          ...(op === 'unjoin' ? { restoredIds: after.selectedIds } : {}),
          note: after.joinNotice ?? undefined,
        };
      }
      // Papercut is a combine like the booleans — first id the window, the rest
      // paper — and so rides on them rather than adding a tool. Lace is a
      // papercut with the paper grown, and takes a window alone.
      if (!BOOLEAN_OP_LABEL[op as BooleanOp] && op !== 'fretwork' && op !== 'lace' && op !== 'fill') {
        return {
          ok: false,
          error: `op must be one of ${[...Object.keys(BOOLEAN_OP_LABEL), 'offset', 'inset', 'outset', 'sweep', 'unsweep', 'fretwork', 'lace', 'fill', 'unfill', 'repeat', 'join', 'unjoin'].join(', ')}`,
        };
      }
      const oneWillDo = op === 'lace' || op === 'fill';
      const ids: string[] = msg.elementIds || msg.ids || store.selectedIds;
      if (!Array.isArray(ids) || ids.length < (oneWillDo ? 1 : 2)) {
        return { ok: false, error: oneWillDo ? 'elementIds must name the shape to fill' : 'elementIds must name two or more elements' };
      }
      let fill: Partial<FillSettings> | undefined;
      if (op === 'fill') {
        const textures = TEXTURES.map((t) => t.id) as string[];
        const texture = (msg.texture ?? 'lace') as string;
        if (!textures.includes(texture)) {
          return { ok: false, error: `texture must be one of ${textures.join(', ')}` };
        }
        const mode = (msg.mode ?? 'cut') as string;
        if (mode !== 'cut' && mode !== 'lines' && mode !== 'engrave') {
          return { ok: false, error: "mode must be 'cut', 'lines' or 'engrave'" };
        }
        if (texture === 'lace' && mode !== 'cut') return { ok: false, error: "Lace is grown to be cut out; its only mode is 'cut'." };
        const sizeMm = typeof msg.sizeMm === 'number' && msg.sizeMm > 0 ? msg.sizeMm : null;
        fill = { texture: texture as FillSettings['texture'], mode, sizeMm };
      }
      const known = new Set(store.document.elements.map((el) => el.id));
      const missing = ids.filter((id) => !known.has(id));
      if (missing.length) {
        return { ok: false, error: `No such element: ${missing.join(', ')}` };
      }

      const before = new Set(store.document.elements.map((el) => el.id));
      store.setSelectedIds(ids);
      if (op === 'fretwork') useStore.getState().papercutSelected();
      else if (op === 'lace') useStore.getState().laceSelected();
      else if (op === 'fill') useStore.getState().fillSelected(fill);
      else useStore.getState().combineSelected(op);

      const after = useStore.getState();
      const created = after.document.elements.find((el) => !before.has(el.id));
      if (!created) {
        // The store refuses rather than emitting an empty path, and the
        // notice says why — pass it back as the error instead of reporting
        // a success that changed nothing.
        return { ok: false, error: after.combineNotice || 'Nothing was combined.' };
      }
      return {
        ok: true,
        addedId: created.id,
        consumed: ids.filter((id) => !after.document.elements.some((el) => el.id === id)),
        note: after.combineNotice ?? undefined,
      };
    }

    case 'etch_make_test_grid':
    case 'MAKE_TEST_GRID': {
      /*
       * Replaces the document, exactly as the dialog does. Said plainly in
       * the reply because an agent that expected an addition would
       * otherwise report the drawing as lost.
       */
      const opts: TestGridOptions = { ...DEFAULT_TEST_GRID, ...(msg.options || {}) };
      const plan = buildTestGrid(store.document, opts, jobTools(store.document, store.cncTools));
      store.setDocument(plan.document);
      // Labels are the point of the grid, and an un-vectorized text element
      // is skipped by the planner — a grid sent straight to the machine
      // would come back as anonymous squares.
      await useStore.getState().vectorizeText();
      return {
        ok: true,
        replacedDocument: true,
        cells: opts.cols * opts.rows,
        neededMm: { width: plan.neededWidth, height: plan.neededHeight },
        warning: plan.warning ?? undefined,
        document: useStore.getState().document,
      };
    }

    case 'etch_list_capabilities':
    case 'LIST_CAPABILITIES': {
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
          'test-grid', 'registration-holes', 'pack-parts', 'living-hinge', 'perforation',
          ...ORNAMENTS.map((o) => o.id),
        ],
        clipartCount: CLIP_ART_INDEX.length,
        drawingTools: [
          'select', 'freehand', 'grid-freehand', 'bezier', 'node-edit',
          'line', 'rect', 'circle', 'polygon', 'star', 'text', 'mandala',
          // 'fill' clicks inside enclosed lines; 'erase' masks part of a layer
          // out of the job without changing the drawing. Both were in the
          // toolbar before they were in this list.
          'fill', 'erase',
        ],
        /*
         * How a part is held to the sheet, which is machine-specific: a tab is
         * material left at the bottom of a cut, which a beam cannot leave, and
         * a bridge is a stretch of line left uncut, which a router does not
         * need. Both are `etch_update_layer` fields on a cut layer.
         */
        holding: machineKind(store.document) === 'laser' ? 'bridges' : 'tabs',
      };
    }

    default:
      return { ok: false, error: `Unknown MCP command: ${cmd}. LIST_COMMANDS names every command this app takes.` };
  }
}

export function useMCPBridge() {
  useEffect(() => {
    // The MCP hub is a separate local process (physbox_mcp) listening on 3142,
    // not the Vite dev server: the browser dials the hub directly and announces
    // itself with HELLO, exactly as Mesh does. Deliberately not dev-gated — the
    // hub runs on the user's own machine, so the hosted build reaches it too.
    // ws://localhost is exempt from mixed-content blocking because localhost is
    // a potentially trustworthy origin, which is why this works from https.
    // (The old dev-only guard was needed when this URL came from location.host:
    // a hosted page's failed upgrade was answered by our own nginx with
    // index.html, and the retry re-requested it forever. An absolute localhost
    // URL just fails to connect and retries quietly, exactly as Mesh does.)

    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let dead = false;

    function connect() {
      if (dead) return;
      const params = new URLSearchParams(location.search);
      const rawPort = params.get('mcpPort');
      const parsedPort = rawPort && /^\d+$/.test(rawPort) ? Number(rawPort) : 3142;
      const wsPort = parsedPort >= 1024 && parsedPort <= 65535 ? parsedPort : 3142;
      const socket = new WebSocket(`ws://localhost:${wsPort}`);
      ws = socket;

      socket.onopen = () => {
        /*
         * The handshake also offers this tab's session, as a fallback
         * credential for the MCP server's cloud tools — the ones that read the
         * run archive over HTTPS rather than driving this tab. It means an
         * agent can answer a question about last month's job with no setup at
         * all, as long as the app is open.
         *
         * The server treats it as a last resort behind PHYSBOX_API_TOKEN and its
         * config file, because this socket has no origin check. It is localhost
         * only, and the server binds loopback.
         */
        socket.send(JSON.stringify({
          event: 'HELLO',
          app: 'etch',
          port: location.port,
          token: getStoredAuthToken() ?? undefined,
          ...tabIdentity(),
        }));
      };

      socket.onmessage = async (event) => {
        let msg: MCPMessage;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        const cmd = msg.command || msg.cmd;
        const id = msg.id ?? msg.reqId;
        if (!cmd) return;

        // Raised before the command runs and lowered in `finally`, so the
        // status pill is up for exactly as long as work is actually happening
        // — including the slow ones (a toolpath plan, an image trace) where
        // the canvas would otherwise just sit there looking idle.
        useStore.getState().incrementMcpActive();

        // Still on it, every 2 s: the hub waits as long as these keep coming,
        // so a long command (a toolpath plan, an image trace) is not reported
        // as timed out while it runs, and a tab that has died still is.
        const working = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ event: 'WORKING', cmd, id }));
        }, 2000);

        // The hub keys pending requests off `id` and reads the payload out of
        // `data`, so the reply has to be wrapped rather than spread flat.
        try {
          const data = await handleMCPCommand(cmd, msg);
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ event: 'RESULT', cmd, id, data }));
          }
        } catch (err) {
          console.error('[MCP Bridge] Command error:', err);
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ event: 'ERROR', cmd, id, error: String(err) }));
          }
        } finally {
          clearInterval(working);
          useStore.getState().decrementMcpActive();
        }
      };

      socket.onclose = () => {
        if (!dead && ws === socket) {
          retryTimer = setTimeout(connect, 2000);
        }
      };

      socket.onerror = () => {
        socket.close();
      };
    }

    connect();

    return () => {
      dead = true;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
      // Nothing can reply for a command once the bridge is gone, so don't leave
      // its pill behind (a dev-time remount would otherwise strand it).
      useStore.getState().resetMcpActive();
    };
  }, []);
}
