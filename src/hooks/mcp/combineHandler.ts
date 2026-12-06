import { useStore, type RepeatRequest } from '../../store/useStore';
import { BOOLEAN_OP_LABEL, type BooleanOp } from '../../utils/booleanOps';
import { MIN_OFFSET_MM } from '../../utils/offsetShape';
import { BRUSH_PROFILES, widthsForBrushProfile } from '../../utils/sweepPath';
import { hasFreshOutline } from '../../utils/textVectorizer';
import { TEXTURES } from '../../utils/textureFill';
import type { FillSettings } from '../../types/etch';
import {
  asNumber,
  asRecord,
  asString,
  asStringArray,
  num,
  registerAliases,
  round3,
  type MCPHandler,
  type MCPMessage,
  type MCPResult,
  type MCPStore,
} from './types';

function resolveElementIds(msg: MCPMessage, store: MCPStore): string[] | null {
  if (msg.elementIds !== undefined) return asStringArray(msg.elementIds) ?? null;
  if (msg.ids !== undefined) return asStringArray(msg.ids) ?? null;
  return store.selectedIds;
}

function findMissingIds(ids: string[], store: MCPStore): string[] {
  const known = new Set(store.document.elements.map((el) => el.id));
  return ids.filter((id) => !known.has(id));
}

