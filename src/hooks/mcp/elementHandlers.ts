import { useStore } from '../../store/useStore';
import { CLIP_ART_INDEX, buildSymbolElement, loadClipArtItem } from '../../utils/clipArtLibrary';
import {
  DEFAULT_IMAGE_OPTIONS,
  loadImageElement,
  processImageCanvas,
  type ImageProcessOptions,
} from '../../utils/imageProcessor';
import { planImageImport } from '../../utils/imageImport';
import { jobTools } from '../../utils/tooling';
import {
  BRUSH_PROFILES,
  sweepElement,
  parseWidthsInput,
  widthsForBrushProfile,
} from '../../utils/sweepPath';
import { getBedBBox } from '../../utils/geom';
import { floodFillRegion, fillElement, fillTargetLayerId, isFloodFillFailure } from '../../utils/floodFill';
import { DEFAULT_ERASER_WIDTH_MM, MIN_ERASER_WIDTH_MM } from '../../utils/eraseMask';
import type { Pt } from '../../utils/pathFlatten';
import type { EtchElement, EtchLayer } from '../../types/etch';
import {
  asNonEmptyString,
  asNumber,
  asRecord,
  asString,
  num,
  registerAliases,
  round3,
  type MCPHandler,
} from './types';

/*
  One element, changed in place. Without this the only way to nudge a single
  shape was to send the whole elements array back through etch_set_document,
  which silently discards anything that changed on the canvas in between.
*/
const updateElement: MCPHandler = (msg, store) => {
  // elementId first: 'id' is also the request envelope's own key, and a
  // payload that carried one used to overwrite it.
  const id = asNonEmptyString(msg.elementId) ?? asNonEmptyString(msg.id);
  if (!id) return { ok: false, error: 'id is required' };
  const updates = asRecord(msg.updates);
  if (!updates) return { ok: false, error: 'updates must be an object of element fields' };
  const existing = store.document.elements.find((el) => el.id === id);
  if (!existing) return { ok: false, error: `No element with id '${id}'` };
  // id and type are identity, not properties: changing either in place
  // would leave a rect carrying a circle's fields.
  if ('id' in updates || 'type' in updates) {
    return {
      ok: false,
      error: "An element's id and type cannot be changed — delete it and add the replacement",
    };
  }
  store.updateElement(id, updates as Partial<EtchElement>);
  const next = useStore.getState().document.elements.find((el) => el.id === id);
  return { ok: true, element: next };
};

const addElement: MCPHandler = async (msg, store) => {
  const el = asRecord(msg.element);
  if (!el) return { ok: false, error: 'element descriptor required' };

  // A symbol named by id but sent without path data machines as
  // nothing, which looks exactly like an add that worked. Fill it in
  // from the library rather than making the caller know that a symbol
  // is really a path plus a viewBox scale.
  const symbolId = asNonEmptyString(el.symbolId);
  if (el.type === 'symbol' && symbolId && !el.d) {
    const symbol = await loadClipArtItem(symbolId);
    if (!symbol) return { ok: false, error: `Clip art '${symbolId}' not found` };
    const built = buildSymbolElement(symbol, {
      docWidth: store.document.width,
      docHeight: store.document.height,
      layerId: asNonEmptyString(el.layerId) || store.activeLayerId || store.document.layers[0]?.id,
      strokeColor: asString(el.strokeColor),
      size: asNumber(el.w) ?? asNumber(el.h),
      x: asNumber(el.x),
      y: asNumber(el.y),
      rotation: asNumber(el.rotation),
      id: asNonEmptyString(el.id),
    });
    store.addElement({ ...built, name: asNonEmptyString(el.name) || built.name });
    return { ok: true, addedId: built.id };
  }

  const resolvedLayerId = asNonEmptyString(el.layerId) || 'cut';
  const targetLayer = store.document.layers.find((l) => l.id === resolvedLayerId);
  const defaultStroke = targetLayer?.color || '#ef4444';
  const elType = (asNonEmptyString(el.type) || 'rect') as EtchElement['type'];
  const isClosedShape = ['rect', 'circle', 'polygon', 'star', 'path', 'text'].includes(elType);
  const defaultMachining =
    el.machining === undefined && targetLayer?.operation === 'fill' && isClosedShape
      ? 'filled'
      : undefined;

  let fullEl: Record<string, unknown> = {
    id: asNonEmptyString(el.id) || `el_${Date.now()}`,
    name: asNonEmptyString(el.name) || 'Agent Element',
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
    strokeColor: asNonEmptyString(el.strokeColor) || defaultStroke,
    fillColor: asNonEmptyString(el.fillColor) || 'none',
    ...(defaultMachining ? { machining: defaultMachining } : {}),
    visible: true,
    locked: false,
    ...el,
  };

  // Allow an agent to attach a width profile or named brush directly when
  // adding a curve (`widths: [6, 12, 5, 9, 0]`, `brush: 'snake', widthMm: 12`,
  // or `sweep: { widths: [...] }`), so creating and sweeping a spine does
  // not need a second round trip.
  const elSweep = asRecord(el.sweep);
  const brushName = el.brush ?? el.profile ?? elSweep?.profile;
  const brushWidthMm = num(el.widthMm ?? el.sizeMm, 6);
  const fromBrush =
    typeof brushName === 'string' && brushName !== 'none'
      ? widthsForBrushProfile(
          brushName as (typeof BRUSH_PROFILES)[number]['id'],
          brushWidthMm,
          typeof el.widths === 'string' ? el.widths : undefined
        )
      : null;
  const rawWidths =
    el.widths ?? fromBrush ?? (elSweep && !elSweep.spineD ? elSweep.widths : undefined);
  if (rawWidths !== undefined) {
    const cap = (el.cap ?? elSweep?.cap ?? 'round') as 'round' | 'flat';
    if (cap !== 'round' && cap !== 'flat') {
      return { ok: false, error: "cap must be 'round' or 'flat'" };
    }
    const smoothingMm = Math.max(0, num(el.smoothingMm ?? elSweep?.smoothingMm, 0));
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
    const baseSpineEl = baseSpine as unknown as EtchElement;
    const swept = sweepElement(baseSpineEl, parsed, cap, smoothingMm);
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
      madeFrom: { label: 'Sweep', elements: [baseSpineEl], origin: { x: swept.x, y: swept.y } },
    };
  }
  const typedEl = fullEl as unknown as EtchElement;
  store.addElement(typedEl);
  return { ok: true, addedId: typedEl.id };
};

