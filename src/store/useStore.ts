import { create } from 'zustand';
import type {
  EtchDocument,
  EtchElement,
  EtchLayer,
  EtchObject,
  ToolMode,
  MandalaSettings,
  RepeatSettings,
  FillSettings,
  BedProbeGrid,
  SweepCap,
  BrushSettings,
} from '../types/etch';
import type { DocsTabId } from '../docs/docsContent';
import { presetSync, saveCloudPreset, removeCloudPreset } from '../utils/cloudSync';
import { getStoredAuthToken } from '../utils/apiClient';
import { THROUGH_CUT_OVERCUT_MM, type MaterialId } from '../utils/materials';
import {
  readLaserSource,
  writeLaserSource,
  type LaserSource,
} from '../utils/machineSettings';
import {
  readCncTools,
  writeCncTools,
  resetCncTools as resetCncToolsUtil,
  editedToolIds,
  sanitizeStoredTool,
  snapshotDocumentTools,
  jobTools,
  machineKind,
  suggestTool,
  DEFAULT_TOOL,
  type ToolProfile,
} from '../utils/tooling';
import type { RackTool } from '@physbox-io/machining';
import { PRESET_ETCHINGS, DEFAULT_PRESET, DEFAULT_PRESET_ID } from '../presets/presetEtchings';
import { parseEtchDeepLink } from '../utils/deepLink';
import { MAX_REPEAT_ADDED, repeatCount, repeatElements, selectionCentre, type RepeatSpec } from '../utils/repeatPattern';
import { TEXTURES, autoTextureSize, textureCut, textureEngrave, textureLimits } from '../utils/textureFill';
import { replanField } from '../utils/generatedField';
import { groupElements, newObjectId, objectNameFor, pruneObjects, ungroupObject } from '../utils/objects';
import type { LivingHingePlan } from '../utils/livingHinge';
import type { PerforationPlan } from '../utils/perforation';
import type { OrnamentPlan } from '../utils/ornaments';
import { getBedBBox } from '../utils/geom';
import { DEFAULT_ERASER_WIDTH_MM, MIN_ERASER_WIDTH_MM } from '../utils/eraseMask';
import type { RegistrationPlan } from '../utils/registration';
import {
  BOOLEAN_OP_LABEL,
  MIN_FEATURE_MM,
  booleanElements,
  isBooleanFailure,
  type BooleanOp,
} from '../utils/booleanOps';
import { beautifyElements } from '../utils/beautify';
import { offsetElements, MIN_OFFSET_MM } from '../utils/offsetShape';
import { sweepElement, resweepLocalSpine, parseWidthsInput } from '../utils/sweepPath';
import { nodesToPath, pathToNodes } from '../utils/bezierNodes';
import { joinElements, joinOutlineD } from '../utils/joinPieces';
import { papercut, type PapercutOutcome } from '../utils/papercut';
import { laceCut } from '../utils/laceCut';
import { hasFreshOutline } from '../utils/textVectorizer';
import { defaultsFor, type ShapeKind } from '../utils/parametricShapes';
import {
  clusterParts,
  packParts,
  applyPlacement,
  partGapMm,
  type Part,
} from '../utils/packParts';
import { cloudAutosave } from '../utils/cloudDocuments';
import { markJobClean, markSheetClean, markSheetUnsaved, unsavedWork, updateCleanRef } from '../utils/unsavedWork';
import { recordRecent, renameRecent, forgetRecent } from '../utils/recentDocuments';
import { copyName } from '../utils/documentCatalog';

/** localStorage key for user-saved documents (mirrors physics_user_presets). */
export const USER_PRESETS_KEY = 'etch_user_presets';

/**
 * Jobs the account holds that this browser had no room for, for the session.
 * Listed and opened with the rest; every read and write below goes round them.
 */
const accountOnly: Record<string, EtchDocument> = {};

export function readUserPresets(): Record<string, EtchDocument> {
  try {
    return { ...accountOnly, ...JSON.parse(localStorage.getItem(USER_PRESETS_KEY) || '{}') };
  } catch {
    return { ...accountOnly };
  }
}

function writeUserPresets(presets: Record<string, EtchDocument>) {
  const stored = { ...presets };
  const nextAccountOnly: Record<string, EtchDocument> = {};
  for (const name of Object.keys(accountOnly)) {
    if (Object.hasOwn(presets, name)) {
      nextAccountOnly[name] = presets[name];
      delete stored[name];
    }
  }
  // Persist to localStorage BEFORE mutating `accountOnly`, so a QuotaExceededError
  // never deletes an existing `accountOnly` preset from memory.
  localStorage.setItem(USER_PRESETS_KEY, JSON.stringify(stored));
  for (const name of Object.keys(accountOnly)) delete accountOnly[name];
  Object.assign(accountOnly, nextAccountOnly);
}

/**
 * Writes the presets, leaving `name` to the account alone when this browser is
 * full and there is an account to leave it with. True if that is where it went.
 */
function writeOrLeaveWithAccount(presets: Record<string, EtchDocument>, name: string): boolean {
  try {
    writeUserPresets(presets);
    return false;
  } catch (e) {
    if (!getStoredAuthToken() || !(e instanceof DOMException)) throw e;
    accountOnly[name] = presets[name];
    return true;
  }
}

/** Deep clone so edits never mutate the module-level preset objects. */
function cloneDoc(doc: EtchDocument): EtchDocument {
  return sanitizeDoc(JSON.parse(JSON.stringify(doc)));
}

/**
 * Repairs documents written by older versions of the app.
 *
 * Text elements could pick up `w`/`h` from a resize handle that wrote them
 * without anything reading them back — inert, but it is stale state that would
 * confuse anyone reading a saved file, and the sidebar shows a Width/Height
 * field for any element that has them, so it also showed two boxes that did
 * nothing. Stripped on load rather than migrated in place, so opening an old
 * document is enough to clean it.
 */
/** Maximum undo snapshots retained per tab to prevent unbounded memory growth. */
const MAX_HISTORY = 100;

function pushHistory(
  history: EtchDocument[],
  historyIndex: number,
  nextDoc: EtchDocument
): { history: EtchDocument[]; historyIndex: number } {
  const next = history.slice(0, historyIndex + 1);
  next.push(nextDoc);
  const capped = next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
  return { history: capped, historyIndex: capped.length - 1 };
}

function syncCurrentHistory(
  state: { document: EtchDocument; history: EtchDocument[]; historyIndex: number },
  nextDoc: EtchDocument
): { document: EtchDocument; history: EtchDocument[] } {
  const nextHistory =
    state.history[state.historyIndex] === state.document
      ? state.history.map((h, i) => (i === state.historyIndex ? nextDoc : h))
      : state.history;
  return { document: nextDoc, history: nextHistory };
}

function stripControlChars(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    out += s.charCodeAt(i) < 32 ? ' ' : s[i];
  }
  return out;
}

export function sanitizeDoc(doc: EtchDocument): EtchDocument {
  // Repair invalid core dimensions / grid size on untrusted JSON, MCP, or share links.
  const width = Number.isFinite(doc.width) && doc.width > 0 ? doc.width : 300;
  const height = Number.isFinite(doc.height) && doc.height > 0 ? doc.height : 200;
  const gridSize = Number.isFinite(doc.gridSize) && doc.gridSize > 0 ? doc.gridSize : 10;
  const safeName = typeof doc.name === 'string' ? stripControlChars(doc.name) : doc.name;

  let touched =
    width !== doc.width ||
    height !== doc.height ||
    gridSize !== doc.gridSize ||
    safeName !== doc.name;
  let nextDoc: EtchDocument = touched ? { ...doc, name: safeName, width, height, gridSize } : doc;

  // Carried tools arrive from files, the account and agents like any other
  // field, and decide the cutter compensation, so each is checked the way a
  // stored rack is. One that fails is dropped and re-taken from the rack.
  if (nextDoc.tools !== undefined) {
    const tools = Array.isArray(nextDoc.tools)
      ? nextDoc.tools.map(sanitizeStoredTool).filter((t): t is ToolProfile => t !== null)
      : [];
    nextDoc = { ...nextDoc, tools };
    touched = true;
  }

  // Guarantee at least one layer and deduplicate layer IDs.
  const rawLayers = Array.isArray(nextDoc.layers) ? nextDoc.layers : [];
  let layers = rawLayers;
  if (layers.length === 0) {
    layers = [
      {
        id: 'cut',
        name: 'Cut',
        color: '#ef4444',
        operation: 'cut',
        power: 85,
        speed: 400,
        passes: 1,
        zDepth: 3,
        visible: true,
        locked: false,
      },
    ];
    touched = true;
  } else {
    const seenLayerIds = new Set<string>();
    const dedupedLayers = layers.map((l, idx) => {
      if (l.id && !seenLayerIds.has(l.id)) {
        seenLayerIds.add(l.id);
        return l;
      }
      touched = true;
      let id = `${l.id || 'layer'}_${idx + 1}`;
      while (seenLayerIds.has(id)) id += '_1';
      seenLayerIds.add(id);
      return { ...l, id };
    });
    if (touched) layers = dedupedLayers;
  }
  const layerIds = new Set(layers.map((l) => l.id));
  const fallbackLayerId = layers[0].id;

  const seenElIds = new Set<string>();
  const rawElements = Array.isArray(nextDoc.elements) ? nextDoc.elements : [];
  const elements = rawElements.map((el, idx) => {
    let item = el;
    if (item.type === 'text' && (item.w !== undefined || item.h !== undefined)) {
      touched = true;
      const rest = { ...item };
      delete rest.w;
      delete rest.h;
      item = rest;
    }
    if (!item.layerId || !layerIds.has(item.layerId)) {
      touched = true;
      item = { ...item, layerId: fallbackLayerId };
    }
    if (!item.id || seenElIds.has(item.id)) {
      touched = true;
      let id = `${item.id || 'el'}_${idx + 1}`;
      while (seenElIds.has(id)) id += '_1';
      item = { ...item, id };
    }
    seenElIds.add(item.id);
    return item;
  });

  if (nextDoc.sheets !== undefined || nextDoc.sheetIndex !== undefined || nextDoc.savedAt !== undefined) {
    const rest = { ...nextDoc, layers, elements };
    delete rest.sheets;
    delete rest.sheetIndex;
    delete rest.savedAt;
    return pruneObjects(rest);
  }
  return pruneObjects(touched ? { ...nextDoc, layers, elements } : nextDoc);
}

/**
 * The saved form of the whole job: the open sheet, carrying the others.
 *
 * Saving took only the live document, which is right when there is one sheet
 * and quietly destructive when there are four — and worse than destructive when
 * two of them are called the same thing, because then the second save
 * overwrites the first under one name and half the job is gone. See the
 * `sheets` field on EtchDocument for why the strip is stored this way round.
 */
export function jobDocument(state: {
  tabs: SheetTab[];
  activeTabId: string;
  document: EtchDocument;
}): EtchDocument {
  const doc = cloneDoc(state.document);
  const others = state.tabs.filter((t) => t.id !== state.activeTabId).map((t) => cloneDoc(t.document));
  if (others.length === 0) return doc;
  const at = state.tabs.findIndex((t) => t.id === state.activeTabId);
  return { ...doc, sheets: others, sheetIndex: Math.max(0, at) };
}

/**
 * Clones a document on its way into or out of *storage* — one that may be
 * carrying the rest of its job.
 *
 * `cloneDoc` runs `sanitizeDoc`, which strips `sheets` deliberately: the live
 * document must never carry the strip, or it would be saved with a copy of the
 * job inside every sheet of the job. A stored document is the other case
 * entirely, and cloning one with `cloneDoc` threw the job away without a word
 * — a four-sheet job pulled from the account on a machine that had never held
 * it locally came back as a single sheet, which reads as "loading it only
 * loads the first sheet".
 */
export function cloneSavedDoc(doc: EtchDocument): EtchDocument {
  // The save date is the stored copy's too, and goes back on for the same reason.
  const open = typeof doc.savedAt === 'number' ? { ...cloneDoc(doc), savedAt: doc.savedAt } : cloneDoc(doc);
  const sheets = doc.sheets?.map(cloneDoc);
  if (!sheets || sheets.length === 0) return open;
  return { ...open, sheets, sheetIndex: Math.min(Math.max(doc.sheetIndex ?? 0, 0), sheets.length) };
}

/**
 * The strip of sheets a saved document describes, in tab order.
 *
 * A document with no `sheets` is one sheet, which is what every document saved
 * before jobs existed — and every document exported by another tool — looks
 * like. That is the case that must keep behaving exactly as it did: it loads
 * into the sheet you are on and leaves the sheets beside it alone.
 */
export function jobSheets(saved: EtchDocument): EtchDocument[] {
  const others = saved.sheets ?? [];
  const open = cloneDoc(saved);
  if (others.length === 0) return [open];
  const at = Math.min(Math.max(saved.sheetIndex ?? 0, 0), others.length);
  return [...others.slice(0, at).map(cloneDoc), open, ...others.slice(at).map(cloneDoc)];
}

/**
 * Sends any ghosted anchor path that no text rides any more back to the layer
 * it came from.
 *
 * Attaching text to a path ghosts the anchor so it stops being cut; this is the
 * other half, and it has to run on every way the last text can leave — detaching
 * it, pointing it at a different path, and deleting the text outright. Miss one
 * and a shape the operator drew to be cut stays a guide forever, with nothing
 * left in the document saying where it belonged.
 */
function releaseUnusedAnchors(doc: EtchDocument): EtchDocument {
  const ghostLayerIds = new Set(
    doc.layers.filter((l) => l.operation === 'ghost').map((l) => l.id)
  );
  if (ghostLayerIds.size === 0) return doc;

  const stillRidden = new Set(
    doc.elements.filter((el) => el.type === 'text' && el.textPathId).map((el) => el.textPathId)
  );

  let touched = false;
  const elements = doc.elements.map((el) => {
    if (!el.ghostFromLayerId || !ghostLayerIds.has(el.layerId)) return el;
    if (stillRidden.has(el.id)) return el;
    // The layer it came from can have been deleted since. Leaving it ghosted is
    // the honest outcome — re-homing it to some arbitrary survivor would put
    // geometry back in the job that nobody asked to cut.
    if (!doc.layers.some((l) => l.id === el.ghostFromLayerId)) return el;
    touched = true;
    const restored = { ...el, layerId: el.ghostFromLayerId };
    delete restored.ghostFromLayerId;
    return restored;
  });

  return touched ? { ...doc, elements } : doc;
}

/**
 * One sheet of a job, parked.
 *
 * Etch edits a single document, and everything in this store — history,
 * selection, the active layer — is about that one. A layered picture is six
 * sheets, cut one after another from six documents that share a stock size, a
 * frame and a set of registration holes, and before this the only way to hold
 * them was six saved presets and a lot of switching.
 *
 * So the live document stays exactly where it was, at the top of the store, and
 * the *other* sheets wait here as whole snapshots. Switching parks what is live
 * and unpacks what was parked. Nothing else in the app had to learn about
 * sheets: every action still reads and writes `document`, and the undo stack is
 * per sheet because the whole stack travels with it.
 */
/** Where the document browser is looking. */
export type DocumentBrowserTab = 'recent' | 'mine' | 'templates' | 'generators';

export interface SheetTab {
  id: string;
  document: EtchDocument;
  history: EtchDocument[];
  historyIndex: number;
  selectedIds: string[];
  activeLayerId: string;
  activePreset: string;
}

interface EtchStore {
  document: EtchDocument;
  /**
   * Every sheet in the job, in tab order, including the one on screen.
   *
   * The active sheet's entry is a snapshot from the last switch and is stale
   * while it is open — the live fields above are the truth. Read the name of
   * the active sheet from `document.name`, not from here, or a rename does not
   * show until you leave the tab.
   */
  tabs: SheetTab[];
  activeTabId: string;
  /** Park the current sheet and open another. */
  switchTab: (id: string) => void;
  /**
   * A new blank sheet carrying this one's stock, material, machine and layers.
   *
   * Inherited rather than defaulted, because a second sheet of a layered piece
   * is cut from the same board with the same settings — and because every
   * shipped preset is 300x200, a fresh default would silently put sheet two on
   * different stock from sheet one.
   */
  newTab: () => string;
  /** A copy of a sheet, which is how sheet two of six gets its frame. */
  duplicateTab: (id?: string) => string;
  closeTab: (id: string) => void;
  renameTab: (id: string, name: string) => void;
  /**
   * How many MCP bridge commands are in flight right now.
   *
   * A count rather than a boolean because commands overlap: the hub can have
   * several in flight, and a boolean would be cleared by whichever finished
   * first while the others were still running. Mesh keeps the same counter for
   * the same reason.
   */
  mcpActiveCount: number;
  activeTool: ToolMode;
  activeLayerId: string;
  selectedIds: string[];
  history: EtchDocument[];
  historyIndex: number;
  zoom: number;
  pan: { x: number; y: number };
  cursor: { x: number; y: number };
  mandalaSettings: MandalaSettings;
  repeatSettings: RepeatSettings;
  /**
   * How wide the next eraser stroke is drawn, in mm.
   *
   * A tool setting rather than a document one: it is the size of the brush in
   * the operator's hand, and every stroke already carries the width it was
   * drawn at in its own `strokeWidth`, editable afterwards in the inspector.
   */
  eraserWidth: number;
  activePreset: string;
  isAiPanelOpen: boolean;
  isGCodeModalOpen: boolean;
  isMachineModalOpen: boolean;
  isClipArtModalOpen: boolean;
  isImageImportOpen: boolean;
  imageImportFile: File | null;
  isSettingsOpen: boolean;
  /**
   * Whether the properties inspector is showing as an overlay drawer.
   *
   * Only consulted below the `lg` breakpoint — on a desktop the inspector is a
   * permanent column and this is ignored, so nothing here can change the
   * desktop layout.
   */
  isPropertiesOpen: boolean;
  isDocsOpen: boolean;
  isToolConfigModalOpen: boolean;
  docsTab: DocsTabId;
  cncTools: ToolProfile[];
  /**
   * Set when the tool rack could not be written to storage.
   *
   * The rack is still live for this session — the store is what the exporter
   * and the sidebar read — but it will not survive a reload, and the operator
   * should know that before they set up a job around it.
   */
  cncToolsUnsaved: boolean;
  /**
   * Last bed heightmap probed over the job. CNC toolpaths are warped to follow
   * it, so it lives in the store rather than in the machine modal that measured
   * it — the G-code preview needs it too.
   */
  bedProbeGrid: BedProbeGrid | null;

