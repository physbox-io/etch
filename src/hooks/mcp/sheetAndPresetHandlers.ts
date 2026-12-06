import { useStore } from '../../store/useStore';
import { PRESET_ETCHINGS } from '../../presets/presetEtchings';
import { asNonEmptyString, asNumber, asString, registerAliases, type MCPHandler } from './types';

const listPresets: MCPHandler = (_msg, store) => ({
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
});

const loadPreset: MCPHandler = (msg, store) => {
  const presetId = asNonEmptyString(msg.presetId) ?? asNonEmptyString(msg.preset);
  if (!presetId) return { ok: false, error: 'preset is required' };

  // Through the store rather than setDocument directly: loadPreset clones
  // the template (so later edits are not edits of the preset itself) and
  // records which preset is active, and it is the one path that knows about
  // 'user:' saves.
  const known = presetId.startsWith('user:')
    ? store.userPresetNames.includes(presetId.slice('user:'.length))
    : PRESET_ETCHINGS.some((p) => p.id === presetId);
  if (!known) return { ok: false, error: `Preset '${presetId}' not found` };

  store.loadPreset(presetId);
  const loaded = useStore.getState().document;
  return { ok: true, loadedPreset: loaded.name, elementCount: loaded.elements.length };
};

const savePreset: MCPHandler = (msg, store) => {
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
};

const deletePreset: MCPHandler = (msg, store) => {
  const raw = String(msg.name || msg.preset || '').trim();
  if (!raw) return { ok: false, error: 'name is required' };
  // Accepts either form, since list and load both speak in 'user:' ids.
  const name = raw.startsWith('user:') ? raw.slice('user:'.length) : raw;
  if (!store.userPresetNames.includes(name)) {
    return { ok: false, error: `No saved preset named '${name}'` };
  }
  store.deleteUserPreset(name);
  return { ok: true, deleted: name, userPresets: useStore.getState().userPresetNames };
};

/*
 * The sheets of the job. One document is edited at a time — that has not
 * changed — but a layered piece is several, and an agent driving one
 * needs to know which it is on before it draws anything.
 */
const listSheets: MCPHandler = () => {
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
};

const selectSheet: MCPHandler = (msg, store) => {
  const state = useStore.getState();
  const sheetId = asString(msg.sheetId);
  const index = asNumber(msg.index);
  const id = sheetId !== undefined ? sheetId : index !== undefined ? state.tabs[index]?.id : undefined;
  if (!id || !state.tabs.some((t) => t.id === id)) {
    return { ok: false, error: `No such sheet. Open sheets: ${state.tabs.map((t) => t.id).join(', ')}` };
  }
  store.switchTab(id);
  const now = useStore.getState();
  return { ok: true, activeSheetId: now.activeTabId, name: now.document.name };
};

/*
 * Duplicate is the important half: sheet two of a layered piece is sheet
 * one with the middle changed, and rebuilding its frame and registration
 * holes from scratch is both work and a chance to get them a millimetre
 * out.
 */
const newSheet: MCPHandler = (msg, store) => {
  const id = msg.duplicate ? store.duplicateTab() : store.newTab();
  const name = asString(msg.name);
  if (name && name.trim()) {
    useStore.getState().renameTab(id, name);
  }
  const now = useStore.getState();
  return { ok: true, sheetId: id, name: now.document.name, sheets: now.tabs.length };
};

const closeSheet: MCPHandler = (msg, store) => {
  const state = useStore.getState();
  const id = asString(msg.sheetId) ?? state.activeTabId;
  if (!state.tabs.some((t) => t.id === id)) return { ok: false, error: `No sheet with id '${id}'` };
  if (state.tabs.length <= 1) {
    return { ok: false, error: 'This is the only sheet — there is always one open document.' };
  }
  store.closeTab(id);
  const now = useStore.getState();
  return { ok: true, activeSheetId: now.activeTabId, sheets: now.tabs.length };
};

export const sheetAndPresetHandlers = registerAliases([
  [['etch_list_presets', 'LIST_PRESETS'], listPresets],
  [['etch_load_preset', 'LOAD_PRESET'], loadPreset],
  [['etch_save_preset', 'SAVE_PRESET'], savePreset],
  [['etch_delete_preset', 'DELETE_PRESET'], deletePreset],
  [['etch_list_sheets', 'LIST_SHEETS'], listSheets],
  [['etch_select_sheet', 'SELECT_SHEET'], selectSheet],
  [['etch_new_sheet', 'NEW_SHEET'], newSheet],
  [['etch_close_sheet', 'CLOSE_SHEET'], closeSheet],
]);