const deleteElement: MCPHandler = (msg, store) => {
  const singleId = asNonEmptyString(msg.elementId) ?? asNonEmptyString(msg.id);
  const ids: string[] = Array.isArray(msg.ids)
    ? msg.ids.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : singleId
      ? [singleId]
      : [];
  if (ids.length === 0) return { ok: false, error: 'id (or ids) is required' };
  const existing = new Set(store.document.elements.map((e) => e.id));
  const toDelete = ids.filter((id) => existing.has(id));
  if (toDelete.length === 0) {
    return { ok: false, error: `No matching element found for ${ids.join(', ')}` };
  }
  store.deleteElements(toDelete);
  return {
    ok: true,
    deletedIds: toDelete,
    remainingCount: useStore.getState().document.elements.length,
  };
};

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
const updateLayer: MCPHandler = (msg, store) => {
  const layerId = asNonEmptyString(msg.layerId) ?? asNonEmptyString(msg.id);
  if (!layerId) return { ok: false, error: 'layerId is required' };
  const updates = asRecord(msg.updates);
  if (!updates) return { ok: false, error: 'updates must be an object of layer fields' };
  if (!store.document.layers.some((l) => l.id === layerId)) {
    return { ok: false, error: `No layer with id '${layerId}'` };
  }
  if ('id' in updates) {
    return { ok: false, error: "A layer's id cannot be changed — elements are homed by it" };
  }
  store.updateLayer(layerId, updates as Partial<EtchLayer>);
  return {
    ok: true,
    layer: useStore.getState().document.layers.find((l) => l.id === layerId),
  };
};

const listClipart: MCPHandler = () => ({
  ok: true,
  clipart: CLIP_ART_INDEX.map((s) => ({
    id: s.id,
    name: s.name,
    category: s.category,
  })),
});

const addClipart: MCPHandler = async (msg, store) => {
  const symbolId = asString(msg.symbolId) ?? '';
  const symbol = await loadClipArtItem(symbolId);
  if (!symbol) return { ok: false, error: `Clip art '${String(msg.symbolId)}' not found` };

  const doc = store.document;
  const reqLayerId = asNonEmptyString(msg.layerId);
  const layerId =
    reqLayerId && doc.layers.some((l) => l.id === reqLayerId)
      ? reqLayerId
      : store.activeLayerId || doc.layers[0]?.id;
  const el = buildSymbolElement(symbol, {
    docWidth: doc.width,
    docHeight: doc.height,
    layerId,
    strokeColor: doc.layers.find((l) => l.id === layerId)?.color,
    size: asNumber(msg.size),
    x: asNumber(msg.x),
    y: asNumber(msg.y),
    rotation: asNumber(msg.rotation),
  });
  store.addElement(el);
  return { ok: true, addedId: el.id, sizeMm: el.w };
};