  // Actions
  setDocument: (doc: EtchDocument) => void;
  /** Merges imported elements/layers into the live document as one undoable step, preserving `activePreset`. */
  appendImported: (payload: {
    elements: EtchElement[];
    layers?: EtchLayer[];
    stock?: Partial<Pick<EtchDocument, 'machine' | 'stockThickness' | 'material' | 'width' | 'height'>>;
    name?: string;
    selectAdded?: boolean;
  }) => void;
  incrementMcpActive: () => void;
  decrementMcpActive: () => void;
  resetMcpActive: () => void;
  setToolMode: (tool: ToolMode) => void;
  setActiveLayer: (layerId: string) => void;
  setSelectedIds: (ids: string[]) => void;
  setZoom: (zoom: number) => void;
  setPan: (pan: { x: number; y: number }) => void;
  setCursor: (cursor: { x: number; y: number }) => void;
  setGridSize: (mm: number) => void;
  setDocumentSize: (size: { width?: number; height?: number }) => void;
  setHatchDefaults: (v: { angle?: number; spacing?: number }) => void;
  toggleSnapToGrid: () => void;
  setDocumentName: (name: string) => void;
  setNotecard: (markdown: string) => void;
  setMandalaSettings: (settings: Partial<MandalaSettings>) => void;
  setRepeatSettings: (settings: Partial<RepeatSettings>) => void;
  setEraserWidth: (width: number) => void;
  /**
   * What the shape tool will draw next.
   *
   * Held here rather than being asked for after the fact: the tool draws one of
   * eleven shapes, and finding out which one by drawing it and looking is the
   * same mistake the eraser's target layer used to make. `innerRatio` is a
   * fraction of the radius rather than a length, because the size is not known
   * until the drag has happened.
   */
  shapeSettings: { kind: ShapeKind; pointsCount: number; innerRatio: number };
  setShapeSettings: (patch: Partial<{ kind: ShapeKind; pointsCount: number; innerRatio: number }>) => void;
  /**
   * What brush profile the pencil and bezier tools sweep along the next stroke.
   *
   * `'none'` leaves the stroke as a plain open hairline path; the others sweep
   * a closed variable-width outline whose spine stays editable in the Node Editor.
   */
  brushSettings: BrushSettings;
  setBrushSettings: (patch: Partial<BrushSettings>) => void;
  toggleAiPanel: () => void;
  toggleGCodeModal: () => void;
  toggleMachineModal: () => void;
  toggleClipArtModal: () => void;
  /** The material test grid generator — see `utils/testGrid.ts`. */
  isTestGridOpen: boolean;
  isRegistrationOpen: boolean;
  isPackOpen: boolean;
  /** The living hinge generator — see `utils/livingHinge.ts`. */
  isLivingHingeOpen: boolean;
  /** The perforation generator — see `utils/perforation.ts`. */
  isPerforationOpen: boolean;
  /** Which ornament's dialog is open, if any — see `utils/ornaments.ts`. */
  ornamentId: string | null;
  toggleTestGridModal: () => void;
  toggleRegistrationModal: () => void;
  togglePackModal: () => void;
  toggleLivingHingeModal: () => void;
  togglePerforationModal: () => void;
  openOrnament: (id: string) => void;
  closeOrnament: () => void;
  /** Adds a hinge's slits to the open document, as one undo step. */
  addLivingHinge: (plan: LivingHingePlan) => void;
  /** Adds a perforation field to the open document, as one undo step. */
  addPerforation: (plan: PerforationPlan) => void;
  /** Adds an ornament to the open document, as one undo step. */
  addOrnament: (plan: OrnamentPlan) => void;
  openImageImport: (file?: File) => void;
  closeImageImport: () => void;
  toggleSettings: () => void;
  setPropertiesOpen: (open: boolean) => void;
  toggleToolConfigModal: () => void;
  openToolConfigModal: () => void;
  closeToolConfigModal: () => void;
  /** An edit to this machine's rack. Documents carrying an edited tool follow it. */
  /**
   * `rackEntries` are the shared-rack entries the profiles were made from, when
   * the edit was made on the rack itself (the tool library dialog): what a
   * profile cannot say — that a tool is a drill, an RPM set in Volt — is kept
   * from them rather than from the rack as it stood before the edit.
   */
  setCncTools: (tools: ToolProfile[], rackEntries?: RackTool[]) => void;
  resetCncTools: () => void;
  /**
   * A rack arriving from the account. Replaces what this browser lists, but is
   * not an edit: a document's tools are what it was planned with, and stay.
   */
  adoptCncTools: (tools: ToolProfile[]) => void;
  openDocs: (tab?: DocsTabId) => void;
  closeDocs: () => void;
  setDocsTab: (tab: DocsTabId) => void;
  setBedProbeGrid: (grid: BedProbeGrid | null) => void;
  setMachineTarget: (machine: 'laser' | 'cnc') => void;
  setMaterial: (material: MaterialId) => void;
  /**
   * The laser on the bench.
   *
   * Deliberately not part of the document: it describes the shop, not the
   * drawing, and a file opened by someone with a different machine must derive
   * *their* speeds rather than inherit these. It lives here rather than in
   * component state only so the status bar and the layer inspector cannot
   * disagree about what is firing.
   */
  laserSource: LaserSource;
  setLaserSource: (id: string) => void;
  setStockThickness: (mm: number, transient?: boolean) => void;
  setThickTabs: (on: boolean) => void;
  setShallowEtch: (on: boolean) => void;
  setDocumentOrigin: (origin: EtchDocument['origin']) => void;

  // Save / Load / Save As / Delete (localStorage user presets)
  userPresetNames: string[];
  /** Saves every sheet of the job under one name. Returns null, or the error. */
  saveUserPresetByName: (name: string) => string | null;
  /** Opens a saved document — or, if it holds a strip of sheets, the whole job. */
  openJob: (saved: EtchDocument, presetId?: string) => void;
  deleteUserPreset: (name: string) => void;
  /** Renames a saved document, keeping its save date. Returns null, or the error. */
  renameUserPreset: (from: string, to: string) => string | null;
  /** Saves a copy of a saved document under a free name. Returns the new name, or the error. */
  duplicateUserPreset: (name: string) => { name: string } | { error: string };
  /** The document browser (Ctrl+O), and the tab it is on; null while closed. */
  documentBrowser: DocumentBrowserTab | null;
  openDocumentBrowser: (tab?: DocumentBrowserTab) => void;
  closeDocumentBrowser: () => void;
  /** Takes presets from the signed-in account, in place of any held under those names. */
  mergeCloudPresets: (incoming: Record<string, EtchDocument>, canReplaceOpenJob?: boolean) => number;

  /** Text outline vectorization (so text can actually be machined). */
  vectorizeText: (ids?: string[]) => Promise<{ done: number; failed: string[] }>;
  textVectorizeError: string | null;
  isVectorizing: boolean;

  // Element Manipulation
  clipboard: EtchElement[] | null;
  copySelected: () => void;
  pasteClipboard: () => void;
  addElement: (el: EtchElement) => void;
  updateElement: (id: string, updates: Partial<EtchElement>, transient?: boolean) => void;
  updateElements: (patches: Array<{ id: string; updates: Partial<EtchElement> }>, transient?: boolean) => void;
  commitHistory: () => void;
  deleteElements: (ids: string[]) => void;
  duplicateSelected: () => void;
  /**
   * Puts the selection in a new object. Fewer than two elements is not a group
   * and does nothing — the button says so rather than making an object of one.
   */
  groupSelected: () => void;
  /** Dissolves an object. Its elements stay exactly where they are. */
  ungroupSelected: (objectId: string) => void;
  renameObject: (objectId: string, name: string) => void;
  setObjectVisible: (objectId: string, visible: boolean) => void;
  /** Selects everything in an object, which is what clicking its row does. */
  selectObject: (objectId: string) => void;
  centerSelected: (axis: 'horizontal' | 'vertical') => void;
  /**
   * Union / subtract / intersect / exclude the selection into one path.
   * The first-selected element is the key object; see `booleanOps.ts`.
   */
  combineSelected: (op: BooleanOp) => void;
  /**
   * Cut away everything inside the first-selected shape that the others do not
   * cover, keeping every piece of paper attached. See `papercut.ts`.
   */
  papercutSelected: () => void;
  /**
   * Fill the first-selected shape with grown lace, round any others as
   * motifs, and cut it. See `laceCut.ts`.
   */
  laceSelected: () => void;
  /**
   * Fill the first-selected shape with the Fill section's texture, cut out of
   * it or engraved on it, round any other selected shapes. Lace goes to
   * `laceSelected`; the tilings to `textureFill.ts`.
   */
  fillSelected: (override?: Partial<FillSettings>) => void;
  /**
   * Takes a fill off again, as an edit rather than an undo: a cut-out fill
   * (or fretwork, or lace) is replaced by the shapes it was made from, and a
   * texture laid on a shape is deleted. Works on the cut, the texture, or the
   * shape the texture is on.
   */
  removeFillSelected: () => void;
  fillSettings: FillSettings;
  setFillSettings: (settings: Partial<FillSettings>) => void;
  /**
   * Why the last combine did nothing. Cleared by the next selection change, so
   * it cannot outlive the shapes it is talking about.
   */
  combineNotice: string | null;
  /**
   * Regularise the selected shapes: recognise the primitives they were trying
   * to be, smooth the rest, and snap repeated shapes onto the sizes, angles and
   * arrangement they were reaching for. See `beautify.ts`.
   */
  /**
   * Grows or shrinks the selected shapes by a distance, as a new shape.
   *
   * Not scaling: every edge moves by the same millimetres, so a frame keeps its
   * wall thickness and a slot keeps its length. See `offsetShape.ts`. Positive
   * grows, negative shrinks. The originals are kept — an offset is nearly
   * always wanted *alongside* what it came from (a cut line round a logo, a
   * pocket 0.2 mm bigger than the part going into it).
   */
  offsetSelected: (deltaMm: number) => void;
  /** Why the last offset did nothing, or what it had to do. Cleared with the
   *  selection, like the two notices above. */
  offsetNotice: string | null;
  /**
   * Bridges the separate pieces of the selection into one part — letters of a
   * word that do not touch, so the word can be cut out and hung as a pendant.
   * The inputs are consumed, like a union. See `joinPieces.ts`.
   */
  joinSelected: () => void;
  /**
   * Undoes a join as an edit, not as an undo: a joined text loses its bridges
   * and stays where it is, and a joined path is replaced by what it was made
   * from — moved by however far the path has been moved since.
   */
  unjoinSelected: () => void;
  /** What the last join did, or why it did nothing. Cleared with the selection. */
  joinNotice: string | null;
  /**
   * Sweeps a constant or variable width profile along the selected curve(s),
   * turning an open spine into a closed outline while keeping the spine in
   * `el.sweep` so the node editor and width controls can still bend or re-taper
   * it live. See `sweepPath.ts`.
   */
  sweepSelected: (widths: number[] | number | string, cap?: SweepCap, smoothingMm?: number) => void;
  /**
   * Restores a swept shape back to its open spine curve — either the original
   * element it grew from, or the edited spine if its nodes were moved since.
   */
  unsweepSelected: () => void;
  /** What the last sweep did, or why it did nothing. Cleared with the selection. */
  sweepNotice: string | null;
  beautifySelected: () => void;
  /**
   * Rearranges the parts on this sheet so they fit in as little of the material
   * as possible, optionally pulling the parts off the other sheets in as well.
   *
   * The unit is the part — an outline with its holes and its engraving — not
   * the element; see `packParts.ts`. Nothing is resized and nothing is deleted:
   * a part that will not fit is left exactly where it was, on whichever sheet
   * it was on, and said so in the report.
   */
  packOntoStock: (opts?: { includeOtherSheets?: boolean }) => PackReport;
  /** What the last Make Pretty did, or why it did nothing. Cleared with the
   *  selection, so it cannot outlive the shapes it is talking about. */
  beautifyNotice: string | null;
  nudgeSelected: (dx: number, dy: number) => void;
  clearCanvas: () => void;

  /**
   * Symmetry & Repeat: adds copies of the selection placed by the panel's
   * settings — see `utils/repeatPattern.ts`. The originals stay; the selection
   * becomes originals and copies together. One undo.
   */
  applyRepeatToSelected: (spec?: RepeatRequest) => void;
  /** What the last repeat did, or why it did nothing. Cleared with the selection. */
  repeatNotice: string | null;

  // Layer Operations
  /**
   * Appends a layer, minting an id when the caller has not got one.
   *
   * The id is made here rather than at the call site because a call site is
   * usually a render — an `onClick` built while the component renders — and a
   * clock read there is exactly what React's purity rule objects to. It also
   * takes the collision-resistant form the element ids use, instead of a bare
   * millisecond that two layers added in the same tick would share.
   */
  addLayer: (layer: Omit<EtchLayer, 'id'> & { id?: string }) => void;
  /**
   * Drops registration holes on the stock, on their own layer.
   *
   * One history entry for the layer and every hole together: they are one act,
   * and an undo that took the holes out but left an empty layer behind would be
   * a mess the operator has to tidy. See `utils/registration.ts`.
   */
  addRegistrationHoles: (plan: RegistrationPlan) => void;
  /**
   * The same holes on every sheet of the job, planned per sheet.
   *
   * Per sheet rather than once, because each document decides its own positions
   * from its own stock — which is the property that makes the holes line up,
   * and the one that would be quietly broken by copying one sheet's circles
   * onto a sheet of a different size. The caller hands in the rule; each sheet
   * runs it on itself.
   */
  addRegistrationToAll: (plan: (doc: EtchDocument) => RegistrationPlan) => number;
  updateLayer: (layerId: string, updates: Partial<EtchLayer>, transient?: boolean) => void;
  deleteLayer: (layerId: string) => void;

  // Presets & History
  loadPreset: (presetId: string) => void;
  undo: () => void;
  redo: () => void;
}

/**
 * A repeat asked for directly — by MCP — rather than through the panel. Any
 * field left out is the panel's; `centre` may also be a point.
 */
export type RepeatRequest = Partial<Omit<RepeatSettings, 'centre'>> & {
  centre?: RepeatSettings['centre'] | { x: number; y: number };
  mirror?: boolean;
};

const initialDeepLinkPreset = (() => {
  if (typeof window === 'undefined') return null;
  const p = parseEtchDeepLink(window.location.search)?.preset;
  return p ? PRESET_ETCHINGS.find((entry) => entry.id === p) ?? null : null;
})();
const initialPresetId = initialDeepLinkPreset?.id ?? DEFAULT_PRESET_ID;
const defaultDoc: EtchDocument = cloneDoc((initialDeepLinkPreset ?? DEFAULT_PRESET).doc);

/**
 * What to tell the operator after a combine, or nothing.
 *
 * The fragment count is the one worth the words. A subtract between two shapes
 * that were meant to line up and are a hundredth of a millimetre apart leaves a
 * hairline or a speck of the original standing, and at any workable zoom it
 * looks like the tool malfunctioned. Naming it turns a mystery into a
 * measurement.
 */
/*
 * Where a papercut goes: the window's place in document order, its layer and
 * its look, as for the booleans — the cut is a reworking of the window, and it
 * is the window that says which layer cuts it. The paper is consumed: it is
 * now the card the cut leaves standing, and left in the document it would be
 * cut a second time along its own outline. Undo gives it back.
 */
