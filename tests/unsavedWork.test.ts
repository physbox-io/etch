import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { EtchDocument } from '../src/types/etch';
import type { SheetTab } from '../src/store/useStore';
import {
  markJobClean,
  markSheetClean,
  markSheetUnsaved,
  updateCleanRef,
  unsavedWork,
  guardUnsavedWork,
} from '../src/utils/unsavedWork';
import { cloudAutosave } from '../src/utils/cloudDocuments';

function makeDoc(id: string, name = 'Doc'): EtchDocument {
  return {
    id,
    name,
    width: 200,
    height: 150,
    gridSize: 10,
    snapToGrid: false,
    units: 'mm',
    origin: 'top-left',
    machine: 'laser',
    layers: [],
    elements: [],
    selectedIds: [],
  };
}

function makeTab(id: string, document: EtchDocument): SheetTab {
  return {
    id,
    document,
    history: [document],
    historyIndex: 0,
    activeLayerId: '',
    selectedIds: [],
    activePreset: '',
  };
}

describe('unsavedWork', () => {
  it('reports clean right after markJobClean and dirty after editing the open sheet', () => {
    const doc1 = makeDoc('d1');
    const state = {
      document: doc1,
      tabs: [makeTab('t1', doc1)],
      activeTabId: 't1',
    };
    markJobClean(state);
    expect(unsavedWork(state)).toEqual({ open: false, others: false });

    const edited = { ...doc1, name: 'Edited' };
    expect(unsavedWork({ ...state, document: edited })).toEqual({ open: true, others: false });

    // Undo restores the original document reference -> clean again.
    expect(unsavedWork({ ...state, document: doc1 })).toEqual({ open: false, others: false });
  });

  it('ignores non-drawing metadata changes (tools, gridSize, snapToGrid)', () => {
    const doc1 = makeDoc('d1');
    const state = {
      document: doc1,
      tabs: [makeTab('t1', doc1)],
      activeTabId: 't1',
    };
    markJobClean(state);

    const restamped: EtchDocument = {
      ...doc1,
      tools: [],
      gridSize: 5,
      snapToGrid: true,
    };
    expect(unsavedWork({ ...state, document: restamped })).toEqual({ open: false, others: false });
  });

  it('advances the clean ref via updateCleanRef only when the sheet was clean', () => {
    const doc1 = makeDoc('d1');
    const state = {
      document: doc1,
      tabs: [makeTab('t1', doc1)],
      activeTabId: 't1',
    };
    markJobClean(state);

    // Cache-only update (e.g. background vectorizeText) keeps an untouched sheet clean.
    const vectorized = { ...doc1, elements: [] };
    updateCleanRef('t1', doc1, vectorized);
    expect(unsavedWork({ ...state, document: vectorized })).toEqual({ open: false, others: false });

    // If the user edited the sheet first, updateCleanRef must NOT hide the edit.
    const userEdit = { ...vectorized, name: 'User Edit' };
    const afterVectorize = { ...userEdit, elements: [] };
    updateCleanRef('t1', userEdit, afterVectorize);
    expect(unsavedWork({ ...state, document: afterVectorize })).toEqual({
      open: true,
      others: false,
    });
  });

  it('tracks multi-sheet edits, added tabs, closed tabs, markSheetClean, and markSheetUnsaved', () => {
    const doc1 = makeDoc('d1', 'Sheet 1');
    const doc2 = makeDoc('d2', 'Sheet 2');
    const base = {
      document: doc1,
      tabs: [makeTab('t1', doc1), makeTab('t2', doc2)],
      activeTabId: 't1',
    };
    markJobClean(base);
    expect(unsavedWork(base)).toEqual({ open: false, others: false });

    // Editing the parked sheet marks `others: true`.
    const doc2Edited = { ...doc2, name: 'Sheet 2 Edited' };
    const withEditedOther = {
      ...base,
      tabs: [makeTab('t1', doc1), makeTab('t2', doc2Edited)],
    };
    expect(unsavedWork(withEditedOther)).toEqual({ open: false, others: true });

    // Adding a tab marks `others: true`.
    const doc3 = makeDoc('d3', 'Sheet 3');
    expect(
      unsavedWork({
        ...base,
        tabs: [...base.tabs, makeTab('t3', doc3)],
      })
    ).toEqual({ open: false, others: true });

    // Closing a tab marks `others: true`.
    expect(unsavedWork({ ...base, tabs: [makeTab('t1', doc1)] })).toEqual({
      open: false,
      others: true,
    });

    // markSheetClean cleans only the active sheet, leaving `others` dirty.
    const doc1Edited = { ...doc1, name: 'Sheet 1 Edited' };
    const bothDirty = {
      document: doc1Edited,
      tabs: [makeTab('t1', doc1Edited), makeTab('t2', doc2Edited)],
      activeTabId: 't1',
    };
    expect(unsavedWork(bothDirty)).toEqual({ open: true, others: true });
    markSheetClean(bothDirty);
    expect(unsavedWork(bothDirty)).toEqual({ open: false, others: true });

    // markSheetUnsaved marks the active sheet unsaved again.
    markSheetUnsaved(bothDirty);
    expect(unsavedWork(bothDirty)).toEqual({ open: true, others: true });
  });

  describe('guardUnsavedWork beforeunload guard', () => {
    const listeners: EventListenerOrEventListenerObject[] = [];
    let addSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      listeners.length = 0;
      const origAdd = window.addEventListener.bind(window);
      addSpy = vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, opts) => {
        if (type === 'beforeunload') listeners.push(listener);
        return origAdd(type, listener, opts);
      });
    });

    afterEach(() => {
      for (const l of listeners) {
        window.removeEventListener('beforeunload', l);
      }
      addSpy.mockRestore();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    it('prevents unload when dirty unless cloudAutosave holds the only change', () => {
      vi.stubEnv('DEV', false);
      const doc1 = makeDoc('d1');
      const doc2 = makeDoc('d2');
      let current = {
        document: doc1,
        tabs: [makeTab('t1', doc1), makeTab('t2', doc2)],
        activeTabId: 't1',
      };

      const holdsSpy = vi.spyOn(cloudAutosave, 'holdsLatest').mockReturnValue(false);
      guardUnsavedWork(() => current);
      expect(listeners).toHaveLength(1);

      const fire = () => {
        const ev = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
        window.dispatchEvent(ev);
        return ev.defaultPrevented;
      };

      // Clean -> does not block unload.
      expect(fire()).toBe(false);

      // Active sheet dirty, autosave not holding latest -> blocks unload.
      current = { ...current, document: { ...doc1, name: 'Dirty' } };
      expect(fire()).toBe(true);

      // Active sheet dirty, autosave holds latest, no other sheets dirty -> allows unload.
      holdsSpy.mockReturnValue(true);
      expect(fire()).toBe(false);

      // Another sheet dirty -> blocks unload even when autosave holds the active sheet.
      current = {
        ...current,
        tabs: [makeTab('t1', current.document), makeTab('t2', { ...doc2, name: 'Other Dirty' })],
      };
      expect(fire()).toBe(true);
    });
  });
});