/**
 * The four import modes, driven by an agent instead of the dialog.
 *
 * Bytes only: a remote URL drawn into a canvas taints it and
 * `getImageData` then throws, so an http source would fail here in a
 * way that looks like a broken image rather than a same-origin rule.
 */
const addImage: MCPHandler = async (msg, store) => {
  const raw = asNonEmptyString(msg.image) ?? asNonEmptyString(msg.dataUrl) ?? '';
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
  const requested = (asRecord(msg.options) ?? {}) as Partial<ImageProcessOptions>;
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

  const reqLayerId = asNonEmptyString(msg.layerId);
  const layerId =
    reqLayerId && doc.layers.some((l) => l.id === reqLayerId)
      ? reqLayerId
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
  const msgX = asNumber(msg.x);
  const msgY = asNumber(msg.y);
  const placedElement =
    element && (msgX !== undefined || msgY !== undefined)
      ? { ...element, x: msgX ?? element.x, y: msgY ?? element.y }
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
};

/*
 * The paint bucket, by coordinate. An agent has no pointer, so "click
 * inside the petal" is "fill at this point in mm". Same code as the
 * tool, so the region an agent gets is the region a click would.
 */
const fillRegion: MCPHandler = (msg, store) => {
  const x = Number(msg.x);
  const y = Number(msg.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { ok: false, error: 'x and y (mm, document space) are required' };
  }
  const doc = store.document;
  const result = floodFillRegion(doc, { x, y });
  if (isFloodFillFailure(result)) return { ok: false, error: result.error };
  const reqLayerId = asNonEmptyString(msg.layerId);
  const layerId =
    reqLayerId && doc.layers.some((l) => l.id === reqLayerId)
      ? reqLayerId
      : fillTargetLayerId(doc, store.activeLayerId);
  const layer = doc.layers.find((l) => l.id === layerId);
  const el = fillElement(result, layerId, layer?.color ?? '#3b82f6');
  store.addElement(el);
  const notes: string[] = [];
  if (result.openToStock) {
    notes.push(
      'The region reached the edge of the stock: the point was outside every closed shape, so this is the background.'
    );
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
};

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
const erase: MCPHandler = (msg, store) => {
  const raw = Array.isArray(msg.points) ? msg.points : [];
  const points: Pt[] = raw
    .map((p) => {
      const rec = asRecord(p);
      return { x: Number(rec?.x), y: Number(rec?.y) };
    })
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (points.length === 0) {
    return { ok: false, error: 'points must be one or more {x, y} in mm, document space' };
  }
  const width = Number(msg.width ?? DEFAULT_ERASER_WIDTH_MM);
  if (!Number.isFinite(width) || width < MIN_ERASER_WIDTH_MM) {
    return { ok: false, error: `width must be at least ${MIN_ERASER_WIDTH_MM} mm` };
  }
  const doc = store.document;
  const reqLayerId = asNonEmptyString(msg.layerId);
  const layerId =
    reqLayerId && doc.layers.some((l) => l.id === reqLayerId)
      ? reqLayerId
      : store.activeLayerId || doc.layers[0]?.id;
  if (!layerId) return { ok: false, error: 'This document has no layers to erase on' };

  const ox = points[0].x;
  const oy = points[0].y;
  const d =
    'M 0 0' +
    points
      .slice(1)
      .map((p) => ` L ${(p.x - ox).toFixed(3)} ${(p.y - oy).toFixed(3)}`)
      .join('');
  const el = {
    id: asNonEmptyString(msg.id) || `erase_${Date.now()}`,
    name: asNonEmptyString(msg.name) || 'Eraser',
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
  const layerName = doc.layers.find((l) => l.id === layerId)?.name;
  return {
    ok: true,
    addedId: el.id,
    layerId,
    layerName,
    widthMm: width,
    note:
      `Masks "${layerName}" only. Nothing underneath is ` +
      `changed — delete this element and all of it is machined again.`,
  };
};

export const elementHandlers = registerAliases([
  [['etch_update_element', 'UPDATE_ELEMENT'], updateElement],
  [['etch_add_element', 'ADD_ELEMENT'], addElement],
  [['etch_delete_element', 'DELETE_ELEMENT'], deleteElement],
  [['etch_update_layer', 'UPDATE_LAYER'], updateLayer],
  [['etch_list_clipart', 'LIST_CLIPART'], listClipart],
  [['etch_add_clipart', 'ADD_CLIPART'], addClipart],
  [['etch_add_image', 'ADD_IMAGE'], addImage],
  [['etch_fill_region', 'FILL_REGION'], fillRegion],
  [['etch_erase', 'ERASE'], erase],
]);