async function handleOffset(
  op: 'offset' | 'inset' | 'outset',
  msg: MCPMessage,
  store: MCPStore
): Promise<MCPResult> {
  const ids = resolveElementIds(msg, store);
  if (!ids || ids.length < 1) {
    return { ok: false, error: 'elementIds must name at least one shape to offset' };
  }
  const missing = findMissingIds(ids, store);
  if (missing.length) return { ok: false, error: `No such element: ${missing.join(', ')}` };

  const rawDist = msg.distanceMm ?? msg.deltaMm ?? msg.offsetMm ?? msg.sizeMm;
  const dist = num(rawDist, NaN);
  if (!Number.isFinite(dist) || Math.abs(dist) < MIN_OFFSET_MM) {
    return {
      ok: false,
      error:
        'Provide distanceMm (or sizeMm) in mm — positive to grow (outset), negative to shrink (inset).',
    };
  }
  const deltaMm = op === 'inset' ? -Math.abs(dist) : op === 'outset' ? Math.abs(dist) : dist;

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

function handleSweep(op: 'sweep' | 'unsweep', msg: MCPMessage, store: MCPStore): MCPResult {
  const ids = resolveElementIds(msg, store);
  if (!ids || ids.length < 1) {
    return { ok: false, error: 'elementIds must name at least one curve or swept shape' };
  }
  const missing = findMissingIds(ids, store);
  if (missing.length) return { ok: false, error: `No such element: ${missing.join(', ')}` };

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
          typeof msg.widths === 'string' ? msg.widths : undefined
        )
      : null;
  const rawWidths =
    msg.widths ??
    fromBrush ??
    (msg.startMm !== undefined && msg.endMm !== undefined
      ? [msg.startMm, msg.endMm]
      : (msg.widthMm ?? msg.sizeMm));
  const cap = (msg.cap ?? 'round') as 'round' | 'flat';
  if (cap !== 'round' && cap !== 'flat') {
    return { ok: false, error: "cap must be 'round' or 'flat'" };
  }
  const smoothingMm = Math.max(0, num(msg.smoothingMm, 0));
  useStore.getState().sweepSelected(rawWidths as string | number | number[], cap, smoothingMm);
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

function handleUnfill(msg: MCPMessage, store: MCPStore): MCPResult {
  const ids = resolveElementIds(msg, store);
  if (!ids || ids.length < 1) {
    return { ok: false, error: 'elementIds must name the filled shape, the cut, or the texture' };
  }
  const beforeIds = new Set(store.document.elements.map((el) => el.id));
  store.setSelectedIds(ids);
  useStore.getState().removeFillSelected();
  const after = useStore.getState();
  const afterIds = new Set(after.document.elements.map((el) => el.id));
  const removedIds = [...beforeIds].filter((id) => !afterIds.has(id));
  if (removedIds.length === 0) {
    return { ok: false, error: after.combineNotice || 'Nothing had a fill to remove.' };
  }
  return {
    ok: true,
    removedIds,
    restoredIds: [...afterIds].filter((id) => !beforeIds.has(id)),
  };
}

function handleRepeat(msg: MCPMessage, store: MCPStore): MCPResult {
  const ids = resolveElementIds(msg, store);
  if (!ids || ids.length < 1) {
    return { ok: false, error: 'elementIds must name at least one element to repeat' };
  }
  const missing = findMissingIds(ids, store);
  if (missing.length) return { ok: false, error: `No such element: ${missing.join(', ')}` };

  const req = asRecord(msg.repeat) ?? {};
  const kinds = ['radial', 'mirror', 'linear', 'grid'];
  if (req.kind !== undefined && !kinds.includes(String(req.kind))) {
    return { ok: false, error: `repeat.kind must be one of ${kinds.join(', ')}` };
  }
  const beforeIds = new Set(store.document.elements.map((el) => el.id));
  store.setSelectedIds(ids);
  useStore.getState().applyRepeatToSelected(req as RepeatRequest);
  const after = useStore.getState();
  const addedIds = after.document.elements
    .filter((el) => !beforeIds.has(el.id))
    .map((el) => el.id);
  if (addedIds.length === 0) {
    return { ok: false, error: after.repeatNotice || 'Nothing was added.' };
  }
  return { ok: true, addedIds, note: after.repeatNotice ?? undefined };
}

async function handleJoin(
  op: 'join' | 'unjoin',
  msg: MCPMessage,
  store: MCPStore
): Promise<MCPResult> {
  const ids = resolveElementIds(msg, store);
  if (!ids || ids.length < 1) {
    return { ok: false, error: 'elementIds must name at least one element' };
  }
  const missing = findMissingIds(ids, store);
  if (missing.length) return { ok: false, error: `No such element: ${missing.join(', ')}` };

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

/*
 * Booleans, driven by ids rather than by the selection.
 *
 * An agent has no pointer, so "select these two and press Subtract"
 * has to be one call. The ids are set as the selection first because
 * the order *is* the operation: the first id is the base, and for
 * subtract it is the shape being cut into.
 */
const combine: MCPHandler = async (msg, store) => {
  const rawOp = asString(msg.op) ?? asString(msg.operation) ?? '';
  // 'papercut' was the op's first name; it still answers to it.
  const op = rawOp === 'papercut' ? 'fretwork' : rawOp;

  if (op === 'offset' || op === 'inset' || op === 'outset') {
    return handleOffset(op, msg, store);
  }
  if (op === 'sweep' || op === 'unsweep') {
    return handleSweep(op, msg, store);
  }
  if (op === 'unfill') {
    return handleUnfill(msg, store);
  }
  if (op === 'repeat') {
    return handleRepeat(msg, store);
  }
  if (op === 'join' || op === 'unjoin') {
    return handleJoin(op, msg, store);
  }

  // Papercut is a combine like the booleans — first id the window, the rest
  // paper — and so rides on them rather than adding a tool. Lace is a
  // papercut with the paper grown, and takes a window alone.
  if (
    !BOOLEAN_OP_LABEL[op as BooleanOp] &&
    op !== 'fretwork' &&
    op !== 'lace' &&
    op !== 'fill'
  ) {
    return {
      ok: false,
      error: `op must be one of ${[...Object.keys(BOOLEAN_OP_LABEL), 'offset', 'inset', 'outset', 'sweep', 'unsweep', 'fretwork', 'lace', 'fill', 'unfill', 'repeat', 'join', 'unjoin'].join(', ')}`,
    };
  }

  const oneWillDo = op === 'lace' || op === 'fill';
  const ids = resolveElementIds(msg, store);
  if (!ids || ids.length < (oneWillDo ? 1 : 2)) {
    return {
      ok: false,
      error: oneWillDo
        ? 'elementIds must name the shape to fill'
        : 'elementIds must name two or more elements',
    };
  }

  let fill: Partial<FillSettings> | undefined;
  if (op === 'fill') {
    const textures = TEXTURES.map((t) => t.id) as string[];
    const texture = asString(msg.texture) ?? 'lace';
    if (!textures.includes(texture)) {
      return { ok: false, error: `texture must be one of ${textures.join(', ')}` };
    }
    const mode = asString(msg.mode) ?? 'cut';
    if (mode !== 'cut' && mode !== 'lines' && mode !== 'engrave') {
      return { ok: false, error: "mode must be 'cut', 'lines' or 'engrave'" };
    }
    if (texture === 'lace' && mode !== 'cut') {
      return { ok: false, error: "Lace is grown to be cut out; its only mode is 'cut'." };
    }
    const rawSize = asNumber(msg.sizeMm);
    const sizeMm = rawSize !== undefined && rawSize > 0 ? rawSize : null;
    fill = { texture: texture as FillSettings['texture'], mode, sizeMm };
  }

  const missing = findMissingIds(ids, store);
  if (missing.length) return { ok: false, error: `No such element: ${missing.join(', ')}` };

  const before = new Set(store.document.elements.map((el) => el.id));
  store.setSelectedIds(ids);
  if (op === 'fretwork') useStore.getState().papercutSelected();
  else if (op === 'lace') useStore.getState().laceSelected();
  else if (op === 'fill') useStore.getState().fillSelected(fill);
  else useStore.getState().combineSelected(op as BooleanOp);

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
};

export const combineHandlers = registerAliases([
  [['etch_combine', 'COMBINE'], combine],
]);