function placeCut(
  state: Pick<EtchStore, 'document' | 'history' | 'historyIndex'>,
  frame: EtchElement,
  paper: EtchElement[],
  result: PapercutOutcome,
  name: string,
  lead: string[]
): Partial<EtchStore> {
  const { document, history, historyIndex } = state;
  const skippedIds = new Set(result.skipped.map((s) => s.id));
  const consumed = new Set([frame.id, ...paper.filter((e) => !skippedIds.has(e.id)).map((e) => e.id)]);
  const cut: EtchElement = {
    id: `papercut_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    name,
    type: 'path',
    layerId: frame.layerId,
    objectId: frame.objectId,
    x: result.x,
    y: result.y,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    opacity: frame.opacity,
    strokeWidth: frame.strokeWidth,
    strokeColor: frame.strokeColor,
    fillColor: 'none',
    visible: true,
    locked: false,
    d: result.d,
    madeFrom: {
      label: name.split(' ')[0],
      elements: document.elements.filter((el) => consumed.has(el.id)),
      origin: { x: result.x, y: result.y },
    },
  };

  const baseIndex = document.elements.findIndex((el) => el.id === frame.id);
  const kept = document.elements.filter((el) => !consumed.has(el.id));
  const insertAt = document.elements.slice(0, baseIndex).filter((el) => !consumed.has(el.id)).length;
  const newDoc = pruneObjects(
    releaseUnusedAnchors({ ...document, elements: [...kept.slice(0, insertAt), cut, ...kept.slice(insertAt)] })
  );
  const newHistory = history.slice(0, historyIndex + 1);
  newHistory.push(newDoc);

  const notes = [...lead, `Cut ${result.holes} hole${result.holes === 1 ? '' : 's'}.`];
  if (result.bridges) {
    notes.push(
      `${result.bridges} piece${result.bridges === 1 ? ' was' : 's were'} not attached to anything and would have fallen out — ` +
        `bridged on, the longest bridge ${result.longestBridgeMm.toFixed(1)} mm.`
    );
  }
  if (result.closedSlits) {
    notes.push(`${result.closedSlits} gap${result.closedSlits === 1 ? ' was' : 's were'} too narrow to cut cleanly and left standing.`);
  }
  if (result.skipped.length) notes.push(`Left out ${result.skipped.map((s) => s.name).join(', ')} — nothing to read.`);

  return {
    document: newDoc,
    history: newHistory,
    historyIndex: newHistory.length - 1,
    selectedIds: [cut.id],
    combineNotice: notes.join(' '),
  };
}

function combineNoticeFor(result: {
  skipped: Array<{ name: string }>;
  slivers: number;
  fragments: number;
}): string | null {
  const parts: string[] = [];
  if (result.skipped.length) {
    parts.push(`Left out ${result.skipped.map((s) => s.name).join(', ')} — no closed outline.`);
  }
  if (result.fragments > 0) {
    parts.push(
      `${result.fragments} leftover piece${result.fragments === 1 ? ' is' : 's are'} under 1 mm ` +
        `across — the shapes almost, but not quite, lined up. Nudge them together and combine again ` +
        `if that was not intended.`
    );
  }
  if (result.slivers > 0) {
    parts.push(
      `${result.slivers} hairline thinner than ${MIN_FEATURE_MM} mm removed — nothing can cut it.`
    );
  }
  return parts.length ? parts.join(' ') : null;
}

/** What a pack did, for the panel that reports it. */
export interface PackReport {
  /** Parts moved into place on this sheet. */
  packed: number;
  /** How many of those were turned a quarter turn to fit. */
  rotated: number;
  /** Parts brought in from other sheets. */
  pulled: number;
  /** How many other sheets gave something up. */
  fromSheets: number;
  /** Parts there was no room for, left exactly where they were. */
  leftovers: number;
  /** Parts held in place because something in them is locked. */
  fixed: number;
  /** The gap left between parts, and where it came from. */
  gapMm: number;
}

const FIRST_TAB_ID = 'sheet_1';

/**
 * A sheet id, collision-resistant.
 *
 * A bare millisecond is not: "duplicate this sheet four times" is four calls in
 * one tick, and two sheets sharing an id means switching to one opens the
 * other and closing one closes both. The layer ids learned this separately.
 */
function sheetId(): string {
  return `sheet_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
}

/** The live state of the open sheet, as a parked entry. */
function park(state: {
  activeTabId: string;
  document: EtchDocument;
  history: EtchDocument[];
  historyIndex: number;
  selectedIds: string[];
  activeLayerId: string;
  activePreset: string;
}): SheetTab {
  return {
    id: state.activeTabId,
    document: state.document,
    history: state.history,
    historyIndex: state.historyIndex,
    selectedIds: state.selectedIds,
    activeLayerId: state.activeLayerId,
    activePreset: state.activePreset,
  };
}

/**
 * A name for a new sheet, following the one it came from.
 *
 * "Sheet 3" becomes "Sheet 4" — a layered picture is numbered, and numbering it
 * by hand six times is exactly the sort of chore this feature exists to remove.
 * Anything else gets "<name> 2", then 3, skipping names already in the job.
 */
function nextSheetName(
  tabs: SheetTab[],
  from: EtchDocument,
  activeId: string,
  activeName: string = from.name
): string {
  const taken = new Set(tabs.map((t) => (t.id === activeId ? activeName : t.document.name)));
  const match = /^(.*?)(\d+)\s*$/.exec(from.name.trim());
  const stem = match ? match[1] : `${from.name.trim() || 'Sheet'} `;
  let n = match ? Number(match[2]) + 1 : 2;
  while (taken.has(`${stem}${n}`)) n++;
  return `${stem}${n}`;
}

/** The parked form of a sheet that has never been left. */
function parkedTab(id: string, doc: EtchDocument, activePreset: string): SheetTab {
  return {
    id,
    document: doc,
    history: [doc],
    historyIndex: 0,
    selectedIds: [],
    activeLayerId: doc.layers[0]?.id || 'cut',
    activePreset,
  };
}

/**
 * What every generator that ADDS to the document does with its plan.
 *
 * One `set` and one `commitHistory`, which is what makes a four-hundred-slit
 * hinge a single undo rather than four hundred of them. Shared because the
 * third copy of `addRegistrationHoles` would have been the one that drifted.
 */
interface GeneratedPlan {
  elements: EtchElement[];
  layer: EtchLayer;
  layerNeeded: boolean;
}

function addGenerated(
  get: () => EtchStore,
  set: (partial: Partial<EtchStore>) => void,
  plan: GeneratedPlan
): void {
  const { document } = get();
  if (plan.elements.length === 0) return;
  set({
    document: {
      ...document,
      layers: plan.layerNeeded ? [...document.layers, plan.layer] : document.layers,
      elements: [...document.elements, ...plan.elements],
    },
    // Selected, because the first thing anyone does with a generated field in
    // the wrong place is move it.
    selectedIds: plan.elements.map((el) => el.id),
  });
  get().commitHistory();
}

/**
 * A second circle is "Circle 2", not another "Circle": with two of them in the
 * Objects panel there was no telling which row was which. The first keeps the
 * bare name, and the number goes one past the highest already used, so
 * deleting "Circle 2" out of three does not hand its name to the next one.
 */
export function numberedName(name: string, elements: readonly { name: string }[]): string {
  if (!name) return name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}(?: (\\d+))?$`);
  let highest = 0;
  for (const other of elements) {
    const m = pattern.exec(other.name);
    if (m) highest = Math.max(highest, m[1] ? Number(m[1]) : 1);
  }
  return highest === 0 ? name : `${name} ${highest + 1}`;
}

function isElementLocked(el: EtchElement, layerById: Map<string, EtchLayer>): boolean {
  return !!el.locked || !!layerById.get(el.layerId)?.locked;
}

function isElementVisible(el: EtchElement, layerById: Map<string, EtchLayer>): boolean {
  if (el.visible === false) return false;
  const layer = layerById.get(el.layerId);
  return layer ? layer.visible !== false : true;
}

export const useStore = create<EtchStore>((set, get) => ({
  document: defaultDoc,
  tabs: [parkedTab(FIRST_TAB_ID, defaultDoc, initialPresetId)],
  activeTabId: FIRST_TAB_ID,
  mcpActiveCount: 0,
  activeTool: 'select',
  activeLayerId: 'cut',
  selectedIds: [],
  clipboard: null,
  combineNotice: null,
  repeatNotice: null,
  beautifyNotice: null,
  offsetNotice: null,
  joinNotice: null,
  sweepNotice: null,
  history: [defaultDoc],
  historyIndex: 0,
  zoom: 1.0,
  pan: { x: 0, y: 0 },
  cursor: { x: 0, y: 0 },
  activePreset: initialPresetId,
  userPresetNames: Object.keys(readUserPresets()).sort(),
  documentBrowser: null,
  shapeSettings: { kind: 'star' as ShapeKind, pointsCount: 5, innerRatio: 0.4 },
  brushSettings: {
    profile: 'none',
    widthMm: 6,
    customWidths: '6, 12, 5, 9, 0',
    cap: 'round',
    smoothingMm: 1.5,
  },
  mandalaSettings: {
    sectorCount: 8,
    mirror: false,
    centerX: 150,
    centerY: 100,
    liveMode: false,
  },
  fillSettings: { texture: 'lace', mode: 'cut', sizeMm: null },
  repeatSettings: {
    kind: 'radial',
    centre: 'stock',
    axis: 'vertical',
    copies: 4,
    cols: 3,
    rows: 2,
    dx: 20,
    dy: 20,
  },
  eraserWidth: DEFAULT_ERASER_WIDTH_MM,
  isAiPanelOpen: false,
  isGCodeModalOpen: false,
  isMachineModalOpen: false,
  isClipArtModalOpen: false,
  isTestGridOpen: false,
  isRegistrationOpen: false,
  isPackOpen: false,
  isLivingHingeOpen: false,
  isPerforationOpen: false,
  ornamentId: null,
  isImageImportOpen: false,
  imageImportFile: null,
  isSettingsOpen: false,
  isPropertiesOpen: false,
  isDocsOpen: false,
  isToolConfigModalOpen: false,
  docsTab: 'toolpaths',
  cncTools: readCncTools(),
  cncToolsUnsaved: false,
  bedProbeGrid: null,

  toggleToolConfigModal: () => set((state) => ({ isToolConfigModalOpen: !state.isToolConfigModalOpen })),
  openToolConfigModal: () => set({ isToolConfigModalOpen: true }),
  closeToolConfigModal: () => set({ isToolConfigModalOpen: false }),

  setCncTools: (tools, rackEntries) => {
    const { cncTools: before, document, history, historyIndex } = get();
    const docTools = snapshotDocumentTools(document, tools, editedToolIds(before, tools));
    const nextDoc = docTools !== document.tools ? { ...document, tools: docTools } : document;
    const nextHistory =
      nextDoc !== document && history[historyIndex] === document
        ? history.map((h, i) => (i === historyIndex ? nextDoc : h))
        : history;
    set({
      cncTools: tools,
      cncToolsUnsaved: !writeCncTools(tools, rackEntries),
      ...(nextDoc !== document ? { document: nextDoc, history: nextHistory } : {}),
    });
  },

  resetCncTools: () => {
    const { cncTools: before, document, history, historyIndex } = get();
    const defaults = resetCncToolsUtil();
    const docTools = snapshotDocumentTools(document, defaults, editedToolIds(before, defaults));
    const nextDoc = docTools !== document.tools ? { ...document, tools: docTools } : document;
    const nextHistory =
      nextDoc !== document && history[historyIndex] === document
        ? history.map((h, i) => (i === historyIndex ? nextDoc : h))
        : history;
    set({
      cncTools: defaults,
      cncToolsUnsaved: false,
      ...(nextDoc !== document ? { document: nextDoc, history: nextHistory } : {}),
    });
  },

  adoptCncTools: (tools) => set({ cncTools: tools }),

  setDocument: (doc) => {
    // Imported JSON and MCP-supplied documents come through here too, so the
    // repair runs on every entry point rather than only on preset loads.
    doc = sanitizeDoc(doc);
    set((state) => ({
      document: doc,
      history: [doc],
      historyIndex: 0,
      selectedIds: [],
      activeLayerId: doc.layers[0]?.id || 'cut',
      // A new document is a new piece of stock, so the symmetry pivot re-centres
      // on it rather than staying at the last one's middle.
      mandalaSettings: {
        ...state.mandalaSettings,
        centerX: doc.width / 2,
        centerY: doc.height / 2,
      },
      // Callers that are loading a named preset re-set this straight after.
      activePreset: '',
    }));
  },

  appendImported: ({ elements, layers, stock, name, selectAdded = true }) => {
    const { document } = get();
    const nextDoc = sanitizeDoc({
      ...document,
      ...(stock ?? {}),
      ...(name ? { name } : {}),
      layers: layers?.length ? [...document.layers, ...layers] : document.layers,
      elements: [...document.elements, ...elements],
    });
    set({
      document: nextDoc,
      ...(selectAdded ? { selectedIds: elements.map((e) => e.id) } : {}),
    });
    get().commitHistory();
  },

  incrementMcpActive: () => set((state) => ({ mcpActiveCount: state.mcpActiveCount + 1 })),
  // Floored at zero: an ERROR reply and the finally-block must not be able to
  // drive the count negative and leave the pill stuck off.
  decrementMcpActive: () => set((state) => ({ mcpActiveCount: Math.max(0, state.mcpActiveCount - 1) })),
  resetMcpActive: () => set({ mcpActiveCount: 0 }),
  /*
   * Sheets.
   *
   * Park, then unpack. Everything about the open sheet lives in the top-level
   * fields; a switch copies them into that sheet's entry and copies the target's
   * entry back out. The view — zoom, pan, the tool in hand — is deliberately not
   * parked: the sheets of one job are the same size and the useful thing when
   * flicking between them is that they land in exactly the same place on screen,
   * which is how you see that sheet four's opening is inside sheet three's.
   */
  switchTab: (id) => {
    const state = get();
    if (id === state.activeTabId) return;
    const target = state.tabs.find((t) => t.id === id);
    if (!target) return;
    set({
      tabs: state.tabs.map((t) => (t.id === state.activeTabId ? park(state) : t)),
      activeTabId: id,
      document: target.document,
      history: target.history,
      historyIndex: target.historyIndex,
      selectedIds: target.selectedIds,
      activeLayerId: target.activeLayerId,
      activePreset: target.activePreset,
      // A half-drawn bezier or a marquee belongs to the sheet it was started
      // on, and the canvas has no way to resume one on a different drawing.
      activeTool: 'select',
    });
  },

  newTab: () => {
    const state = get();
    const from = state.document;
    const id = sheetId();
    // Emptied before the copy, not after: stringifying the elements only to
    // throw them away serialised every traced image on the sheet for nothing.
    const doc: EtchDocument = {
      ...JSON.parse(JSON.stringify({ ...from, elements: [], objects: undefined, notecard: undefined })),
      id,
      name: nextSheetName(state.tabs, state.document, state.activeTabId, state.document.name),
      elements: [],
      objects: undefined,
      selectedIds: [],
      notecard: undefined,
    };
    const inheritedPreset = state.activePreset.startsWith('user:') ? state.activePreset : '';
    set({
      tabs: [...state.tabs.map((t) => (t.id === state.activeTabId ? park(state) : t)), parkedTab(id, doc, inheritedPreset)],
    });
    get().switchTab(id);
    return id;
  },

  duplicateTab: (id) => {
    const state = get();
    const sourceId = id ?? state.activeTabId;
    const source = sourceId === state.activeTabId ? park(state) : state.tabs.find((t) => t.id === sourceId);
    if (!source) return state.activeTabId;
    const newId = sheetId();
    const doc: EtchDocument = {
      ...JSON.parse(JSON.stringify(source.document)),
      id: newId,
      name: nextSheetName(state.tabs, source.document, state.activeTabId, state.document.name),
      selectedIds: [],
    };
    const at = state.tabs.findIndex((t) => t.id === sourceId);
    const tabs = state.tabs.map((t) => (t.id === state.activeTabId ? park(state) : t));
    // Next to the sheet it came from, not at the end: a copy made to become
    // sheet four belongs after sheet three.
    tabs.splice(at + 1, 0, parkedTab(newId, doc, source.activePreset));
    set({ tabs });
    get().switchTab(newId);
    return newId;
  },

  closeTab: (id) => {
    const state = get();
    if (state.tabs.length <= 1) return;
    const index = state.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    const remaining = state.tabs.filter((t) => t.id !== id);
    if (id !== state.activeTabId) {
      set({ tabs: remaining.map((t) => (t.id === state.activeTabId ? park(state) : t)) });
      return;
    }
    const next = remaining[Math.min(index, remaining.length - 1)];
    // Single atomic update so subscribers never see an `activeTabId` missing from `tabs`.
    set({
      tabs: remaining,
      activeTabId: next.id,
      document: next.document,
      history: next.history,
      historyIndex: next.historyIndex,
      selectedIds: next.selectedIds,
      activeLayerId: next.activeLayerId,
      activePreset: next.activePreset,
      activeTool: 'select',
    });
  },

  renameTab: (id, name) => {
    const state = get();
    const clean = name.trim() || 'Sheet';
    if (id === state.activeTabId) {
      // Through the document, so it is one undoable edit and the name that
      // reaches a saved preset or a G-code header is the one on the tab.
      set({ document: { ...state.document, name: clean } });
      get().commitHistory();
      return;
    }
    set({
      tabs: state.tabs.map((t) => {
        if (t.id !== id) return t;
        const renamedDoc = { ...t.document, name: clean };
        const nextHistory = [...t.history.slice(0, t.historyIndex + 1), renamedDoc];
        return { ...t, document: renamedDoc, history: nextHistory, historyIndex: nextHistory.length - 1 };
      }),
    });
  },

  setToolMode: (tool) => set({ activeTool: tool }),
  setActiveLayer: (layerId) => set({ activeLayerId: layerId }),
  // Clearing the combine notice here rather than on a timer: it explains why
  // *these* shapes would not combine, and once the selection moves on it is
  // talking about something that is no longer on screen.
  setSelectedIds: (ids) =>
    set({
      selectedIds: ids,
      combineNotice: null,
      beautifyNotice: null,
      offsetNotice: null,
      joinNotice: null,
      sweepNotice: null,
      repeatNotice: null,
    }),
  setZoom: (zoom) => set({ zoom: Math.max(0.2, Math.min(zoom, 5.0)) }),
  setPan: (pan) => set({ pan }),
  // Fires on every pointer move. A snapped cursor sits on the same grid point for
  // many events, and a fresh object each time would wake every subscriber anyway.
  setCursor: (cursor) =>
    set((s) => (s.cursor.x === cursor.x && s.cursor.y === cursor.y ? s : { cursor })),

  // Grid changes are view settings, not undoable document edits, so they write
  // straight to the document without pushing a history entry — and keep
  // `history[historyIndex]` in sync so the first Ctrl+Z is never a no-op.
  setGridSize: (mm) =>
    set((state) => {
      const nextDoc = { ...state.document, gridSize: Math.max(0.1, Math.min(mm, 100)) };
      const nextHistory =
        state.history[state.historyIndex] === state.document
          ? state.history.map((h, i) => (i === state.historyIndex ? nextDoc : h))
          : state.history;
      return { document: nextDoc, history: nextHistory };
    }),

  /**
   * Resizes the stock. Geometry is left where it is rather than rescaled with
   * it: the drawing is in millimetres against the material, and silently
   * scaling a 40 mm hole because the board got wider would be wrong on a
   * machine. Anything now outside the area still shows on the canvas, which is
   * how you see that it no longer fits.
   *
   * Committed straight to the document like the grid pitch, without a history
   * entry, so dragging the number does not bury the undo stack.
   */
  setDocumentSize: ({ width, height }) =>
    set((state) => {
      // 3000, because a standard ply sheet is 2440 x 1220 and 2000 silently
      // shrank it — every part against the far edge then reading as off-stock
      // for a reason nobody was shown. The floor stays: a stock smaller than a
      // centimetre is a degenerate document, not a small job.
      const clamp = (v: number) => Math.max(10, Math.min(3000, v));
      const document = {
        ...state.document,
        ...(width !== undefined && Number.isFinite(width) ? { width: clamp(width) } : {}),
        ...(height !== undefined && Number.isFinite(height) ? { height: clamp(height) } : {}),
      };
      const nextHistory =
        state.history[state.historyIndex] === state.document
          ? state.history.map((h, i) => (i === state.historyIndex ? document : h))
          : state.history;
      // The symmetry pivot is a position on the stock, so it follows the stock.
      // Left where it was, shrinking the bed put the mandala centre off the
      // material and every array built from it with it.
      return {
        document,
        history: nextHistory,
        mandalaSettings: {
          ...state.mandalaSettings,
          centerX: document.width / 2,
          centerY: document.height / 2,
        },
      };
    }),

  setHatchDefaults: ({ angle, spacing }) =>
    set((state) =>
      syncCurrentHistory(state, {
        ...state.document,
        ...(angle !== undefined ? { defaultHatchAngle: angle } : {}),
        ...(spacing !== undefined ? { defaultHatchSpacing: Math.max(0.02, spacing) } : {}),
      })
    ),

  toggleSnapToGrid: () =>
    set((state) => syncCurrentHistory(state, { ...state.document, snapToGrid: !state.document.snapToGrid })),

  setDocumentName: (name) =>
    set((state) => syncCurrentHistory(state, { ...state.document, name })),

  /**
   * The document's note card — what the piece is, its size, the stock, what each
   * layer does. Every preset has carried one since the app shipped, but nothing
   * displayed it and nothing but a preset could set one; DocumentNoteCard now
   * renders it and the MCP bridge writes it. Not pushed onto history: editing a
   * caption is not a drawing operation, and an undo aimed at a cut should not
   * take the label back with it.
   */
  setNotecard: (markdown) =>
    set((state) => syncCurrentHistory(state, { ...state.document, notecard: markdown })),

  /**
   * Saves the job — every sheet of it — under one name.
   *
   * It used to save the live document alone, so a four-sheet job needed four
   * saves under four names, and two sheets that shared a name saved over each
   * other. One name, one job, and loading it brings the whole strip back.
   *
   * Returns null on success, or what went wrong. It used to swallow the error:
   * localStorage has a few megabytes and a shaded photograph is most of one, so
   * the way this fails in real use is a quota the browser refuses silently, and
   * the operator carries on believing the job is saved.
   */
  saveUserPresetByName: (name) => {
    const trimmed = name.trim();
    if (!trimmed) return 'Give the job a name first.';
    try {
      const state = get();
      const { document } = state;
      const presets = readUserPresets();
      const job = jobDocument(state);
      // Only a one-sheet job takes the saved name as its own. The name of a
      // sheet is what the tab reads, and renaming sheet three of four to
      // "finalselfie" because that is what the job is called helps nobody.
      const single = state.tabs.length <= 1;
      const newDoc = { ...(single ? { ...job, name: trimmed } : job), savedAt: Date.now() };
      presets[trimmed] = newDoc;
      const accountAlone = writeOrLeaveWithAccount(presets, trimmed);
      const uploaded = saveCloudPreset(trimmed, newDoc);
      // A deliberate save is also a revision worth keeping by name, so it survives
      // the pruning that automatic checkpoints are subject to.
      void cloudAutosave.saveExplicit(trimmed, newDoc, `Saved as “${trimmed}”`);
      recordRecent(`user:${trimmed}`);
      const nextLiveDoc = single ? { ...document, name: trimmed } : document;
      const nextHistory =
        nextLiveDoc !== document && state.history[state.historyIndex] === document
          ? state.history.map((h, i) => (i === state.historyIndex ? nextLiveDoc : h))
          : state.history;
      set({
        activePreset: `user:${trimmed}`,
        userPresetNames: Object.keys(presets).sort(),
        document: nextLiveDoc,
        history: nextHistory,
        // Every sheet of the job now belongs to that saved job, so Ctrl+S from
        // any of them saves the job rather than asking for a name again.
        tabs: state.tabs.map((t) => ({ ...t, activePreset: `user:${trimmed}` })),
      });
      // Capture the saved state now so edits made while cloud upload is in
      // flight are not falsely marked clean when the upload finishes.
      const savedSnapshot = get();
      if (accountAlone) void uploaded.then((inAccount) => inAccount && markJobClean(savedSnapshot));
      else markJobClean(savedSnapshot);
      return null;
    } catch (e) {
      console.error('Failed to save user preset', e);
      const quota = e instanceof DOMException && (e.name === 'QuotaExceededError' || e.code === 22);
      return quota
        ? `There is no room left in this browser to save “${trimmed}”. A shaded photograph is ` +
            `megabytes of pixels and the browser allows a few in total — delete a saved design ` +
            `you no longer need, or export this job to a file instead.`
        : `Could not save “${trimmed}”: ${e instanceof Error ? e.message : String(e)}`;
    }
  },

  /**
   * Opens a saved document, and a saved job as the whole strip of sheets.
   *
   * A document with no sheets in it behaves exactly as it always did — it
   * replaces the sheet you are on and never touches the ones beside it. A job
   * replaces the strip, because a job *is* the strip: opening four sheets into
   * the middle of four other sheets is nobody's meaning of "open".
   */
  openJob: (saved, presetId = '') => {
    const strip = jobSheets(saved);
    if (strip.length === 1) {
      // A single document dropped into one sheet of a job does not become the
      // job: the strip is still whatever it was saved as, and adopting the
      // loaded name here would make the next Ctrl+S save four sheets over a
      // one-sheet document called "bg". (setDocument clears the name, so the
      // job's is put back rather than merely left.)
      const job = get().tabs.length > 1 ? get().activePreset : presetId;
      get().setDocument(strip[0]);
      set({ activePreset: job });
      markSheetClean(get());
      return;
    }
    const at = Math.min(Math.max(saved.sheetIndex ?? 0, 0), strip.length - 1);
    // Fresh tab ids, because the ids in the file were the session's and this
    // session may already be using them — two sheets sharing an id means
    // closing one closes both.
    const seen = new Set<string>();
    const tabs = strip.map((d) => {
      const tabId = sheetId();
      const docId = d.id && !seen.has(d.id) ? d.id : tabId;
      seen.add(docId);
      return parkedTab(tabId, sanitizeDoc({ ...d, id: docId }), presetId);
    });
    const live = tabs[at];
    set((state) => ({
      tabs,
      activeTabId: live.id,
      document: live.document,
      history: live.history,
      historyIndex: live.historyIndex,
      selectedIds: [],
      activeLayerId: live.activeLayerId,
      activePreset: presetId,
      activeTool: 'select',
      mandalaSettings: {
        ...state.mandalaSettings,
        centerX: live.document.width / 2,
        centerY: live.document.height / 2,
      },
    }));
    markJobClean(get());
  },

  /**
   * Folds presets from the account into the local set after sign-in.
   *
   * Runs every incoming document through `sanitizeDoc`, because a preset saved
   * by an older build of any Physbox app is exactly the stale shape that repair
   * exists for, and it arrives here without having passed through the loader.
   * Through `cloneSavedDoc`, though: a job in the account is a job, and the
   * repair that keeps the *live* document free of its own strip would otherwise
   * delete every sheet but the open one on the way in. The pull runs on mount
   * for any signed-in session, so this is the whole of what a job saved in one
   * browser looks like when it is opened in another.
   */
  mergeCloudPresets: (incoming, canReplaceOpenJob = false) => {
    const names = Object.keys(incoming);
    if (names.length === 0) return 0;
    try {
      const presets = readUserPresets();
      let added = 0;
      const openName = get().activePreset.startsWith('user:') ? get().activePreset.slice('user:'.length) : null;
      let openJobMoved = false;
      for (const name of names) {
        const held = presets[name];
        if (held && name === openName) openJobMoved = true;
        const saved = incoming[name];
        // The preset's name is the *job's* name, and only a one-sheet job is
        // also a sheet by that name. Renaming the open sheet of a four-sheet
        // job to the job would undo the care the save takes: sheet three of
        // "artproj" is called what it was called.
        const single = !saved.sheets?.length;
        presets[name] = cloneSavedDoc(single ? { ...saved, name } : saved);
        added += 1;
      }
      for (const name of names) writeOrLeaveWithAccount(presets, name);
      set({ userPresetNames: Object.keys(presets).sort() });
      // The drawing on screen is that job's old save. Edits made here stay on
      // screen, and so does anything a running job is being cut from.
      if (openJobMoved && canReplaceOpenJob) {
        const { open, others } = unsavedWork(get());
        if (!open && !others) get().openJob(presets[openName!], `user:${openName}`);
      }
      return added;
    } catch (e) {
      console.error('Failed to merge cloud presets', e);
      return 0;
    }
  },

  deleteUserPreset: (name) => {
    try {
      const presets = readUserPresets();
      delete presets[name];
      writeUserPresets(presets);
      removeCloudPreset(name);
      forgetRecent(`user:${name}`);
      set((state) => ({
        userPresetNames: Object.keys(presets).sort(),
        activePreset: state.activePreset === `user:${name}` ? '' : state.activePreset,
        tabs: state.tabs.map((t) =>
          t.activePreset === `user:${name}` ? { ...t, activePreset: '' } : t
        ),
      }));
    } catch (e) {
      console.error('Failed to delete user preset', e);
    }
  },

  /*
   * A rename is a save under the new name and a delete of the old, in that
   * order, so a browser that refuses the write leaves the document where it was.
   * The account gets the same pair. The save date stays: renaming is not editing.
   */
  renameUserPreset: (from, to) => {
    const name = to.trim();
    if (!name) return 'A design needs a name.';
    if (name === from) return null;
    try {
      const presets = readUserPresets();
      const saved = presets[from];
      if (!saved) return `“${from}” is no longer saved in this browser.`;
      if (presets[name]) return `There is already a design called “${name}”.`;
      // A one-sheet document is named after its save, as saving makes it.
      const renamed = saved.sheets?.length ? saved : { ...saved, name };
      presets[name] = renamed;
      delete presets[from];
      writeOrLeaveWithAccount(presets, name);
      saveCloudPreset(name, renamed);
      removeCloudPreset(from);
      renameRecent(`user:${from}`, `user:${name}`);
      const state = get();
      const wasOpen = state.activePreset === `user:${from}`;
      set({
        userPresetNames: Object.keys(presets).sort(),
        ...(wasOpen
          ? {
              activePreset: `user:${name}`,
              tabs: state.tabs.map((t) => (t.activePreset === `user:${from}` ? { ...t, activePreset: `user:${name}` } : t)),
              ...(state.tabs.length <= 1 && state.document.name === from
                ? { document: { ...state.document, name } }
                : {}),
            }
          : {}),
      });
      return null;
    } catch (e) {
      console.error('Failed to rename user preset', e);
      return `Could not rename “${from}”: ${e instanceof Error ? e.message : String(e)}`;
    }
  },

  duplicateUserPreset: (from) => {
    try {
      const presets = readUserPresets();
      const saved = presets[from];
      if (!saved) return { error: `“${from}” is no longer saved in this browser.` };
      const name = copyName(from, Object.keys(presets));
      const copy = { ...(saved.sheets?.length ? saved : { ...saved, name }), savedAt: Date.now() };
      presets[name] = copy;
      writeOrLeaveWithAccount(presets, name);
      saveCloudPreset(name, copy);
      set({ userPresetNames: Object.keys(presets).sort() });
      return { name };
    } catch (e) {
      console.error('Failed to copy user preset', e);
      const quota = e instanceof DOMException && (e.name === 'QuotaExceededError' || e.code === 22);
      return {
        error: quota
          ? `There is no room left in this browser for a copy of “${from}”. Delete a saved design you no longer need.`
          : `Could not copy “${from}”: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  },

  openDocumentBrowser: (tab) => set({ documentBrowser: tab ?? 'templates' }),
  closeDocumentBrowser: () => set({ documentBrowser: null }),

  textVectorizeError: null,
  isVectorizing: false,

  /**
   * Regenerates outlines for text elements whose cached outline is stale or
   * missing. Runs on a copy of the ids so concurrent edits cannot clobber
   * unrelated changes: each result is merged into whatever the current element
   * looks like at write time.
   */
  vectorizeText: async (ids) => {
    const { textToOutlineD, outlineSignature } = await import('../utils/textVectorizer');
    const tabId = get().activeTabId;
    const allElements = get().document.elements;
    const findTarget = (el: EtchElement) =>
      el.textPathId ? allElements.find((e) => e.id === el.textPathId) : undefined;

    const targets = allElements
      .filter((el) => el.type === 'text' && (!ids || ids.includes(el.id)))
      .filter((el) => el.outlineSig !== outlineSignature(el, findTarget(el)) || !el.outlineD);

    if (targets.length === 0) return { done: 0, failed: [] };

    set({ isVectorizing: true });
    const failed: string[] = [];
    let done = 0;

    for (const el of targets) {
      try {
        if (get().activeTabId !== tabId) break;
        const currentElements = get().document.elements;
        const targetPathEl = el.textPathId ? currentElements.find((e) => e.id === el.textPathId) : undefined;
        const raw = await textToOutlineD(el, targetPathEl);
        if (get().activeTabId !== tabId) break;
        const d = el.joinPieces
          ? joinOutlineD(
              raw,
              Math.sqrt(Math.abs((el.scaleX || 1) * (el.scaleY || 1)))
            )
          : raw;
        const sig = outlineSignature(el, targetPathEl);
        suppressAutosave = true;
        try {
          set((state) => {
            if (state.activeTabId !== tabId) return state;
            let matched = false;
            const elements = state.document.elements.map((it) => {
              if (it.id === el.id && outlineSignature(it, targetPathEl) === sig) {
                matched = true;
                return { ...it, outlineD: d, outlineSig: sig };
              }
              return it;
            });
            if (!matched) return state;
            const prevDoc = state.document;
            const nextDoc = { ...prevDoc, elements };
            const nextHistory =
              state.history[state.historyIndex] === prevDoc
                ? state.history.map((h, i) => (i === state.historyIndex ? nextDoc : h))
                : state.history;
            updateCleanRef(tabId, prevDoc, nextDoc);
            return { document: nextDoc, history: nextHistory };
          });
        } finally {
          suppressAutosave = false;
        }
        done++;
      } catch (e) {
        failed.push(`${el.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    set({
      isVectorizing: false,
      textVectorizeError: failed.length ? failed.join('\n') : null,
    });
    return { done, failed };
  },

  setShapeSettings: (patch) =>
    set((state) => {
      // Changing the shape resets the two numbers to that shape's own defaults.
      // Twelve gear teeth make a poor five-pointed star, and carrying a number
      // across means the dropdown quietly produces a bad version of whatever
      // was picked.
      if (patch.kind && patch.kind !== state.shapeSettings.kind) {
        const d = defaultsFor(patch.kind, 1);
        return {
          shapeSettings: {
            kind: patch.kind,
            pointsCount: d.pointsCount ?? 5,
            innerRatio: d.innerRadius ?? 0.4,
          },
        };
      }
      return { shapeSettings: { ...state.shapeSettings, ...patch } };
    }),
  setBrushSettings: (patch) =>
    set((state) => ({
      brushSettings: { ...state.brushSettings, ...patch },
    })),
  setEraserWidth: (width) =>
    set({ eraserWidth: Math.max(MIN_ERASER_WIDTH_MM, width) }),

  setMandalaSettings: (settings) =>
    set((state) => ({
      mandalaSettings: { ...state.mandalaSettings, ...settings },
    })),
  setFillSettings: (settings) =>
    set((state) => ({
      fillSettings: { ...state.fillSettings, ...settings },
    })),
  setRepeatSettings: (settings) =>
    set((state) => ({
      repeatSettings: { ...state.repeatSettings, ...settings },
    })),

  toggleAiPanel: () =>
    set((state) => {
      const next = !state.isAiPanelOpen;
      const isMobile = typeof window !== 'undefined' && window.innerWidth < 1024;
      return {
        isAiPanelOpen: next,
        ...(next && isMobile ? { isPropertiesOpen: false } : {}),
      };
    }),
  toggleGCodeModal: () => set((state) => ({ isGCodeModalOpen: !state.isGCodeModalOpen })),
  toggleMachineModal: () => set((state) => ({ isMachineModalOpen: !state.isMachineModalOpen })),
  toggleClipArtModal: () => set((state) => ({ isClipArtModalOpen: !state.isClipArtModalOpen })),
  toggleTestGridModal: () => set((state) => ({ isTestGridOpen: !state.isTestGridOpen })),
  toggleRegistrationModal: () =>
    set((state) => ({ isRegistrationOpen: !state.isRegistrationOpen })),
  togglePackModal: () => set((state) => ({ isPackOpen: !state.isPackOpen })),
  toggleLivingHingeModal: () => set((state) => ({ isLivingHingeOpen: !state.isLivingHingeOpen })),
  togglePerforationModal: () => set((state) => ({ isPerforationOpen: !state.isPerforationOpen })),
  openOrnament: (id) => set({ ornamentId: id }),
  closeOrnament: () => set({ ornamentId: null }),
  openImageImport: (file) => set({ isImageImportOpen: true, imageImportFile: file || null }),
  closeImageImport: () => set({ isImageImportOpen: false, imageImportFile: null }),
  toggleSettings: () => set((state) => ({ isSettingsOpen: !state.isSettingsOpen })),
  setPropertiesOpen: (open) =>
    set(() => {
      const isMobile = typeof window !== 'undefined' && window.innerWidth < 1024;
      return {
        isPropertiesOpen: open,
        ...(open && isMobile ? { isAiPanelOpen: false } : {}),
      };
    }),

  openDocs: (tab) => set((state) => ({ isDocsOpen: true, docsTab: tab ?? state.docsTab })),
  closeDocs: () => set({ isDocsOpen: false }),
  setDocsTab: (tab) => set({ docsTab: tab }),
  setBedProbeGrid: (grid) => set({ bedProbeGrid: grid }),

  // A view setting in the sense that it changes nothing about the geometry, but
  // it lives on the document because it travels with it: a job authored for a
  // router should still be a router job when it is reopened.
  setMachineTarget: (machine) =>
    set((state) => syncCurrentHistory(state, { ...state.document, machine })),

  laserSource: readLaserSource(),

  // Written through to the machine settings, so an export driven from a script
  // — which reads them directly — agrees with what the UI is showing.
  setLaserSource: (id) => set({ laserSource: writeLaserSource(id) }),

  /**
   * The stock on the bed. Not a view setting: feed, spindle speed and depth per
   * pass are all derived from it, so changing it changes the toolpath.
   */
  setMaterial: (material) =>
    set((state) => syncCurrentHistory(state, { ...state.document, material })),

  /**
   * How much material each tab keeps. Like the material, it changes the
   * toolpath rather than the drawing, so it lives on the document and travels
   * with the job.
   */
  setThickTabs: (thickTabs) =>
    set((state) => syncCurrentHistory(state, { ...state.document, thickTabs })),

  /**
   * Clamps surface work to a depth the stock can take. Like the tabs, a setting
   * the job carries rather than an edit to the layers it applies to.
   */
  setShallowEtch: (shallowEtch) =>
    set((state) => syncCurrentHistory(state, { ...state.document, shallowEtch })),

  /**
   * Sets the stock thickness, and takes the cut layers down with it.
   *
   * A cut layer's job is to get through the stock, so its depth is not really an
   * independent number — it is the thickness plus enough to clear the underside.
   * Leaving the two to be set separately is what let the shipped keychain preset
   * sit at 3 mm depth against a 6 mm default, which is a cut that does not cut
   * through and a part that never comes free.
   *
   * Etch and fill layers are left alone: they are surface work, and how deep you
   * score something has nothing to do with how thick it is.
   *
   * The new depth is a starting point, not a lock — it stays editable, and a
   * layer that wants a different depth just gets one. Changing the stock again
   * retargets them again, which is the predictable behaviour: a cut layer at
   * anything other than through-depth is unusual enough to be worth re-stating.
   */
  setStockThickness: (mm, transient) => {
    const { document, history, historyIndex } = get();
    const stockThickness = Math.max(0.1, Math.min(200, mm));
    const throughDepth = Math.round((stockThickness + THROUGH_CUT_OVERCUT_MM) * 10) / 10;
    const newDoc = {
      ...document,
      stockThickness,
      layers: document.layers.map((l) =>
        l.operation === 'cut' ? { ...l, zDepth: throughDepth } : l
      ),
    };

    // Unlike the grid and the zoom, this is a document edit and not a view
    // setting: it rewrites every cut depth in the job. Undo has to be able to
    // put them back, so it pushes history like any other change to the drawing.
    //
    // Transiently while the number is still being typed, though: every keystroke
    // in the thickness box is a call, and a job typed as "12.5" would otherwise
    // leave undo standing at 1, then 12, before it reached the value the
    // operator meant. The caller commits once the field is done with.
    if (transient) {
      set({ document: newDoc });
      return;
    }
    set({ document: newDoc, ...pushHistory(history, historyIndex, newDoc) });
  },

  setDocumentOrigin: (origin) =>
    set((state) => syncCurrentHistory(state, { ...state.document, origin })),

  addElement: (el) => {
    const { document, history, historyIndex } = get();
    // An agent adding a bezier by `bezierNodes` alone has not built its `d`
    // string, and `extractElementContours` reads `d` — fill it in here so the
    // curve renders and machines without a second step.
    if (!el.d && el.bezierNodes && el.bezierNodes.length >= 2) {
      el = { ...el, d: nodesToPath(el.bezierNodes, false) };
    }
    el = { ...el, name: numberedName(el.name, document.elements) };
    const newDoc = {
      ...document,
      elements: [...document.elements, el],
    };

    set({
      document: newDoc,
      ...pushHistory(history, historyIndex, newDoc),
      selectedIds: [el.id],
    });
  },

  /**
   * `transient` updates (every frame of a drag/resize/rotate) change the
   * document without pushing a history entry — otherwise a single drag buries
   * the undo stack under hundreds of steps. Call commitHistory() on mouse-up.
   */
  updateElement: (id, updates, transient = false) => {
    get().updateElements([{ id, updates }], transient);
  },

  updateElements: (patches, transient = false) => {
    if (patches.length === 0) return;
    const { document, history, historyIndex } = get();

    const patchById = new Map<string, Partial<EtchElement>>();
    for (const { id, updates } of patches) {
      const prev = patchById.get(id);
      patchById.set(id, prev ? { ...prev, ...updates } : updates);
    }

    let newLayers = document.layers;
    let newElements = document.elements.map((el) => {
      const updates = patchById.get(el.id);
      if (!updates) return el;

      let next: EtchElement = { ...el, ...updates };

      /*
       * A hinge or a perforation is a rule about spacing, not a shape, so
       * resizing it re-lays the field instead of stretching it — see
       * `generatedField.ts` for why that matters on material.
       *
       * Here rather than in `computeResize` because the sidebar, the MCP bridge
       * and a future numeric field all reach the same state through this action,
       * and a field that re-planned only when dragged would be two behaviours.
       */
      if ('w' in updates || 'h' in updates || 'hinge' in updates || 'perforation' in updates) {
        const d = replanField(next);
        if (d !== null) next = { ...next, d };
      }

      /*
       * A swept curve carries its centreline spine (`el.sweep.spineD` and
       * `el.bezierNodes`) alongside its closed outline in `el.d`. When the
       * sidebar or an MCP caller updates `bezierNodes` or `sweep` without a
       * pre-computed `d`, re-sweep the spine so the closed outline stays in step.
       * Likewise, a plain bezier updated via `bezierNodes` alone needs `d`
       * rebuilt from those nodes.
       */
      if (('bezierNodes' in updates || 'sweep' in updates) && !('d' in updates)) {
        if (next.sweep) {
          const closed = /z\s*$/i.test((next.sweep.spineD || '').trim());
          const spineD =
            'bezierNodes' in updates && next.bezierNodes && next.bezierNodes.length >= 2
              ? nodesToPath(next.bezierNodes, closed)
              : next.sweep.spineD;
          const sweptD = resweepLocalSpine(spineD, next.sweep.widths, next.sweep.cap);
          if (sweptD) {
            next = {
              ...next,
              d: sweptD,
              sweep: {
                ...next.sweep,
                spineD,
                ...('bezierNodes' in updates ? { spineEdited: true } : {}),
              },
            };
          }
        } else if (next.bezierNodes && next.bezierNodes.length >= 2) {
          const closed = /z\s*$/i.test((next.d || '').trim());
          next = { ...next, d: nodesToPath(next.bezierNodes, closed) };
        }
      }

      return next;
    });

    /*
      Attaching text to a path turns that path into a guide, so it moves onto a
      ghost layer and stops being cut — otherwise the anchor is engraved along
      with the lettering, which is never what anyone meant by "text on a path".

      The condition is `'textPathId' in updates`, not a truthy `textPathId`,
      because detaching and re-pointing have to be handled too. The move is
      remembered on the anchor and undone when the last text leaves it: a shape
      the operator drew to be cut, then happened to run some text along, must
      not quietly stay a guide forever with nothing in the document recording
      where it belonged.
    */
    for (const [id, updates] of patchById.entries()) {
      if (!('textPathId' in updates)) continue;
      const previousAnchorId = document.elements.find((e) => e.id === id)?.textPathId;
      const nextAnchorId = updates.textPathId;

      if (nextAnchorId && nextAnchorId !== previousAnchorId) {
        const anchor = newElements.find((e) => e.id === nextAnchorId);
        let ghostLayer = newLayers.find((l) => l.operation === 'ghost');
        if (anchor && !ghostLayer) {
          ghostLayer = {
            id: `ghost_${Date.now()}`,
            name: 'Ghost (Guides)',
            color: '#94a3b8',
            operation: 'ghost',
            visible: true,
            locked: false,
            speed: 0,
            power: 0,
            passes: 0,
            zDepth: 0,
          };
          newLayers = [...newLayers, ghostLayer];
        }
        // Already ghosted means a second run of text shares this anchor. Leave
        // `ghostFromLayerId` alone — the first attach recorded the real origin
        // and overwriting it with the ghost layer would strand the path there.
        if (anchor && ghostLayer && anchor.layerId !== ghostLayer.id) {
          const from = anchor.layerId;
          newElements = newElements.map((el) =>
            el.id === nextAnchorId
              ? { ...el, layerId: ghostLayer!.id, ghostFromLayerId: from }
              : el
          );
        }
      }
    }

    const newDoc = releaseUnusedAnchors({
      ...document,
      layers: newLayers,
      elements: newElements,
    });

    if (transient) {
      set({ document: newDoc });
      return;
    }

    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
    });
  },

  /**
   * Centre on one axis. What "centre" means depends on how much is selected:
   *
   * - one element: its middle moves to the middle of the stock;
   * - two or more: everything after the first moves onto the *first-selected*
   *   element's middle, which is the "key object" convention every drawing
   *   program uses — pick the thing to line up against, then the things to
   *   line up. `selectedIds` is in click order (shift-click appends), so the
   *   first entry really is the one the operator picked first.
   *
   * The move is computed from *bed* boxes, not from `el.x`: a rotated or
   * scaled shape's origin is nowhere near its visual middle, and centring on
   * `x` alone would leave it visibly off.
   */
  centerSelected: (axis) => {
    const { document, selectedIds, history, historyIndex } = get();
    if (selectedIds.length === 0) return;

    const layerById = new Map(document.layers.map((l) => [l.id, l]));
    const byId = new Map(document.elements.map((el) => [el.id, el]));
    const selected = selectedIds.map((id) => byId.get(id)).filter((el): el is EtchElement => !!el);
    if (selected.length === 0) return;

    /** Where each moving element is being asked to put its middle. */
    let targetX: number;
    let targetY: number;
    let movers: EtchElement[];

    if (selected.length === 1) {
      targetX = document.width / 2;
      targetY = document.height / 2;
      movers = isElementLocked(selected[0], layerById) ? [] : selected;
    } else {
      const anchor = getBedBBox(selected[0]);
      targetX = anchor.centerX;
      targetY = anchor.centerY;
      // The anchor itself must not move, or lining two things up would shift
      // both and the one you deliberately placed would not stay put.
      movers = selected.slice(1).filter((el) => !isElementLocked(el, layerById));
    }
    if (movers.length === 0) return;

    // Each mover is offset by its own centre, not by the group's: two shapes
    // asked to share a centre have to end up on top of each other, which one
    // group-wide delta cannot do.
    const deltas = new Map<string, { dx: number; dy: number }>();
    for (const el of movers) {
      const b = getBedBBox(el);
      deltas.set(el.id, {
        dx: axis === 'horizontal' ? targetX - b.centerX : 0,
        dy: axis === 'vertical' ? targetY - b.centerY : 0,
      });
    }
    if ([...deltas.values()].every((d) => d.dx === 0 && d.dy === 0)) return;

    const newDoc = {
      ...document,
      elements: document.elements.map((el) => {
        const d = deltas.get(el.id);
        return d ? { ...el, x: el.x + d.dx, y: el.y + d.dy } : el;
      }),
    };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);
    set({ document: newDoc, history: newHistory, historyIndex: newHistory.length - 1 });
  },

  /**
   * Moves the selection by a fixed distance, in millimetres of document space.
   *
   * Locked elements are left where they are — the same rule the canvas drag
   * follows, and the reason to lock something in the first place.
   *
   * Written without a history entry, like a drag: an arrow key held down
   * repeats at the keyboard's own rate, and one entry per repeat would bury the
   * undo stack under a single nudge across the stock. The caller commits on
   * key-up, so one press-and-hold undoes as one move.
   */
  packOntoStock: (opts = {}) => {
    const { document, tabs, activeTabId, cncTools } = get();
    const gapMm = partGapMm(document, jobTools(document, cncTools));

    /*
     * Parts from the other sheets arrive as copies with fresh ids and their
     * layers remapped onto this document's. Fresh ids because two sheets
     * duplicated from one another hold the same element ids, and two elements
     * sharing an id in one document means selecting one selects both. The
     * layer remap matches by name and operation — the sheets of a job are
     * usually the same six layers under the same six names — and copies the
     * layer in when there is nothing to match.
     */
    const layers = [...document.layers];
    const layerFor = (source: EtchLayer): string => {
      const match = layers.find(
        (l) => l.name.toLowerCase() === source.name.toLowerCase() && l.operation === source.operation
      );
      if (match) return match.id;
      const copy = { ...source, id: `layer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` };
      layers.push(copy);
      return copy.id;
    };

    /*
     * Objects are remapped the same way, and for the same reason ids are: two
     * sheets duplicated from one another name the same objects, and pulling a
     * part across would otherwise attach it to the object of the same id on
     * this sheet — a bracket from sheet three quietly joining the key tag on
     * sheet one. Carried rather than dropped because an object is exactly the
     * thing that says which of these newly-arrived elements go together, and a
     * packed sheet is where that matters most.
     */
    const objects = [...(document.objects ?? [])];
    const objectRemap = new Map<string, string>();
    const objectFor = (tabId: string, source: EtchObject): string => {
      const key = `${tabId}:${source.id}`;
      const seen = objectRemap.get(key);
      if (seen) return seen;
      const id = newObjectId(objects.length);
      objects.push({ ...source, id });
      objectRemap.set(key, id);
      return id;
    };

    /** New id -> where it came from, so the source sheet can give it up. */
    const origin = new Map<string, { tabId: string; sourceId: string }>();
    const pool = new Map<string, EtchElement>();
    for (const el of document.elements) pool.set(el.id, el);

    const foreign: EtchElement[] = [];
    if (opts.includeOtherSheets) {
      let seq = 0;
      for (const tab of tabs) {
        if (tab.id === activeTabId) continue;
        for (const el of tab.document.elements) {
          const sourceLayer = tab.document.layers.find((l) => l.id === el.layerId);
          if (el.visible === false || !sourceLayer || !sourceLayer.visible) continue;
          const sourceObject = el.objectId
            ? (tab.document.objects ?? []).find((o) => o.id === el.objectId)
            : undefined;
          const copy: EtchElement = {
            ...JSON.parse(JSON.stringify(el)),
            id: `packed_${Date.now()}_${seq++}`,
            layerId: layerFor(sourceLayer),
          };
          // Cross-sheet references cannot resolve on the destination sheet.
          delete copy.textPathId;
          delete copy.textureOf;
          if (sourceObject) copy.objectId = objectFor(tab.id, sourceObject);
          else delete copy.objectId;
          origin.set(copy.id, { tabId: tab.id, sourceId: el.id });
          foreign.push(copy);
          pool.set(copy.id, copy);
        }
      }
    }

    /*
     * Clustered per sheet, not over the pool. Two sheets are two pieces of
     * stock: a part on one and a part on the other can sit at the same
     * millimetre without being one part, and clustering them together would
     * weld the six layers of a layered picture into a single lump.
     */
    const activeLayerById = new Map(document.layers.map((l) => [l.id, l]));
    const activeVisible = document.elements.filter((el) => isElementVisible(el, activeLayerById));
    const parts: Part[] = clusterParts(activeVisible);
    if (foreign.length) {
      for (const tab of tabs) {
        if (tab.id === activeTabId) continue;
        const mine = foreign.filter((el) => origin.get(el.id)!.tabId === tab.id);
        if (mine.length) parts.push(...clusterParts(mine));
      }
    }

    const { placements, leftovers } = packParts(parts, { width: document.width, height: document.height }, gapMm);

    const moved = new Map<string, EtchElement>();
    let rotated = 0;
    let pulled = 0;
    const gaveUp = new Map<string, Set<string>>();
    for (const placement of placements) {
      if (placement.rotated) rotated++;
      let fromOther = false;
      for (const id of placement.part.ids) {
        const el = pool.get(id);
        if (!el) continue;
        moved.set(id, applyPlacement(el, placement));
        const src = origin.get(id);
        if (src) {
          fromOther = true;
          const set = gaveUp.get(src.tabId) ?? new Set<string>();
          set.add(src.sourceId);
          gaveUp.set(src.tabId, set);
        }
      }
      if (fromOther) pulled++;
    }

    // Everything that was already here stays, moved or not. Only the parts
    // pulled in from elsewhere are conditional — one that found no room is left
    // on the sheet it came from rather than dropped on this one.
    const elements = [
      ...document.elements.map((el) => moved.get(el.id) ?? el),
      ...foreign.filter((el) => moved.has(el.id)).map((el) => moved.get(el.id)!),
    ];

    set({
      // Pruned, because a part pulled in from another sheet that then found no
      // room is left where it was — and its object would otherwise be listed
      // here with nothing in it.
      document: pruneObjects({ ...document, layers, elements, objects }),
      selectedIds: foreign.filter((el) => moved.has(el.id)).map((el) => el.id),
    });
    get().commitHistory();

    /*
     * The sheets that gave something up are edited in place, which is the one
     * thing actions here otherwise never do. It is safe because each one gets a
     * history entry of its own: switch to that sheet and Ctrl+Z puts its parts
     * back, exactly as if the removal had been done while it was open.
     */
    if (gaveUp.size) {
      set({
        tabs: get().tabs.map((tab) => {
          const ids = gaveUp.get(tab.id);
          if (!ids || tab.id === activeTabId) return tab;
          const doc = pruneObjects(
            releaseUnusedAnchors({
              ...tab.document,
              elements: tab.document.elements.filter((el) => !ids.has(el.id)),
            })
          );
          const history = [...tab.history.slice(0, tab.historyIndex + 1), doc];
          return {
            ...tab,
            document: doc,
            history,
            historyIndex: history.length - 1,
            selectedIds: tab.selectedIds.filter((id) => !ids.has(id)),
          };
        }),
      });
    }

    return {
      packed: placements.length,
      rotated,
      pulled,
      fromSheets: gaveUp.size,
      leftovers: leftovers.length,
      fixed: parts.filter((p) => p.fixed).length,
      gapMm,
    };
  },

  nudgeSelected: (dx, dy) => {
    const { document, selectedIds } = get();
    if (selectedIds.length === 0 || (dx === 0 && dy === 0)) return;
    const layerById = new Map(document.layers.map((l) => [l.id, l]));
    const moving = new Set(selectedIds);
    let touched = false;
    const elements = document.elements.map((el) => {
      if (!moving.has(el.id) || isElementLocked(el, layerById)) return el;
      touched = true;
      return { ...el, x: el.x + dx, y: el.y + dy };
    });
    if (!touched) return;
    set({ document: { ...document, elements } });
  },

  commitHistory: () => {
    const { document, history, historyIndex } = get();
    if (history[historyIndex] === document) return;
    set(pushHistory(history, historyIndex, document));
  },

  deleteElements: (ids) => {
    const { document, history, historyIndex, selectedIds } = get();
    const layerById = new Map(document.layers.map((l) => [l.id, l]));
    const requested = new Set(ids);
    const deleted = new Set<string>();
    const newElements = document.elements.filter((el) => {
      if (requested.has(el.id) && !isElementLocked(el, layerById)) {
        deleted.add(el.id);
        return false;
      }
      return true;
    });
    if (deleted.size === 0) return;
    // Deleting the text is one of the ways an anchor path stops being ridden.
    // Pruning is what keeps the objects panel from filling with rows for things
    // that are no longer on the sheet.
    const newDoc = pruneObjects(releaseUnusedAnchors({ ...document, elements: newElements }));
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: selectedIds.filter((id) => !deleted.has(id)),
    });
  },

  copySelected: () => {
    const { document, selectedIds } = get();
    if (selectedIds.length === 0) return;
    const selected = document.elements.filter((el) => selectedIds.includes(el.id));
    if (selected.length === 0) return;
    set({ clipboard: JSON.parse(JSON.stringify(selected)) });
  },

  pasteClipboard: () => {
    const { document, clipboard, history, historyIndex, activeLayerId } = get();
    if (!clipboard || clipboard.length === 0) return;

    // Several things pasted at once land in an object together, for the reason
    // duplicating them does — and on the same terms, so Ctrl+V and Ctrl+D do
    // not quietly differ. The clipboard crosses sheets, so the name is checked
    // against the objects of the sheet being pasted into.
    const objectId = clipboard.length > 1 ? newObjectId() : undefined;
    const objectName = objectId
      ? objectNameFor(document, clipboard.map((el) => el.id))
      : '';

    const destLayerIds = new Set(document.layers.map((l) => l.id));
    const fallbackLayerId = destLayerIds.has(activeLayerId)
      ? activeLayerId
      : (document.layers[0]?.id ?? activeLayerId);
    const destElementIds = new Set(document.elements.map((e) => e.id));

    const newIds: string[] = [];
    const idRemap = new Map<string, string>();
    const stamp = Date.now();
    for (let i = 0; i < clipboard.length; i++) {
      const newId = `el_${stamp}_${i}_${Math.random().toString(36).substring(2, 6)}`;
      newIds.push(newId);
      idRemap.set(clipboard[i].id, newId);
    }

    const updatedClipboard: EtchElement[] = [];

    const pastedElements: EtchElement[] = clipboard.map((el, i) => {
      const newId = newIds[i];

      const offsetEl: EtchElement = {
        ...JSON.parse(JSON.stringify(el)),
        id: newId,
        layerId: destLayerIds.has(el.layerId) ? el.layerId : fallbackLayerId,
        name: el.name.endsWith('Copy') ? el.name : `${el.name} Copy`,
        x: el.x + 5,
        y: el.y + 5,
      };
      if (offsetEl.ghostFromLayerId && !destLayerIds.has(offsetEl.ghostFromLayerId)) {
        delete offsetEl.ghostFromLayerId;
      }
      if (offsetEl.textPathId) {
        if (idRemap.has(offsetEl.textPathId)) {
          offsetEl.textPathId = idRemap.get(offsetEl.textPathId)!;
        } else if (!destElementIds.has(offsetEl.textPathId)) {
          delete offsetEl.textPathId;
        }
      }
      if (offsetEl.textureOf) {
        if (idRemap.has(offsetEl.textureOf)) {
          offsetEl.textureOf = idRemap.get(offsetEl.textureOf)!;
        } else if (!destElementIds.has(offsetEl.textureOf)) {
          delete offsetEl.textureOf;
        }
      }
      if (objectId) offsetEl.objectId = objectId;
      else delete offsetEl.objectId;

      // Keep clipboard shifted so subsequent pastes offset progressively
      updatedClipboard.push({
        ...JSON.parse(JSON.stringify(el)),
        x: el.x + 5,
        y: el.y + 5,
      });

      return offsetEl;
    });

    const newDoc = {
      ...document,
      elements: [...document.elements, ...pastedElements],
      objects: objectId ? [...(document.objects ?? []), { id: objectId, name: objectName }] : document.objects,
    };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: newIds,
      clipboard: updatedClipboard,
    });
  },

  /**
   * Adds all the copies in one go rather than looping over addElement, which
   * would leave only the last copy selected and push one undo entry per
   * element — duplicating a ten-part group then took ten undos to take back.
   */
  duplicateSelected: () => {
    const { document, selectedIds, history, historyIndex } = get();
    const selected = document.elements.filter((el) => selectedIds.includes(el.id));
    if (selected.length === 0) return;

    /*
     * Copies of a multi-selection land in an object of their own.
     *
     * Duplicating several things at once is how anyone makes six of something,
     * and the moment the sixth copy is down nothing on the sheet says which
     * outline goes with which engraving any more — the copies overlap, and
     * picking one apart from the pile is a job in itself. Grouping them at the
     * point of copying is the only moment the app knows the answer for certain.
     *
     * A single element is not grouped: one thing is not a set of things, and an
     * object per copy would be ninety rows in the panel saying nothing.
     */
    const objectId = selected.length > 1 ? newObjectId() : undefined;
    const objectName = objectId ? objectNameFor(document, selectedIds) : '';

    const newIds: string[] = [];
    const copies: EtchElement[] = selected.map((el, i) => {
      const newId = `el_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 6)}`;
      newIds.push(newId);
      const copy: EtchElement = {
        ...JSON.parse(JSON.stringify(el)),
        id: newId,
        name: el.name.endsWith('Copy') ? el.name : `${el.name} Copy`,
        x: el.x + 5,
        y: el.y + 5,
      };
      if (objectId) copy.objectId = objectId;
      else delete copy.objectId;
      return copy;
    });

    const newDoc = {
      ...document,
      elements: [...document.elements, ...copies],
      objects: objectId ? [...(document.objects ?? []), { id: objectId, name: objectName }] : document.objects,
    };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: newIds,
    });
  },

  groupSelected: () => {
    const { document, selectedIds } = get();
    const made = groupElements(document, selectedIds, objectNameFor(document, selectedIds));
    if (!made) return;
    set({ document: made.doc });
    get().commitHistory();
  },

  ungroupSelected: (objectId) => {
    const { document } = get();
    if (!(document.objects ?? []).some((o) => o.id === objectId)) return;
    set({ document: ungroupObject(document, objectId) });
    get().commitHistory();
  },

  renameObject: (objectId, name) => {
    const { document } = get();
    const objects = (document.objects ?? []).map((o) => (o.id === objectId ? { ...o, name } : o));
    // Transient, like every other text field: one undo entry per rename, not
    // one per keystroke. The panel commits on blur.
    set({ document: { ...document, objects } });
  },

  /**
   * Hide or show everything in an object at once.
   *
   * It writes each member's own `visible` rather than putting a flag on the
   * object, because that flag is what the canvas and the planner already read:
   * an object-level one would be a second source of truth, and a hidden object
   * whose elements still said `visible: true` would be drawn on the material
   * while being invisible on screen — which is the one direction of that bug
   * that costs a sheet of ply.
   */
  setObjectVisible: (objectId, visible) => {
    const { document, selectedIds } = get();
    if (!document.elements.some((el) => el.objectId === objectId)) return;
    const hiddenIds = !visible
      ? new Set(document.elements.filter((el) => el.objectId === objectId).map((el) => el.id))
      : null;
    set({
      document: {
        ...document,
        elements: document.elements.map((el) => (el.objectId === objectId ? { ...el, visible } : el)),
      },
      ...(hiddenIds ? { selectedIds: selectedIds.filter((id) => !hiddenIds.has(id)) } : {}),
    });
    get().commitHistory();
  },

  selectObject: (objectId) => {
    const { document } = get();
    const layerById = new Map(document.layers.map((l) => [l.id, l]));
    set({
      selectedIds: document.elements
        .filter((el) => el.objectId === objectId && isElementVisible(el, layerById))
        .map((el) => el.id),
    });
  },

  /**
   * Combines the selection into a single path.
   *
   * The inputs are consumed rather than hidden: a union that left its two
   * halves underneath would double every cut along the seam, which is the exact
   * failure `dedupeOverlaps` exists to clean up after. Anything that had no
   * closed outline to contribute is left where it was and named in the notice.
   *
   * The result takes the base element's place in document order, so it keeps
   * the z-position — and therefore the drawn appearance — of the shape it grew
   * out of.
   */
  combineSelected: (op) => {
    const { document, selectedIds, history, historyIndex } = get();
    if (selectedIds.length < 2) {
      set({ combineNotice: 'Select two or more shapes to combine.' });
      return;
    }

    const byId = new Map(document.elements.map((el) => [el.id, el]));
    const selected = selectedIds
      .map((id) => byId.get(id))
      .filter((el): el is EtchElement => !!el);
    if (selected.length < 2) return;

    const [base, ...others] = selected;
    const result = booleanElements(base, others, op);
    if (isBooleanFailure(result)) {
      set({ combineNotice: result.error });
      return;
    }

    const skippedIds = new Set(result.skipped.map((s) => s.id));
    const consumed = new Set([base.id, ...others.filter((e) => !skippedIds.has(e.id)).map((e) => e.id)]);

    const combined: EtchElement = {
      // Transforms are already baked into `d` by the bed-space sampler, so the
      // new element must start from an identity one or the shape would be
      // rotated or scaled a second time.
      id: `bool_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: `${BOOLEAN_OP_LABEL[op]} of ${base.name}`,
      type: 'path',
      layerId: base.layerId,
      x: result.x,
      y: result.y,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: base.opacity,
      strokeWidth: base.strokeWidth,
      strokeColor: base.strokeColor,
      strokeDash: base.strokeDash,
      fillColor: base.fillColor,
      visible: true,
      locked: false,
      d: result.d,
      machining: base.machining,
    };

    const baseIndex = document.elements.findIndex((el) => el.id === base.id);
    const kept = document.elements.filter((el) => !consumed.has(el.id));
    const insertAt = document.elements
      .slice(0, baseIndex)
      .filter((el) => !consumed.has(el.id)).length;
    const newElements = [...kept.slice(0, insertAt), combined, ...kept.slice(insertAt)];

    const newDoc = releaseUnusedAnchors({ ...document, elements: newElements });
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: [combined.id],
      combineNotice: combineNoticeFor(result),
    });
  },

  /*
   * The window's place in document order, its layer and its look, as for the
   * booleans: the cut is a reworking of the window, and it is the window that
   * says which layer cuts it. The paper is consumed — it is now the card the
   * cut leaves standing, and left in the document it would be cut a second
   * time along its own outline. Undo gives it back.
   */
  papercutSelected: () => {
    const { document, selectedIds } = get();
    const byId = new Map(document.elements.map((el) => [el.id, el]));
    const selected = selectedIds.map((id) => byId.get(id)).filter((el): el is EtchElement => !!el);
    if (selected.length < 2) {
      set({ combineNotice: 'Select the window first, then the shapes to keep as paper.' });
      return;
    }
    const [frame, ...paper] = selected;
    // On a router the narrowest opening is the bit, not the laser's 0.8 mm:
    // an opening the cutter cannot enter is not cut, it is gouged.
    const machine = machineKind(document);
    const layer = document.layers.find((l) => l.id === frame.layerId);
    const tool = machine === 'cnc'
      ? jobTools(document, get().cncTools).find((t) => t.id === (layer?.tool ?? DEFAULT_TOOL))
      : undefined;
    const limits = textureLimits(machine, tool?.diameter);
    const result = papercut(frame, paper, { minStrandMm: limits.strandMm, minHoleMm: limits.holeMm });
    if ('error' in result) {
      set({ combineNotice: result.error });
      return;
    }
    set(placeCut(get(), frame, paper, result, `Fretwork of ${frame.name}`, []));
  },

  /*
   * Papercut with the paper grown rather than drawn. A fresh seed each press,
   * so undo and press again is how to ask for a different lace.
   */
  laceSelected: () => {
    const { document, selectedIds } = get();
    const byId = new Map(document.elements.map((el) => [el.id, el]));
    const selected = selectedIds.map((id) => byId.get(id)).filter((el): el is EtchElement => !!el);
    if (selected.length < 1) return;
    const [frame, ...motifs] = selected;
    const result = laceCut(frame, motifs, Math.floor(Math.random() * 1e9));
    if ('error' in result) {
      set({ combineNotice: result.error });
      return;
    }
    const lead = result.symmetry === 'none' ? 'Grew lace.' : `Grew lace, ${result.symmetry} like the shape.`;
    set(placeCut(get(), frame, motifs, result, `Lace in ${frame.name}`, [lead]));
  },

  fillSelected: (override) => {
    const { document, selectedIds, fillSettings, cncTools, history, historyIndex } = get();
    const f = { ...fillSettings, ...override };
    if (f.texture === 'lace') {
      get().laceSelected();
      return;
    }
    const byId = new Map(document.elements.map((el) => [el.id, el]));
    const selected = selectedIds.map((id) => byId.get(id)).filter((el): el is EtchElement => !!el);
    if (selected.length < 1) return;
    const [frame, ...motifs] = selected;

    // The narrowest strand and opening come from the machine that will cut
    // it — on a router, from the bit on the shape's own layer.
    const machine = machineKind(document);
    const layer = document.layers.find((l) => l.id === frame.layerId);
    const tool = machine === 'cnc'
      ? jobTools(document, cncTools).find((t) => t.id === (layer?.tool ?? DEFAULT_TOOL))
      : undefined;
    const limits = textureLimits(machine, tool?.diameter);
    const size = f.sizeMm ?? autoTextureSize(limits);
    const seed = Math.floor(Math.random() * 1e9);
    const label = TEXTURES.find((t) => t.id === f.texture)?.label ?? f.texture;

    if (f.mode === 'cut') {
      const result = textureCut(frame, motifs, f.texture, size, limits, seed);
      if ('error' in result) {
        set({ combineNotice: result.error });
        return;
      }
      set(placeCut(get(), frame, motifs, result, `${label} in ${frame.name}`, [`${label} at a ${size} mm repeat.`]));
      return;
    }

    const result = textureEngrave(frame, motifs, f.texture, size, seed);
    if ('error' in result) {
      set({ combineNotice: result.error });
      return;
    }
    /*
     * Cut along: on the shape's own layer, so each line is cut through once.
     * Engrave: onto the document's first engraving layer, or a new one —
     * never the shape's layer, which is usually a cut, where a texture meant
     * to be marked would be a sheet of slots.
     */
    let layers = document.layers;
    let etch = f.mode === 'lines' ? layer : layers.find((l) => l.operation === 'etch');
    if (!etch) {
      // The shipped presets' own "Vector Etch" layer, not a copy of the
      // shape's layer: copied from a through-cut, the texture inherited its
      // 3.3 mm depth.
      etch = {
        id: `layer_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        name: 'Texture',
        color: '#3b82f6',
        operation: 'etch',
        visible: true,
        locked: false,
        speed: 1800,
        power: 35,
        passes: 1,
        zDepth: 0.5,
        tool: suggestTool(machine, 'etch', cncTools),
      };
      layers = [...layers, etch];
    }
    const texture: EtchElement = {
      id: `el_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: `${label} on ${frame.name}`,
      type: 'path',
      layerId: etch.id,
      x: 0,
      y: 0,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: 1,
      strokeWidth: 0.2,
      strokeColor: etch.color,
      fillColor: 'none',
      visible: true,
      locked: false,
      d: result.d,
      textureOf: frame.id,
    };
    // A texture already on this shape is replaced, not stacked: pressing again
    // for a different craquelure should give one, not two over each other.
    const others = document.elements.filter((el) => el.textureOf !== frame.id);
    const newDoc = { ...document, layers, elements: [...others, texture] };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);
    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: [texture.id],
      combineNotice:
        `${label} ${f.mode === 'lines' ? 'to be cut along' : 'engraved'} at a ${size} mm repeat on layer ` +
        `"${etch.name}" — ${result.lines} lines. The shape itself is unchanged; Remove takes the texture off.`,
    });
  },

  removeFillSelected: () => {
    const { document, selectedIds, history, historyIndex } = get();
    const picked = new Set(selectedIds);
    // The shapes whose textures go: those selected, and those whose texture is.
    const bearers = new Set(selectedIds);
    for (const el of document.elements) if (picked.has(el.id) && el.textureOf) bearers.add(el.textureOf);

    const restoredIds: string[] = [];
    let removed = 0;
    const elements = document.elements.flatMap((el) => {
      if (el.textureOf && bearers.has(el.textureOf)) {
        removed++;
        return [];
      }
      if (picked.has(el.id) && el.madeFrom) {
        removed++;
        const dx = el.x - el.madeFrom.origin.x;
        const dy = el.y - el.madeFrom.origin.y;
        return el.madeFrom.elements.map((orig) => {
          restoredIds.push(orig.id);
          return { ...orig, x: orig.x + dx, y: orig.y + dy };
        });
      }
      return [el];
    });
    if (removed === 0) {
      set({ combineNotice: 'Nothing selected has a fill to remove.' });
      return;
    }
    const newDoc = { ...document, elements };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);
    const kept = new Set(elements.map((el) => el.id));
    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: [...selectedIds.filter((id) => kept.has(id)), ...restoredIds],
      combineNotice: null,
    });
  },

  /*
   * One history entry for the whole thing, and every element keeps its id: this
   * is a single Ctrl+Z, and the selection survives it. `beautifyElements` never
   * adds or removes anything, so the document can be rebuilt by lookup rather
   * than by splicing, and elements it did not touch keep their identity — which
   * is what lets React skip re-rendering them.
   */
  offsetSelected: (deltaMm) => {
    const { document, selectedIds, history, historyIndex } = get();
    if (!selectedIds.length) {
      set({ offsetNotice: 'Select a shape to offset.' });
      return;
    }
    if (Math.abs(deltaMm) < MIN_OFFSET_MM) {
      set({ offsetNotice: 'Set a distance to grow or shrink by.' });
      return;
    }

    const byId = new Map(document.elements.map((el) => [el.id, el]));
    const selected = selectedIds.map((id) => byId.get(id)).filter((el): el is EtchElement => !!el);
    if (!selected.length) return;

    const result = offsetElements(selected, deltaMm);
    if ('error' in result) {
      set({ offsetNotice: result.error });
      return;
    }

    const base = selected[0];
    const grew = deltaMm > 0;
    const offset: EtchElement = {
      // Identity transform: the sampler baked the originals' rotations and
      // scales into the contours already, and inheriting them would apply them
      // a second time.
      id: `offset_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: `${base.name} ${grew ? '+' : '−'}${Math.abs(deltaMm)}mm`,
      type: 'path',
      layerId: base.layerId,
      x: result.x,
      y: result.y,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: base.opacity,
      strokeWidth: base.strokeWidth,
      strokeColor: base.strokeColor,
      strokeDash: base.strokeDash,
      fillColor: 'none',
      visible: true,
      locked: false,
      d: result.d,
      machining: base.machining,
    };

    const newDoc = { ...document, elements: [...document.elements, offset] };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    const notes: string[] = [];
    if (result.skipped.length) {
      notes.push(
        `Left out ${result.skipped.map((s) => s.name).join(', ')} — an open line has no inside to offset.`
      );
    }
    if (result.dropped > 0) {
      notes.push(
        `${result.dropped} feature${result.dropped === 1 ? '' : 's'} closed up entirely — ` +
          `${result.dropped === 1 ? 'it was' : 'they were'} narrower than the distance could take off.`
      );
    }

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      // The new shape, not the originals: it is the thing to move, delete or
      // put on another layer, and it is sitting exactly on top of what it came
      // from where it cannot be picked out by clicking.
      selectedIds: [offset.id],
      offsetNotice: notes.length ? notes.join(' ') : null,
    });
  },

  /*
   * Two ways to join, and both can be taken back.
   *
   * One text element on its own is joined *live*: it gets `joinPieces` and
   * stays text, and the outline builder bridges its letters each time it is
   * rebuilt — so the name can still be retyped, re-fonted or resized, and the
   * bridges follow. Converting it to a path was the first version, and it made
   * a typo in a pendant a start-again.
   *
   * Anything else — several elements, shapes, text with a bail drawn beside it
   * — is combined into one path, consuming the inputs for the reason a union
   * does (leaving them underneath would cut every edge twice). The path keeps
   * the originals in `joinedFrom`, so Unjoin gives back the editable pieces.
   */
  joinSelected: () => {
    const { document, selectedIds, history, historyIndex } = get();
    const byId = new Map(document.elements.map((el) => [el.id, el]));
    const selected = selectedIds.map((id) => byId.get(id)).filter((el): el is EtchElement => !!el);
    if (!selected.length) {
      set({ joinNotice: 'Select the shapes or text to join into one piece.' });
      return;
    }

    const commit = (newDoc: EtchDocument, patch: Partial<EtchStore>) => {
      const newHistory = history.slice(0, historyIndex + 1);
      newHistory.push(newDoc);
      set({ document: newDoc, history: newHistory, historyIndex: newHistory.length - 1, ...patch });
    };

    if (selected.length === 1 && selected[0].type === 'text') {
      const el = selected[0];
      if (el.joinPieces) {
        set({ joinNotice: 'Already joined — edit the text and the bridges follow.' });
        return;
      }
      // Tried against the current outline first, so a word that is already
      // one piece says so instead of silently setting a flag that does nothing.
      if (hasFreshOutline(el)) {
        const probe = joinElements([el]);
        if ('error' in probe) {
          set({ joinNotice: probe.error });
          return;
        }
      }
      commit(
        {
          ...document,
          elements: document.elements.map((it) => (it.id === el.id ? { ...it, joinPieces: true } : it)),
        },
        {
          joinNotice:
            'Letters joined. It is still text: retype it or change the font and the bridges are rebuilt.',
        }
      );
      // Rebuilding the outline is what puts the bridges in; do not leave it to
      // the canvas's debounce, which a test or an agent may not wait for.
      void get().vectorizeText([el.id]);
      return;
    }

    const result = joinElements(selected);
    if ('error' in result) {
      set({ joinNotice: result.error });
      return;
    }

    const base = selected[0];
    const skippedIds = new Set(result.skipped.map((s) => s.id));
    const consumed = selected.filter((e) => !skippedIds.has(e.id));
    const consumedIds = new Set(consumed.map((e) => e.id));
    const joined: EtchElement = {
      // Identity transform: the sampler baked every rotation and scale into
      // the contours, and inheriting them would apply them a second time.
      id: `join_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: `${base.type === 'text' && base.text ? base.text : base.name} (joined)`,
      type: 'path',
      layerId: base.layerId,
      objectId: base.objectId,
      x: result.x,
      y: result.y,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: base.opacity,
      strokeWidth: base.strokeWidth,
      strokeColor: base.strokeColor,
      strokeDash: base.strokeDash,
      fillColor: base.fillColor,
      visible: true,
      locked: false,
      d: result.d,
      machining: base.machining,
      // In document order, so Unjoin puts them back in the order they were
      // stacked rather than the order they were clicked.
      joinedFrom: document.elements.filter((el) => consumedIds.has(el.id)),
      joinedOrigin: { x: result.x, y: result.y },
    };

    const baseIndex = document.elements.findIndex((el) => el.id === base.id);
    const kept = document.elements.filter((el) => !consumedIds.has(el.id));
    const insertAt = document.elements.slice(0, baseIndex).filter((el) => !consumedIds.has(el.id)).length;

    const notes = [
      `Joined ${result.pieces} pieces with ${result.bridges} bridge${result.bridges === 1 ? '' : 's'}` +
        ` — the widest gap was ${result.longestGapMm.toFixed(1)} mm. Unjoin gives the pieces back.`,
    ];
    if (result.skipped.length) {
      notes.push(`Left out ${result.skipped.map((s) => s.name).join(', ')} — no closed outline.`);
    }

    commit(
      releaseUnusedAnchors({
        ...document,
        elements: [...kept.slice(0, insertAt), joined, ...kept.slice(insertAt)],
      }),
      { selectedIds: [joined.id], joinNotice: notes.join(' ') }
    );
  },

  unjoinSelected: () => {
    const { document, selectedIds, history, historyIndex } = get();
    const targets = document.elements.filter(
      (el) => selectedIds.includes(el.id) && (el.joinPieces || el.joinedFrom?.length)
    );
    if (!targets.length) {
      set({ joinNotice: 'Nothing selected is joined.' });
      return;
    }

    const restoredIds: string[] = [];
    let turned = false;
    const elements = document.elements.flatMap((el) => {
      if (!targets.includes(el)) return [el];
      if (el.type === 'text') {
        restoredIds.push(el.id);
        return [{ ...el, joinPieces: undefined }];
      }
      if (el.rotation || (el.scaleX ?? 1) !== 1 || (el.scaleY ?? 1) !== 1) turned = true;
      const dx = el.x - (el.joinedOrigin?.x ?? el.x);
      const dy = el.y - (el.joinedOrigin?.y ?? el.y);
      return el.joinedFrom!.map((orig) => {
        restoredIds.push(orig.id);
        return { ...orig, x: orig.x + dx, y: orig.y + dy };
      });
    });

    const newDoc = { ...document, elements };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);
    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: restoredIds,
      joinNotice: turned
        ? 'Unjoined. The joined shape had been rotated or resized since; the pieces are back as they were drawn, moved to where it is.'
        : 'Unjoined.',
    });
    const text = elements.filter((el) => el.type === 'text' && restoredIds.includes(el.id));
    if (text.length) void get().vectorizeText(text.map((el) => el.id));
  },

  sweepSelected: (widthsInput, cap = 'round', smoothingMm = 0) => {
    const { document, selectedIds, history, historyIndex } = get();
    if (!selectedIds.length) {
      set({ sweepNotice: 'Select a curve or line to sweep.' });
      return;
    }
    const parsedWidths = parseWidthsInput(widthsInput);
    if ('error' in parsedWidths) {
      set({ sweepNotice: parsedWidths.error });
      return;
    }

    const byId = new Map(document.elements.map((el) => [el.id, el]));
    const selected = selectedIds.map((id) => byId.get(id)).filter((el): el is EtchElement => !!el);
    if (!selected.length) return;

    const replacements = new Map<string, EtchElement>();
    const skipped: string[] = [];
    const newSelectedIds: string[] = [];
    let firstError: string | null = null;

    for (const el of selected) {
      const result = sweepElement(el, parsedWidths, cap, smoothingMm);
      if ('error' in result) {
        firstError = firstError ?? result.error;
        skipped.push(el.name);
        continue;
      }

      const sweptId = `sweep_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      newSelectedIds.push(sweptId);

      // Preserve the original pre-sweep element across re-sweeps so Unsweep
      // always returns the curve that started it.
      const prevMadeFrom = el.sweep && el.madeFrom ? el.madeFrom : undefined;
      const madeFrom = prevMadeFrom
        ? {
            ...prevMadeFrom,
            origin: {
              x: prevMadeFrom.origin.x + (result.x - el.x),
              y: prevMadeFrom.origin.y + (result.y - el.y),
            },
          }
        : { label: 'Sweep', elements: [el], origin: { x: result.x, y: result.y } };

      const baseName = el.name.replace(/ \(swept\)$/i, '');
      const sweptEl: EtchElement = {
        id: sweptId,
        name: `${baseName} (swept)`,
        type: 'path',
        layerId: el.layerId,
        objectId: el.objectId,
        x: result.x,
        y: result.y,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        opacity: el.opacity,
        strokeWidth: el.strokeWidth,
        strokeColor: el.strokeColor,
        strokeDash: el.strokeDash,
        fillColor: el.fillColor,
        visible: true,
        locked: false,
        d: result.d,
        bezierNodes: result.bezierNodes,
        machining: el.machining,
        sweep: {
          widths: result.widths,
          cap: result.cap,
          spineD: result.spineD,
          ...(el.sweep?.spineEdited ? { spineEdited: true } : {}),
        },
        madeFrom,
      };
      replacements.set(el.id, sweptEl);
    }

    if (replacements.size === 0) {
      set({ sweepNotice: firstError || 'Nothing selected has a curve spine to sweep.' });
      return;
    }

    const elements = document.elements.map((el) => replacements.get(el.id) ?? el);
    const newDoc = releaseUnusedAnchors({ ...document, elements });
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    const profileText =
      parsedWidths.length === 1
        ? `${parsedWidths[0]} mm`
        : `${parsedWidths.join(' → ')} mm`;
    const notes = [
      `Swept ${profileText} along the spine. Use the Node Editor to bend the spine live, or Unsweep to get the curve back.`,
    ];
    if (skipped.length) {
      notes.push(`Skipped ${skipped.join(', ')}.`);
    }

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: newSelectedIds,
      sweepNotice: notes.join(' '),
    });
  },

  unsweepSelected: () => {
    const { document, selectedIds, history, historyIndex } = get();
    const targets = document.elements.filter((el) => selectedIds.includes(el.id) && !!el.sweep);
    if (!targets.length) {
      set({ sweepNotice: 'Nothing selected is a swept curve.' });
      return;
    }

    const restoredIds: string[] = [];
    const elements = document.elements.flatMap((el) => {
      if (!targets.includes(el)) return [el];
      // When the spine nodes were not edited after sweeping, restore the exact
      // original element (a line, bezier, or freehand) shifted to where the
      // swept shape sits now.
      if (!el.sweep!.spineEdited && el.madeFrom?.elements.length) {
        const dx = el.x - el.madeFrom.origin.x;
        const dy = el.y - el.madeFrom.origin.y;
        return el.madeFrom.elements.map((orig) => {
          restoredIds.push(orig.id);
          return { ...orig, x: orig.x + dx, y: orig.y + dy };
        });
      }
      // If the spine was bent in the node editor while swept, keep that edited
      // spine rather than throwing away the adjustment.
      const spineId = el.madeFrom?.elements[0]?.id ?? `spine_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      restoredIds.push(spineId);
      const nodes = el.bezierNodes ?? pathToNodes(el.sweep!.spineD)?.nodes;
      const baseName = el.name.replace(/ \(swept\)$/i, '');
      const restored: EtchElement = {
        ...el,
        id: spineId,
        name: baseName,
        type: nodes ? 'bezier' : 'path',
        d: el.sweep!.spineD,
        bezierNodes: nodes,
        fillColor: 'none',
        sweep: undefined,
        madeFrom: undefined,
      };
      return [restored];
    });

    const newDoc = releaseUnusedAnchors({ ...document, elements });
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);
    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: restoredIds,
      sweepNotice: 'Unswept back to its spine curve.',
    });
  },

  beautifySelected: () => {
    const { document, selectedIds, history, historyIndex } = get();
    if (selectedIds.length === 0) {
      set({ beautifyNotice: 'Select the shapes to tidy up.' });
      return;
    }
    const picked = document.elements.filter((el) => selectedIds.includes(el.id));
    if (picked.length === 0) return;

    /*
     * Everything unselected goes in as context: it is never modified, but it is
     * what the selection gets lined up against. Selecting two lines of text and
     * pressing the button should centre them in the border they sit inside,
     * and nobody selects the border to do that.
     */
    const result = beautifyElements(
      picked,
      document.elements.filter((el) => !selectedIds.includes(el.id))
    );
    if (result.changed === 0) {
      set({ beautifyNotice: 'Nothing to tidy — these shapes are already regular.' });
      return;
    }

    const replaced = new Map(result.elements.map((el) => [el.id, el]));
    const newDoc = {
      ...document,
      elements: document.elements.map((el) => replaced.get(el.id) ?? el),
    };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      beautifyNotice: result.notes.join(' ') || null,
    });
  },

  clearCanvas: () => {
    const { document, history, historyIndex } = get();
    const newDoc = pruneObjects({ ...document, elements: [] });
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);

    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: [],
    });
  },

  applyRepeatToSelected: (req) => {
    const { document, selectedIds, mandalaSettings, repeatSettings, history, historyIndex } = get();
    const selected = document.elements.filter((el) => selectedIds.includes(el.id));
    if (selected.length === 0) {
      set({ repeatNotice: 'Select the shapes to repeat.' });
      return;
    }
    // The panel's settings, with anything an MCP caller sent laid over them.
    const r = { ...repeatSettings, ...req };
    const copies = req?.copies ?? (r.kind === 'radial' ? mandalaSettings.sectorCount : r.copies);
    const mirror = req?.mirror ?? mandalaSettings.mirror;

    // "About the stock" is derived from this document's size, never a stored
    // 150, 100 — which is the middle only of the 300 × 200 presets.
    const centre =
      typeof r.centre === 'object'
        ? r.centre
        : r.centre === 'custom'
          ? { x: mandalaSettings.centerX, y: mandalaSettings.centerY }
          : r.centre === 'selection'
            ? (selectionCentre(selected) ?? { x: document.width / 2, y: document.height / 2 })
            : { x: document.width / 2, y: document.height / 2 };
    const spec: RepeatSpec =
      r.kind === 'radial'
        ? { kind: 'radial', copies, mirror, centre }
        : r.kind === 'mirror'
          ? { kind: 'mirror', axis: r.axis, centre }
          : r.kind === 'linear'
            ? { kind: 'linear', copies, dx: r.dx, dy: r.dy }
            : { kind: 'grid', cols: r.cols, rows: r.rows, dx: r.dx, dy: r.dy };

    const wouldAdd = selected.length * (repeatCount(spec) - 1);
    if (wouldAdd > MAX_REPEAT_ADDED) {
      set({
        repeatNotice:
          `That would add ${wouldAdd.toLocaleString()} shapes — ${selected.length} selected × ` +
          `${repeatCount(spec)} each. The selection after a repeat includes the copies, so ` +
          `pressing again repeats the whole set; select just the shape you want repeated.`,
      });
      return;
    }

    let k = 0;
    const stamp = Date.now();
    const added = repeatElements(
      selected,
      spec,
      () => `el_${stamp}_${k++}_${Math.random().toString(36).substring(2, 6)}`
    );
    if (added.length === 0) {
      set({ repeatNotice: 'Nothing to add — every copy would land exactly on a shape that is already there.' });
      return;
    }

    // Push onto history rather than going through setDocument, which resets it
    // — applying symmetry used to be un-undoable.
    const newDoc = { ...document, elements: [...document.elements, ...added] };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newDoc);
    set({
      document: newDoc,
      history: newHistory,
      historyIndex: newHistory.length - 1,
      selectedIds: [...selectedIds, ...added.map((c) => c.id)],
      repeatNotice: `Added ${added.length} cop${added.length === 1 ? 'y' : 'ies'}.`,
    });
  },

  /**
   * Layer edits go through history like element edits do. Writing the document
   * without a history entry left the change one Ctrl+Z away from being thrown
   * out: undo restores a snapshot taken before it, so a cut power set after the
   * last element move vanished when the user undid the move.
   *
   * `transient` is for controls that fire per keystroke or per pixel of a colour
   * picker — they write the document and let a later `commitHistory` (on blur)
   * record one entry for the whole edit.
   */
  addRegistrationHoles: (plan) => {
    const { document } = get();
    set({
      document: {
        ...document,
        layers: plan.layerNeeded ? [...document.layers, plan.layer] : document.layers,
        elements: [...document.elements, ...plan.elements],
      },
      // Selected, because the first thing anyone does with a hole in the wrong
      // place is move it.
      selectedIds: plan.elements.map((el) => el.id),
    });
    get().commitHistory();
  },

  /**
   * The same shape as `addRegistrationHoles`: one `set`, then one history
   * entry. Looping `addElement` would push an undo step per element, and a
   * hinge is four hundred of them — taking it back out would take four hundred
   * presses of Ctrl+Z.
   */
  addLivingHinge: (plan) => addGenerated(get, set, plan),

  addPerforation: (plan) => addGenerated(get, set, plan),

  addOrnament: (plan) => addGenerated(get, set, plan),

  addRegistrationToAll: (build) => {
    const state = get();
    let added = 0;
    const tabs = state.tabs.map((tab) => {
      if (tab.id === state.activeTabId) return park(state);
      const plan = build(tab.document);
      if (!plan.fits) return tab;
      added++;
      const nextDoc = {
        ...tab.document,
        layers: plan.layerNeeded ? [...tab.document.layers, plan.layer] : tab.document.layers,
        elements: [...tab.document.elements, ...plan.elements],
      };
      return {
        ...tab,
        document: nextDoc,
        history: [...tab.history.slice(0, tab.historyIndex + 1), nextDoc],
        historyIndex: tab.historyIndex + 1,
      };
    });
    set({ tabs });

    const live = build(state.document);
    if (live.fits) {
      get().addRegistrationHoles(live);
      added++;
    }
    return added;
  },

  addLayer: (layer) => {
    const { document } = get();
    const id = layer.id ?? `layer_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    set({ document: { ...document, layers: [...document.layers, { ...layer, id }] } });
    get().commitHistory();
  },

  updateLayer: (layerId, updates, transient) => {
    const { document, selectedIds } = get();
    const newLayers = document.layers.map((l) => (l.id === layerId ? { ...l, ...updates } : l));
    const prunedSelection =
      updates.visible === false
        ? selectedIds.filter((id) => document.elements.find((el) => el.id === id)?.layerId !== layerId)
        : selectedIds;
    set({
      document: { ...document, layers: newLayers },
      ...(prunedSelection !== selectedIds ? { selectedIds: prunedSelection } : {}),
    });
    if (!transient) get().commitHistory();
  },

  deleteLayer: (layerId) => {
    const { document, activeLayerId } = get();
    if (document.layers.length <= 1) return;
    const newLayers = document.layers.filter((l) => l.id !== layerId);
    const fallbackId = newLayers[0].id;
    // Re-home this layer's elements; orphaned elements would still render but
    // silently vanish from SVG export and G-code, which both iterate layers.
    //
    // A ghosted anchor remembers the layer it was pulled off, so deleting the
    // ghost layer sends it back there rather than to whichever layer happens to
    // be first — which would put it in the job at that layer's settings.
    const newElements = document.elements.map((el) => {
      if (el.layerId !== layerId) return el;
      const home =
        el.ghostFromLayerId && newLayers.some((l) => l.id === el.ghostFromLayerId)
          ? el.ghostFromLayerId
          : fallbackId;
      const moved = { ...el, layerId: home };
      // It is off the ghost layer either way now, so the note has nothing left
      // to say and would only point at a layer this element no longer knows.
      delete moved.ghostFromLayerId;
      return moved;
    });
    set({
      document: { ...document, layers: newLayers, elements: newElements },
      activeLayerId: activeLayerId === layerId ? fallbackId : activeLayerId,
    });
    get().commitHistory();
  },

  loadPreset: (presetId) => {
    // "user:<name>" selects a document saved to localStorage; anything else is
    // a built-in template.
    if (presetId.startsWith('user:')) {
      const name = presetId.slice('user:'.length);
      const saved = readUserPresets()[name];
      if (!saved) return;
      // Through openJob: a document saved from several sheets comes back as
      // several sheets.
      get().openJob(saved, presetId);
      return;
    }

    const preset = PRESET_ETCHINGS.find((p) => p.id === presetId);
    if (preset) {
      if (preset.doc.sheets?.length) {
        get().openJob(preset.doc, presetId);
        return;
      }
      // Route through openJob so loading a built-in template onto one sheet of
      // a multi-sheet job keeps the strip's `activePreset` consistent.
      get().openJob(cloneDoc(preset.doc), presetId);
    }
  },

  undo: () => {
    const { document: cur, history, historyIndex, selectedIds, activeLayerId } = get();
    // If there is an uncommitted transient edit, revert it to the current
    // committed snapshot rather than skipping a step (or doing nothing at index 0).
    const targetIdx = cur !== history[historyIndex] ? historyIndex : historyIndex - 1;
    if (targetIdx < 0) return;
    const raw = history[targetIdx];
    // Preserve non-undoable view settings (`gridSize`, `snapToGrid`) across undo.
    const nextDoc =
      raw.gridSize === cur.gridSize && raw.snapToGrid === cur.snapToGrid
        ? raw
        : { ...raw, gridSize: cur.gridSize, snapToGrid: cur.snapToGrid };
    const nextHistory =
      nextDoc !== raw ? history.map((h, i) => (i === targetIdx ? nextDoc : h)) : history;
    set({
      document: nextDoc,
      history: nextHistory,
      historyIndex: targetIdx,
      selectedIds: selectionAfterStep(cur, nextDoc, selectedIds),
      activeLayerId: activeLayerAfterStep(cur, nextDoc, activeLayerId),
    });
  },

  redo: () => {
    const { document: cur, history, historyIndex, selectedIds, activeLayerId } = get();
    if (historyIndex < history.length - 1) {
      const newIdx = historyIndex + 1;
      const raw = history[newIdx];
      const nextDoc =
        raw.gridSize === cur.gridSize && raw.snapToGrid === cur.snapToGrid
          ? raw
          : { ...raw, gridSize: cur.gridSize, snapToGrid: cur.snapToGrid };
      const nextHistory =
        nextDoc !== raw ? history.map((h, i) => (i === newIdx ? nextDoc : h)) : history;
      set({
        document: nextDoc,
        history: nextHistory,
        historyIndex: newIdx,
        selectedIds: selectionAfterStep(cur, nextDoc, selectedIds),
        activeLayerId: activeLayerAfterStep(cur, nextDoc, activeLayerId),
      });
    }
  },
}));

/**
 * What is selected after an undo or redo. Undo used to clear the selection,
 * so taking back an accidental nudge left you hunting for the thing you were
 * working on. Select what the step actually changed — the elements that came
 * back or moved — so you can see what undo did and carry on from there; a
 * step that touched no element (a layer, the stock) keeps the selection,
 * minus anything the step removed. Edits replace an element object and leave
 * the rest shared, so identity is an exact test for "changed".
 */
function selectionAfterStep(from: EtchDocument, to: EtchDocument, selectedIds: string[]): string[] {
  const before = new Map(from.elements.map((el) => [el.id, el]));
  const changed = to.elements.filter((el) => before.get(el.id) !== el).map((el) => el.id);
  if (changed.length > 0) return changed;
  const present = new Set(to.elements.map((el) => el.id));
  return selectedIds.filter((id) => present.has(id));
}

/**
 * The layer new drawing goes onto after an undo or redo. Undoing an added
 * layer used to leave it active though it was gone, and everything drawn next
 * landed on a layer the document did not have — on the canvas, but out of the
 * G-code. A step that brings a layer back makes it active, for the same reason
 * `selectionAfterStep` selects what came back: deleting a layer is one click
 * with no confirmation, and undo is what makes that safe, so it should put the
 * sidebar back the way the click found it.
 */
function activeLayerAfterStep(from: EtchDocument, to: EtchDocument, activeLayerId: string): string {
  const before = new Set(from.layers.map((l) => l.id));
  const restored = to.layers.filter((l) => !before.has(l.id));
  if (restored.length === 1) return restored[0].id;
  if (to.layers.some((l) => l.id === activeLayerId)) return activeLayerId;
  return to.layers[0]?.id ?? activeLayerId;
}

// Exposed for the dev MCP bridge and for browser-driven testing.
if (typeof window !== 'undefined' && (import.meta.env.DEV || import.meta.env.MODE === 'test')) {
  (window as unknown as Record<string, unknown>).__ETCH_STORE__ = useStore;
}


/*
 * Cloud auto-save.
 *
 * The document is the one piece of state this app has never persisted anywhere:
 * presets are saved on purpose, but the drawing being worked on lives only in
 * memory, and a reload drops straight back to `defaultDoc`. This offers it to the
 * account after every change.
 *
 * Subscribing here rather than from a component: the document outlives any
 * particular view, and a `useEffect` somewhere would tie saving to whether that
 * view happened to be mounted.
 *
 * Nothing about this is load-bearing. `cloudAutosave` does nothing at all unless
 * the account is signed in and has Pro, every existing local save path is
 * untouched, and a failed write leaves the work exactly where it already was.
 */
/**
 * Keeps the open document carrying the tools its layers call for: a layer that
 * takes up a tool the document does not carry yet takes this rack's profile of
 * it, and one no layer uses any more is dropped. Registered before autosave, so
 * the copy saved is the one with its tools in it.
 */
let suppressAutosave = false;

useStore.subscribe((state, previous) => {
  if (state.document === previous.document) return;
  const tools = snapshotDocumentTools(state.document, state.cncTools);
  if (tools !== state.document.tools) {
    const prevDoc = state.document;
    const nextDoc = { ...prevDoc, tools };
    const nextHistory =
      state.history[state.historyIndex] === prevDoc
        ? state.history.map((h, i) => (i === state.historyIndex ? nextDoc : h))
        : state.history;
    useStore.setState({ document: nextDoc, history: nextHistory });
  }
});

useStore.subscribe((state, previous) => {
  if (suppressAutosave || state.document === previous.document) return;
  // The current document, not this notification's: the tools snapshot above
  // sets a newer one from inside the same change, and that is the one to save.
  const { document } = useStore.getState();
  cloudAutosave.schedule(document.name || 'Untitled', document);
});

/** Set from outside the store, which a running job's module imports. */
let machineJobRunning = () => false;
export function setMachineJobProbe(probe: () => boolean): void {
  machineJobRunning = probe;
}

presetSync.connect({
  held: readUserPresets,
  read: async (name) => readUserPresets()[name] ?? null,
  write: (name, data) => useStore.getState().mergeCloudPresets({ [name]: data as EtchDocument }, !machineJobRunning()) > 0,
  remove: (name) => {
    const presets = readUserPresets();
    if (!Object.hasOwn(presets, name)) return;
    delete presets[name];
    writeUserPresets(presets);
    forgetRecent(`user:${name}`);
    const state = useStore.getState();
    useStore.setState({ userPresetNames: Object.keys(presets).sort() });
    // Deleted on another machine: the job stays, as work nothing holds any more.
    if (state.activePreset === `user:${name}`) {
      useStore.setState({
        activePreset: '',
        tabs: state.tabs.map((t) => (t.activePreset === `user:${name}` ? { ...t, activePreset: '' } : t)),
      });
      markSheetUnsaved(useStore.getState());
    }
  },
  renamed: (data, name) => {
    const doc = data as EtchDocument;
    return doc.sheets?.length ? doc : { ...doc, name };
  },
  changed: () => {},
});

cloudAutosave.connectDocument(
  () => {
    const { open, others } = unsavedWork(useStore.getState());
    return open || others;
  },
  // Unsaved work from the last session comes back as it was left: unsaved, and
  // on the job it was an edit of. Autosave holds one sheet, so a job of several
  // is not taken for that job: a save would put the one sheet over all of them.
  (draft, name) => {
    const held = readUserPresets()[name];
    useStore.getState().openJob(draft as EtchDocument, held && !held.sheets?.length ? `user:${name}` : '');
    markSheetUnsaved(useStore.getState());
  }
);
