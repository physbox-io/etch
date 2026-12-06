import React, { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { useStore, jobDocument } from '../store/useStore';
import { useShallow } from 'zustand/react/shallow';
import { useSuiteDarkMode } from '@physbox-io/ui';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { PRESET_ETCHINGS } from '../presets/presetEtchings';
import { exportToSVGString } from '../utils/svgParser';
import { importSVG, fitToBed, nameFromImport, type SvgImportResult } from '../utils/svgImporter';
import { importDXF } from '../utils/dxfImport';
import { analyseSheetedSvg, resolveSheetedSvg, splitIntoSheets } from '../utils/sheetedSvg';
import { exportToDXFString, dxfFilename } from '../utils/dxfExport';
import { readSvgHandoff, placeUnscaled, handoffReplacesSheet, type SheetDrawing, type SvgHandoff } from '../utils/svgHandoff';
import { cutTopologyProblems } from '../utils/cutTopology';
import {
  buildShareLink,
  readShareLink,
  clearShareFragment,
  buildAccountShareLink,
  canShareViaAccount,
  shareTokenInUrl,
  readAccountShareLink,
  clearShareToken,
  ShareTooLargeError,
  type ShareLink,
} from '../utils/shareLink';
import { revokeShare, isProRequired } from '../utils/apiClient';
import { UserProfileButton, SIGN_IN_REQUESTED_EVENT, SIGNED_IN_EVENT } from './UserProfileButton';
import { AgentMachineBanner } from './AgentMachineBanner';
import { DocumentBrowser } from './files/DocumentBrowser';
import { firstBrowserTab } from '../utils/recentDocuments';
import { materialCatalog } from '../utils/materials';
import { downloadBlob } from '../utils/download';
import { downloadJobFile } from '../utils/jobFile';
import type { EtchDocument } from '../types/etch';
import {
  Scissors,
  Sparkles,
  Download,
  Upload,
  Hammer,
  RotateCcw,
  RotateCw,
  Sun,
  Moon,
  Save,
  Trash2,
  FileJson,
  FolderInput,
  Info,
  Settings,
  PanelRight,
  Share2,
  Copy,
  Check,
  FolderOpen,
  ChevronDown,
} from 'lucide-react';

const GithubIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor">
    <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
  </svg>
);

export const TopNavbar: React.FC = () => {
  const [darkMode, toggleDarkMode] = useSuiteDarkMode('etch_dark_mode');
  const {
    setDocument,
    openJob,
    isAiPanelOpen,
    toggleAiPanel,
    toggleGCodeModal,
    toggleSettings,
    isSettingsOpen,
    undo,
    redo,
    canUndo,
    canRedo,
    activePreset,
    userPresetNames,
    saveUserPresetByName,
    deleteUserPreset,
    openDocs,
    openDocumentBrowser,
    isPropertiesOpen,
    setPropertiesOpen,
  } = useStore(
    useShallow((s) => ({
      setDocument: s.setDocument,
      openJob: s.openJob,
      isAiPanelOpen: s.isAiPanelOpen,
      toggleAiPanel: s.toggleAiPanel,
      toggleGCodeModal: s.toggleGCodeModal,
      toggleSettings: s.toggleSettings,
      isSettingsOpen: s.isSettingsOpen,
      undo: s.undo,
      redo: s.redo,
      canUndo: s.historyIndex > 0,
      canRedo: s.historyIndex < s.history.length - 1,
      activePreset: s.activePreset,
      userPresetNames: s.userPresetNames,
      saveUserPresetByName: s.saveUserPresetByName,
      deleteUserPreset: s.deleteUserPreset,
      openDocs: s.openDocs,
      openDocumentBrowser: s.openDocumentBrowser,
      isPropertiesOpen: s.isPropertiesOpen,
      setPropertiesOpen: s.setPropertiesOpen,
    })),
  );

  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const saveModalRef = useRef<HTMLDivElement | null>(null);
  useDialogA11y(saveModalRef, isSaveModalOpen, () => setIsSaveModalOpen(false));
  /** The JSON file picker, which the document browser's "Open file…" also opens. */
  const jsonInputRef = React.useRef<HTMLInputElement | null>(null);
  const [presetNameInput, setPresetNameInput] = useState('');
  /**
   * What the last import or export did, and what it could not do.
   *
   * Carries its own headline because an export has things to report too — a
   * shaded photograph cannot go into a DXF — and a panel that can only say
   * "Imported N shapes" would have left those unsaid.
   */
  const [importReport, setImportReport] = useState<{
    headline: string;
    notes: string[];
  } | null>(null);
  const [share, setShare] = useState<ShareLink | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [shareTooBig, setShareTooBig] = useState<ShareTooLargeError | null>(null);
  const [shareBusy, setShareBusy] = useState(false);

  const isUserPreset = activePreset.startsWith('user:');
  const userPresetName = isUserPreset ? activePreset.slice('user:'.length) : '';

  // The open document's name, on the button that opens the document browser.
  const activePresetLabel = (() => {
    if (isUserPreset) return `💾 ${userPresetName}`;
    const preset = PRESET_ETCHINGS.find((p) => p.id === activePreset);
    return preset ? preset.name : '✏️ Modified design';
  })();

  /*
   * Save: overwrite the open user document. Save As / first save: ask for a name.
   *
   * A save covers every sheet of the job, so this is the same call from any tab.
   * The error is shown rather than logged: the way saving fails in real use is
   * the browser refusing a few megabytes of shaded photograph, and it does that
   * silently — an operator who is told nothing believes the job is safe.
   */
  const reportSave = (error: string | null) => {
    if (error) alert(error);
  };

  const handleSave = () => {
    if (isUserPreset) reportSave(saveUserPresetByName(userPresetName));
    else handleSaveAs();
  };

  const handleSaveAs = () => {
    setPresetNameInput(isUserPreset ? userPresetName : useStore.getState().document.name || '');
    setIsSaveModalOpen(true);
  };

  const handleConfirmSave = () => {
    const error = saveUserPresetByName(presetNameInput);
    if (error) {
      alert(error);
      return;
    }
    setIsSaveModalOpen(false);
    setPresetNameInput('');
  };

  const handleDelete = () => {
    if (!isUserPreset) return;
    if (window.confirm(`Are you sure you want to delete the saved design "${userPresetName}"?`)) {
      deleteUserPreset(userPresetName);
    }
  };

  const handleExportJson = () => {
    try {
      downloadJobFile();
    } catch (e) {
      console.error('Failed to export JSON', e);
      alert('Failed to export JSON');
    }
  };

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // No clipboard on an insecure origin, and none in some embedded views.
      // The link is in a selectable field beside this for exactly that case.
      setCopied(false);
    }
  };

  /**
   * Copies a link that opens this job in someone else's browser.
   *
   * The job, not the sheet on screen: `jobDocument` is the same packer the save
   * and the JSON export use, so a link, a file and a saved document all carry
   * the same thing. Nothing is uploaded — the document is inside the link —
   * which is why there is no account, no expiry and nothing to take down.
   *
   * Copied as it is built rather than merely displayed: the reason anyone
   * presses this is to paste it somewhere, and a panel that shows twenty
   * kilobytes of base64 and invites you to select it by hand is not a share
   * button.
   */
  const handleShare = async () => {
    setShareError(null);
    setShareTooBig(null);
    setCopied(false);
    try {
      const link = await buildShareLink(jobDocument(useStore.getState()));
      setShare(link);
      await copyLink(link.url);
    } catch (e) {
      setShare(null);
      /*
       * A job that will not fit in a link is the ordinary case for anything with
       * a photograph on it, not an error to apologise for — so it is kept apart
       * from a real failure. The panel turns it into the offer that actually
       * solves it: leave the job with an account and send a short link.
       */
      if (e instanceof ShareTooLargeError) setShareTooBig(e);
      else setShareError(e instanceof Error ? e.message : 'That job could not be made into a link.');
    }
  };

  /**
   * Leaves the job with the account and copies the short link for it.
   *
   * Offered only after the link-sized route has failed. It is the heavier
   * option — it needs an account, and it puts a copy of the job on a server —
   * and offering it first would make an account look required for something
   * that mostly is not.
   */
  const handleAccountShare = async () => {
    setShareError(null);
    setShareBusy(true);
    try {
      const link = await buildAccountShareLink(jobDocument(useStore.getState()));
      setShareTooBig(null);
      setShare(link);
      await copyLink(link.url);
    } catch (e) {
      // A free account is expected to work here; sharing is deliberately not a
      // Pro route. If that ever changes server-side, name it rather than
      // showing a bare 403.
      setShareError(
        isProRequired(e)
          ? 'Sharing from your account needs PhysBox Pro.'
          : e instanceof Error
            ? e.message
            : 'That job could not be shared from your account.'
      );
    } finally {
      setShareBusy(false);
    }
  };

  /*
   * Signing in was the answer to "this job is too big for a link", so the share
   * is finished off rather than leaving the panel sitting there with the same
   * button on it — the person already said what they wanted.
   */
  useEffect(() => {
    const done = (e: Event) => {
      if ((e as CustomEvent<{ reason?: string }>).detail?.reason !== 'share') return;
      void handleAccountShare();
    };
    window.addEventListener(SIGNED_IN_EVENT, done);
    return () => window.removeEventListener(SIGNED_IN_EVENT, done);
    // `handleAccountShare` is rebuilt every render and reads the store at call
    // time, so re-subscribing on it would churn the listener for nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Turns off a link that points at the account. A link with the job inside it cannot be recalled. */
  const handleStopSharing = async (token: string) => {
    setShareBusy(true);
    const ok = await revokeShare(token);
    setShareBusy(false);
    if (!ok) {
      setShareError('That link could not be turned off. Try again in a moment.');
      return;
    }
    setShare(null);
    setCopied(false);
  };

  /** The OS share sheet, where there is one — the route to a message or a post. */
  const shareToSystem = async (link: ShareLink) => {
    try {
      await navigator.share({ title: useStore.getState().document.name || 'Etch design', url: link.url });
    } catch {
      // Cancelled, or refused for a URL this long. The copy is already made.
    }
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const parsed = JSON.parse(evt.target?.result as string) as EtchDocument;
        if (!parsed || !Array.isArray(parsed.elements) || !Array.isArray(parsed.layers)) {
          throw new Error('Not an Etch design');
        }
        // openJob, so a file exported from a job of four sheets opens as four.
        openJob(parsed);
      } catch (err) {
        console.error('Failed to import JSON', err);
        alert('That file is not a valid Etch design.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const saveHandlersRef = useRef({ handleSave, handleSaveAs, openDocumentBrowser, userPresetNames });
  React.useEffect(() => {
    saveHandlersRef.current = { handleSave, handleSaveAs, openDocumentBrowser, userPresetNames };
  });

  // Ctrl/Cmd+S saves, Ctrl/Cmd+Shift+S saves as. Ctrl/Cmd+O opens the document
  // browser, rather than the browser's own "Open file", which would load a file
  // as a page and leave the app.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (window.document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (e.shiftKey) saveHandlersRef.current.handleSaveAs();
        else saveHandlersRef.current.handleSave();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        saveHandlersRef.current.openDocumentBrowser(
          firstBrowserTab(saveHandlersRef.current.userPresetNames.length > 0),
        );
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleExportSvg = () => {
    const doc = useStore.getState().document;
    const svgStr = exportToSVGString(doc);
    const blob = new Blob([svgStr], { type: 'image/svg+xml' });
    // Imported documents are not guaranteed to carry a name, and exporting one
    // used to throw rather than fall back.
    downloadBlob(blob, `${(doc.name || 'etch_design').toLowerCase().replace(/\s+/g, '_')}.svg`);
  };

  /**
   * Merges an imported SVG into the document and reports what happened.
   *
   * Shared by the file picker and by artwork handed over in the URL. The two
   * differ only in whether the artwork may be resized to fit the bed: a
   * drawing may, a part whose size is the point may not.
   */
  const applyImportedVector = (
    result: SvgImportResult,
    opts: { mayScale: boolean; handoff?: SvgHandoff; replace?: boolean; fileStem?: string }
  ) => {
    const doc = useStore.getState().document;
    const fileName = nameFromImport(doc, opts.fileStem);
    const placed = opts.mayScale
      ? fitToBed(result.elements, result.bounds, doc.width, doc.height)
      : placeUnscaled(result.elements, result.bounds, doc.width, doc.height);

    if (placed.elements.length === 0) {
      setImportReport({
        headline: 'Nothing could be imported',
        notes: result.warnings.length ? result.warnings : ['That file held no cuttable geometry.'],
      });
      return;
    }

    const notes = [...result.warnings];
    if (placed.note) notes.push(placed.note);

    // What the sender says the stock is. Checked against the catalogue rather
    // than trusted: an id from a newer sibling app would otherwise be written
    // into the document and derive nothing.
    const material = opts.handoff?.material;
    const known = material ? materialCatalog().find((m) => m.id === material) : undefined;
    if (material && !known) {
      notes.push(`Ignored an unknown material "${material}" — set the stock yourself before cutting.`);
    }
    const stock = {
      ...(known ? { material: known.id } : {}),
      ...(opts.handoff?.thicknessMm ? { stockThickness: opts.handoff.thicknessMm } : {}),
      ...(opts.handoff?.machine ? { machine: opts.handoff.machine } : {}),
    };
    if (known) {
      notes.push(
        `Stock set to ${known.name}` +
          (opts.handoff?.thicknessMm ? ` at ${opts.handoff.thicknessMm}mm` : '') +
          ' — check it matches what is on the bed.'
      );
    }

    if (opts.replace) {
      setDocument({
        ...doc,
        ...stock,
        name: opts.handoff?.name || doc.name,
        layers: result.layers,
        elements: placed.elements,
        selectedIds: [],
      });
    } else {
      // Merge in the layers the file implied. Ids run svg_1, svg_2 … in every
      // import, so one already in the document is renamed rather than
      // skipped: skipped, this import's shapes landed on the last import's
      // layer, whatever its operation — a guide on a cut layer.
      const taken = new Set(doc.layers.map((l) => l.id));
      const renamed = new Map<string, string>();
      for (const l of result.layers) {
        if (!taken.has(l.id)) { taken.add(l.id); continue; }
        let n = 2;
        while (taken.has(`${l.id}_${n}`)) n++;
        renamed.set(l.id, `${l.id}_${n}`);
        taken.add(`${l.id}_${n}`);
      }
      const newLayers = result.layers.map((l) => ({ ...l, id: renamed.get(l.id) ?? l.id }));
      const newElements = placed.elements.map((el) => ({ ...el, layerId: renamed.get(el.layerId) ?? el.layerId }));
      useStore.getState().appendImported({
        elements: newElements,
        layers: newLayers,
        stock,
        name: fileName || undefined,
      });
    }
    const after = useStore.getState().document;
    for (const p of cutTopologyProblems(after.elements, after.layers)) notes.push(p.message);

    setImportReport({
      headline:
        `Imported ${placed.elements.length} shape${placed.elements.length === 1 ? '' : 's'}` +
        (result.bounds
          ? ` · ${result.bounds.width.toFixed(1)} × ${result.bounds.height.toFixed(1)} mm`
          : ''),
      notes,
    });
  };

  /**
   * Opens an SVG or a DXF, told apart by the extension.
   *
   * The two differ in one thing after parsing: whether the artwork may be
   * resized to fit the stock. A DXF comes from CAD and its dimensions are the
   * point — a bracket scaled to 95% to fit the bed is a bracket that no longer
   * fits the thing it was drawn for — so it is placed at true size and left
   * overhanging if it must be, with a note saying so.
   */
  const handleImportVector = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isDxf = /\.dxf$/i.test(file.name);
    const stem = file.name.replace(/\.[^.]+$/, '');
    const reader = new FileReader();
    reader.onload = (evt) => {
      const content = evt.target?.result as string;
      if (!content) return;
      if (!isDxf && openAsSheets(content, stem)) return;
      applyImportedVector(isDxf ? importDXF(content) : importSVG(content), { mayScale: !isDxf, fileStem: stem });
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  /**
   * Opens a stacked multi-sheet export as the strip of sheets it is.
   *
   * Returns true when it took the file. Asked rather than assumed, because it
   * replaces the whole job: a sheet strip cannot be merged into the open
   * document the way a single drawing can, so the choice belongs to whoever is
   * about to lose what is on screen. Saying no still imports the drawing the
   * ordinary way, which is what it did before.
   */
  const openAsSheets = (content: string, stem: string): boolean => {
    const stacked = analyseSheetedSvg(content);
    if (!stacked) return false;

    const { bands } = stacked;
    const ok = window.confirm(
      `That file holds ${bands.count} sheets` +
        (new Set(bands.bands.map((b) => `${b.width}x${b.height}`)).size === 1
          ? ` of ${bands.bands[0].width} × ${bands.bands[0].height} mm stock`
          : ` of assorted stock sizes`) +
        (bands.thicknessMm ? `, cut for ${bands.thicknessMm} mm material` : '') +
        `.\n\n` +
        `OK opens it as ${bands.count} sheets — this replaces everything currently open.\n` +
        `Cancel brings it in as one drawing on the sheet you are on, which will overhang the stock.`
    );
    if (!ok) return false;

    const doc = useStore.getState().document;
    const imported = importSVG(stacked.cleanedSvg);
    const split = splitIntoSheets(imported, bands, stem || 'Sheet', {
      gridSize: doc.gridSize,
      snapToGrid: doc.snapToGrid,
      origin: doc.origin,
      machine: doc.machine,
      material: doc.material,
    });
    openJob(split.document);

    const notes = [...imported.warnings];
    if (bands.thicknessMm) {
      notes.push(
        `Stock set to ${bands.thicknessMm} mm on every sheet — the thickness the joints were cut for. ` +
          `Check it matches what is on the bed.`
      );
    }
    if (split.strays) {
      notes.push(
        `${split.strays} shape${split.strays === 1 ? '' : 's'} sat outside every sheet frame and ` +
          `${split.strays === 1 ? 'was' : 'were'} put on the nearest one.`
      );
    }
    setImportReport({
      headline: `Opened ${bands.count} sheets · ${split.perSheet.join(' + ')} shapes`,
      notes,
    });
    return true;
  };

  const handleExportDxf = () => {
    const doc = useStore.getState().document;
    const { text, notes, count } = exportToDXFString(doc);
    downloadBlob(new Blob([text], { type: 'application/dxf' }), dxfFilename(doc));
    if (notes.length) {
      setImportReport({
        headline: `Exported ${count} shape${count === 1 ? '' : 's'} to DXF`,
        notes,
      });
    }
  };

  /**
   * Artwork handed over in the URL by a sibling app — a paste stencil from
   * Volt, say. Read once on mount; the fragment is cleared as it is read, so a
   * reload does not import it again.
   *
   * It arrives as a *document*, not as an addition to one. A stencil merged
   * into whatever happened to be open comes up on top of somebody's keychain,
   * sharing its layers and its material, and the first thing it does is derive
   * feeds for 6mm plywood. So the open document is replaced — but only ever
   * with a yes, because replacing resets the history and there is no undo back
   * across it. Saying no still gets the artwork, alongside what is already
   * there.
   *
   * Never scaled to the bed either way: what arrives this way has to match
   * something physical, and a stencil quietly resized to 95% lines up with
   * nothing while looking perfectly correct on screen.
   */
  /**
   * A whole job arriving by link — a link this app made, from the Share button.
   *
   * Separate from the stencil handoff below because what arrives is different:
   * a stencil is artwork that joins a document, a shared link *is* the
   * document, sheets and all. Opened through `openJob`, so a four-sheet job
   * arrives as four sheets rather than as its first one.
   *
   * Declinable, and the fragment stays in the URL until it is accepted: unlike
   * the handoff, there is nowhere to put a shared job alongside what is open,
   * so "no" has to mean "not now" rather than "throw it away".
   */
  /**
   * Opens a shared job, however the link carried it.
   *
   * Through `openJob`, so a job of four sheets arrives as four. The link is
   * taken out of the address bar only on a yes: unlike handed-over artwork
   * there is nowhere to put a shared job alongside what is open, so declining
   * has to mean "not now" rather than "thrown away".
   */
  const openSharedJob = (shared: EtchDocument): boolean => {
    const { document: open, tabs } = useStore.getState();
    const empty = tabs.length === 1 && open.elements.length === 0;
    const sheets = (shared.sheets?.length ?? 0) + 1;
    if (
      !empty &&
      !window.confirm(
        `Open "${shared.name || 'a shared design'}"` +
          (sheets > 1 ? ` (${sheets} sheets)` : '') +
          '?\n\n' +
          `This closes the ${tabs.length} sheet${tabs.length === 1 ? '' : 's'} you have open. ` +
          'Save them first if you want them back.\n' +
          'Cancel keeps them — the link stays in the address bar, so you can reload to open it later.'
      )
    ) {
      return false;
    }
    clearShareFragment();
    clearShareToken();
    openJob(shared);
    return true;
  };

  /**
   * A job arriving as a token — the account route, for jobs too big for a link.
   *
   * It lands the same way a fragment-shared job does, through `openSharedJob`,
   * so there is one way into a shared job rather than two that drift. The token
   * is taken out of the address bar only once it is open, so declining leaves
   * the link where it was.
   */
  useEffect(() => {
    const token = shareTokenInUrl();
    if (!token) return;
    readAccountShareLink(token)
      .then((shared) => openSharedJob(shared))
      .catch((err) => {
        clearShareToken();
        setImportReport({
          headline: 'That shared link could not be opened',
          notes: [err?.message || 'The link may have been turned off by the person who sent it.'],
        });
      });
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    readShareLink()
      .then((shared) => {
        if (!shared) return;
        openSharedJob(shared);
      })
      .catch((err) => {
        clearShareFragment();
        setImportReport({
          headline: 'Nothing could be opened',
          notes: [err?.message || 'That link could not be read.'],
        });
      });
    // Once, on mount: opening the job takes the fragment out of the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /*
   * Artwork sent from Mesh or Volt, on load and again whenever the sender
   * re-sends into this same tab (a fragment change, so no reload). A re-send
   * is usually the same part, revised: it replaces the sheet the last one
   * landed on if nobody has touched that sheet since, and goes onto a sheet of
   * its own otherwise. Nothing asks, and nothing drawn here is lost.
   */
  const applyImportedVectorRef = React.useRef(applyImportedVector);
  React.useLayoutEffect(() => {
    applyImportedVectorRef.current = applyImportedVector;
  });
  // The sheet's drawing (or strip of sheets) as the last handoff left it.
  const lastHandoff = React.useRef<SheetDrawing | null>(null);
  const lastHandoffStrip = React.useRef<SheetDrawing[] | null>(null);
  useEffect(() => {
    const take = () =>
      readSvgHandoff()
        .then((handoff) => {
          if (!handoff) return;
          const store = useStore.getState();
          const open = store.document;
          const stacked = resolveSheetedSvg(handoff.svg, handoff.sheets, handoff.thicknessMm);
          if (stacked) {
            const known = handoff.material
              ? materialCatalog().find((m) => m.id === handoff.material)
              : undefined;
            const imported = importSVG(stacked.cleanedSvg);
            const split = splitIntoSheets(imported, stacked.bands, handoff.name || 'Sheet', {
              gridSize: open.gridSize,
              snapToGrid: open.snapToGrid,
              origin: open.origin,
              machine: handoff.machine ?? open.machine,
              material: known ? known.id : open.material,
            });
            const stripUnedited =
              lastHandoffStrip.current !== null &&
              store.tabs.length === lastHandoffStrip.current.length &&
              store.tabs.every((t, idx) => {
                const d = t.id === store.activeTabId ? store.document : t.document;
                return handoffReplacesSheet(d, lastHandoffStrip.current![idx]);
              });
            const canReplaceJob =
              (store.tabs.length === 1 && handoffReplacesSheet(open, lastHandoff.current)) ||
              stripUnedited;
            if (canReplaceJob) {
              store.openJob(split.document);
              const next = useStore.getState();
              lastHandoffStrip.current = next.tabs.map((t) => {
                const d = t.id === next.activeTabId ? next.document : t.document;
                return { elements: d.elements, layers: d.layers };
              });
              lastHandoff.current = { elements: next.document.elements, layers: next.document.layers };
            } else {
              const allDocs = [split.document, ...(split.document.sheets ?? [])];
              let firstId: string | null = null;
              for (const sheetDoc of allDocs) {
                const tabId = useStore.getState().newTab();
                if (!firstId) firstId = tabId;
                useStore.getState().setDocument({
                  ...sheetDoc,
                  id: tabId,
                  sheets: undefined,
                  sheetIndex: undefined,
                });
              }
              if (firstId) useStore.getState().switchTab(firstId);
              const now = useStore.getState().document;
              lastHandoff.current = { elements: now.elements, layers: now.layers };
              lastHandoffStrip.current = null;
            }
            const notes = [...imported.warnings];
            if (handoff.material && !known) {
              notes.push(`Ignored an unknown material "${handoff.material}" — set the stock yourself before cutting.`);
            }
            if (known) {
              notes.push(
                `Stock set to ${known.name}` +
                  (stacked.bands.thicknessMm ? ` at ${stacked.bands.thicknessMm}mm` : '') +
                  ' — check it matches what is on the bed.'
              );
            } else if (stacked.bands.thicknessMm) {
              notes.push(
                `Stock set to ${stacked.bands.thicknessMm} mm on every sheet — check it matches what is on the bed.`
              );
            }
            if (split.strays) {
              notes.push(
                `${split.strays} shape${split.strays === 1 ? '' : 's'} sat outside every sheet frame and ` +
                  `${split.strays === 1 ? 'was' : 'were'} put on the nearest one.`
              );
            }
            setImportReport({
              headline: `Opened ${stacked.bands.count} sheets · ${split.perSheet.join(' + ')} shapes`,
              notes,
            });
            return;
          }
          lastHandoffStrip.current = null;
          if (!handoffReplacesSheet(open, lastHandoff.current)) store.newTab();
          applyImportedVectorRef.current(importSVG(handoff.svg), { mayScale: false, handoff, replace: true });
          const now = useStore.getState().document;
          lastHandoff.current = { elements: now.elements, layers: now.layers };
        })
        .catch((err) => {
          setImportReport({
            headline: 'Nothing could be opened',
            notes: [err?.message || 'That link could not be read.'],
          });
        });
    void take();
    window.addEventListener('hashchange', take);
    return () => window.removeEventListener('hashchange', take);
  }, []);

  return (
    <header className="h-14 shrink-0 w-full bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-4 flex items-center justify-between z-30 select-none transition-colors max-lg:h-auto max-lg:flex-wrap max-lg:justify-start max-lg:px-2 max-lg:py-1.5 max-lg:gap-x-2 max-lg:gap-y-1.5">
      {/* Brand & Logo + Document Picker */}
      <div className="flex items-center gap-3 min-w-0 max-lg:flex-1">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 shrink-0 rounded-lg bg-gradient-to-br from-red-500 via-amber-500 to-cyan-500 flex items-center justify-center shadow-md">
            <Scissors className="w-5 h-5 text-white" />
          </div>
          {/* The mark alone identifies the app visually on a phone; keep the
              heading accessible to screen readers below `md`. */}
          <div className="sr-only md:not-sr-only">
            <div className="flex items-center gap-2">
              <h1 className="text-base font-extrabold tracking-tight text-slate-900 dark:text-white font-sans">
                PhysBox: <span className="text-red-500 dark:text-red-400 font-normal">Etch</span>
              </h1>
              <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950/80 border border-red-200 dark:border-red-800/50 text-red-700 dark:text-red-300">
                2D Studio
              </span>
            </div>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">Laser Cut &amp; CNC Milling Studio</p>
          </div>
        </div>

        <div className="h-6 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block"></div>

        {/* Document Picker Pill */}
        <div data-tour="preset-picker" className="flex items-center min-w-0 max-lg:flex-1 bg-slate-100 dark:bg-slate-800/80 p-0.5 rounded-lg border border-slate-200/80 dark:border-slate-700/60 shadow-inner">
          {/* The open document's name, and the way to every other one. A button
              rather than the <select> it replaced: the select held templates,
              generators and saved documents in one list, and could not search. */}
          <button
            onClick={() => openDocumentBrowser(firstBrowserTab(userPresetNames.length > 0))}
            className="flex items-center gap-1.5 min-w-0 max-w-[16rem] max-lg:flex-1 max-lg:max-w-none px-2 py-1 rounded-md text-xs font-medium text-slate-700 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            title="Open a design, an example or a generator (Ctrl+O)"
            aria-label="Open design"
          >
            <FolderOpen className="w-3.5 h-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
            <span className="truncate flex-1 text-left">{activePresetLabel}</span>
            <ChevronDown className="w-3 h-3 shrink-0 text-slate-400" />
          </button>

          {isUserPreset && (
            <>
              <button
                type="button"
                onClick={handleSave}
                aria-label={`Update design "${userPresetName}"`}
                className="flex items-center justify-center p-1 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                title={`Update design "${userPresetName}" (Ctrl+S)`}
              >
                <Save className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleDelete}
                aria-label={`Delete saved design "${userPresetName}"`}
                className="flex items-center justify-center p-1 rounded-md text-red-500 hover:bg-red-50 dark:hover:bg-red-950/50 transition-colors cursor-pointer"
                title={`Delete saved design "${userPresetName}"`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Properties inspector — a permanent column at `lg`, a drawer below it.
          A direct child of the header rather than part of the cluster below, so
          that when the bar wraps it stays on the first row, opposite the preset
          name it acts on. */}
      <button
        type="button"
        data-tour="right-layers-toggle"
        onClick={() => setPropertiesOpen(!isPropertiesOpen)}
        aria-expanded={isPropertiesOpen}
        aria-label="Properties & Layers"
        className="lg:hidden shrink-0 flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 cursor-pointer"
        title="Properties & Layers"
      >
        <PanelRight className="w-4 h-4" />
      </button>

      {/*
        Center/Right: Machine Toolbar & Files.

        Below `lg` this takes a row of its own and wraps within it, rather than
        dropping buttons. Everything in here is either a file operation or a
        machine control, and deciding on the operator's behalf that they will
        not want to export G-code on a phone is how a mobile layout ends up
        being a demo of the app rather than the app.
      */}
      <div className="flex items-center gap-2 md:gap-3 min-w-0 max-lg:w-full max-lg:flex-wrap max-lg:justify-between max-lg:gap-y-1.5">
        {/* Make: the same control, in the same place, in every PhysBox app. */}
        <div data-tour="make-btn" className="flex items-center max-lg:shrink-0 bg-slate-100 dark:bg-slate-800/80 p-0.5 rounded-lg border border-slate-200/80 dark:border-slate-700/60 shadow-inner">
          <button
            type="button"
            onClick={toggleGCodeModal}
            aria-label="Make — preview toolpath and cut"
            className="flex items-center justify-center gap-1.5 px-3 py-1 rounded-md font-semibold text-xs hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-100 transition-all cursor-pointer"
            title="Preview the toolpath and cut this design"
          >
            <Hammer className="w-3 h-3 text-amber-500 dark:text-amber-400" />
            <span className="hidden md:inline">Make</span>
          </button>
        </div>

        {/* Files & Actions Segmented Group */}
        <div className="flex items-center max-md:flex-1 max-md:min-w-0 max-md:overflow-x-auto max-md:[scrollbar-width:none] max-md:[&::-webkit-scrollbar]:hidden [&>*]:shrink-0 bg-slate-100 dark:bg-slate-800/80 p-0.5 rounded-lg border border-slate-200/80 dark:border-slate-700/60 shadow-inner">
          {/* Always Save As: the disk icon beside the document name above is the one
              that overwrites the selected document in place with no prompt. */}
          <button
            type="button"
            onClick={handleSaveAs}
            aria-label="Save As"
            className="flex items-center justify-center p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
            title="Save As… (Ctrl+Shift+S)"
          >
            <Save className="w-3.5 h-3.5" />
          </button>

          <label
            className="flex items-center justify-center p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-cyan-600 dark:text-cyan-400 focus-within:ring-2 focus-within:ring-cyan-500 transition-colors cursor-pointer"
            title="Import vector artwork (.svg, .dxf)"
          >
            <Upload className="w-3.5 h-3.5" />
            <input
              type="file"
              accept=".svg,.dxf"
              aria-label="Import vector artwork (.svg, .dxf)"
              onChange={handleImportVector}
              className="sr-only"
            />
          </label>

          <label
            className="flex items-center justify-center p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-indigo-600 dark:text-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500 transition-colors cursor-pointer"
            title="Open Etch design (.json)"
          >
            <FolderInput className="w-3.5 h-3.5" />
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Open Etch design (.json)"
              onChange={handleImportJson}
              className="sr-only"
            />
          </label>

          <button
            type="button"
            onClick={handleExportJson}
            aria-label="Export JSON"
            className="flex items-center justify-center p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-indigo-600 dark:text-indigo-400 transition-colors cursor-pointer"
            title="Export JSON (.json)"
          >
            <FileJson className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleExportSvg}
            aria-label="Export SVG"
            className="flex items-center justify-center p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-emerald-600 dark:text-emerald-400 transition-colors cursor-pointer"
            title="SVG"
          >
            <Download className="w-3.5 h-3.5" />
          </button>

          {/* DXF out, for the drawing going back to CAD or on to whoever is
              cutting it. Lettered rather than another download arrow: three
              identical icons in a row say nothing about which is which. */}
          <button
            type="button"
            onClick={handleExportDxf}
            aria-label="Export DXF"
            className="flex items-center justify-center px-1 py-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-emerald-600 dark:text-emerald-400 transition-colors cursor-pointer text-[10px] font-bold tracking-tight"
            title="Export DXF — the drawing, for CAD"
          >
            DXF
          </button>

          {/* Share: a link with the job inside it. Next to the exports because
              it is one — the same job as the JSON file, addressed to a browser
              instead of a disk. */}
          <button
            type="button"
            onClick={handleShare}
            aria-label="Copy share link"
            className="flex items-center justify-center p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-sky-600 dark:text-sky-400 transition-colors cursor-pointer"
            title="Copy a share link — the whole job travels inside it"
          >
            <Share2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={undo}
            disabled={!canUndo}
            aria-label="Undo"
            className="flex items-center justify-center p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer"
            title="Undo (Ctrl+Z)"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={redo}
            disabled={!canRedo}
            aria-label="Redo"
            className="flex items-center justify-center p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer"
            title="Redo (Ctrl+Y or Ctrl+Shift+Z)"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right Utilities (Dark Mode, Docs, Settings, Copilot, User Profile, GitHub) matching ~/physics */}
        <div className="flex flex-wrap items-center justify-end gap-1.5 max-sm:gap-1 max-w-full">
          {/* Dark Mode Toggle */}
          <button
            type="button"
            onClick={toggleDarkMode}
            aria-label={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            className="flex items-center justify-center max-lg:shrink-0 w-8 h-8 rounded-full border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shadow-xs"
            title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          >
            {darkMode ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-indigo-500 dark:text-indigo-400" />}
          </button>

          {/* Reference Guide (Docs) */}
          <button
            type="button"
            onClick={() => openDocs()}
            aria-label="Reference Guide"
            className="flex items-center justify-center max-lg:shrink-0 w-8 h-8 rounded-full border border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 transition-colors cursor-pointer shadow-xs"
            title="Reference Guide"
          >
            <Info className="w-4 h-4" />
          </button>

          {/* Settings */}
          <button
            type="button"
            onClick={toggleSettings}
            aria-expanded={isSettingsOpen}
            aria-label="Global Settings"
            className={`flex items-center justify-center max-lg:shrink-0 w-8 h-8 rounded-full border transition-colors cursor-pointer shadow-xs ${
              isSettingsOpen
                ? 'bg-blue-100 border-blue-400 text-blue-700 dark:bg-blue-950 dark:border-blue-700 dark:text-blue-400'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
            title="Global Settings"
          >
            <Settings className="w-4 h-4" />
          </button>

          {/* AI Copilot sidebar toggle */}
          <button
            type="button"
            onClick={toggleAiPanel}
            aria-expanded={isAiPanelOpen}
            aria-label="AI Copilot"
            className="flex items-center justify-center max-lg:shrink-0 w-8 h-8 rounded-full border border-purple-300 dark:border-purple-800 text-purple-600 dark:text-purple-300 bg-purple-100 dark:bg-purple-950/60 hover:bg-purple-200 dark:hover:bg-purple-900/80 transition-colors cursor-pointer shadow-xs"
            title="AI Copilot"
          >
            <Sparkles className="w-4 h-4 text-purple-600 dark:text-purple-300 animate-pulse" />
          </button>

          {/* User Account Profile & Cloud Sync */}
          {/* Whether Claude may move the machine — see AgentMachineBanner */}
          <AgentMachineBanner />

          <UserProfileButton />

          {/* GitHub Repository Link */}
          <a
            href="https://github.com/physbox-io/etch"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Physbox GitHub Repository"
            className="flex items-center justify-center max-lg:shrink-0 w-8 h-8 rounded-full border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shadow-xs"
            title="Physbox GitHub Repository"
          >
            <GithubIcon className="w-4 h-4" />
          </a>
        </div>
      </div>

      {/* Share link report. The link is in a selectable field as well as on the
          clipboard: clipboard writes are refused on an insecure origin and in
          some embedded views, and a share button that silently did nothing
          would be indistinguishable from one that worked.

          Portalled to the body, like the save modal below and for the same
          reason: this navbar is `backdrop-blur-md`, and a backdrop-filter makes
          the element a stacking context. Rendered in place, every z-index in
          here is a rank *within* the header's own z-30, so a note card at
          z-[45] sat on top of this panel no matter what number it carried —
          nothing about the panel's classes was wrong, the ancestor was. */}
      {(share || shareError || shareTooBig) &&
        ReactDOM.createPortal(
        <>
          <div
            className="lg:hidden fixed inset-0 z-40 bg-slate-950/40"
            onClick={() => {
              setShare(null);
              setShareError(null);
              setShareTooBig(null);
            }}
          />
          <div
            role="status"
            aria-live="polite"
            className="fixed top-16 right-4 max-lg:top-1/2 max-lg:right-1/2 max-lg:translate-x-1/2 max-lg:-translate-y-1/2 z-50 w-[28rem] max-w-[90vw] p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl text-xs"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="font-bold text-slate-800 dark:text-slate-100">
                {shareTooBig
                  ? 'This job is too big to put in a link'
                  : shareError
                    ? 'This job could not be shared as a link'
                    : copied
                      ? 'Link copied'
                      : 'Share link'}
              </p>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => {
                  setShare(null);
                  setShareError(null);
                  setShareTooBig(null);
                }}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-white font-bold cursor-pointer px-1"
                title="Dismiss"
              >
                ✕
              </button>
            </div>

          {shareError && (
            <p className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-400">{shareError}</p>
          )}

          {/* The offer, not an apology.

              A shaded photograph is around a hundred kilobytes of link on its
              own, and a job of six sheets with one on each is nowhere near
              fitting — so "too big" is the ordinary outcome for the jobs people
              most want to show somebody. The one thing that fixes it is an
              account, and this is the moment it is worth having one, so it is
              asked for here rather than left to be found behind the avatar in
              the corner. */}
          {shareTooBig && (
            <div className="mt-1.5 space-y-2">
              <p className="text-[11px] text-slate-600 dark:text-slate-300">{shareTooBig.message}</p>
              {canShareViaAccount() ? (
                <>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">
                    Your account can hold it instead, and the link becomes a short one.
                  </p>
                  <button
                    onClick={handleAccountShare}
                    disabled={shareBusy}
                    className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-semibold cursor-pointer transition-colors"
                  >
                    <Share2 className="w-3 h-3" />
                    {shareBusy ? 'Storing the job…' : 'Share from your account'}
                  </button>
                </>
              ) : (
                <>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">
                    Sign in and your account can hold the job instead — the link becomes a short one,
                    anyone can open it without an account, and you can turn it off later. It is free;
                    there is nothing to buy.
                  </p>
                  <button
                    onClick={() =>
                      window.dispatchEvent(
                        new CustomEvent(SIGN_IN_REQUESTED_EVENT, { detail: { reason: 'share' } })
                      )
                    }
                    className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white font-semibold cursor-pointer transition-colors"
                  >
                    Sign in to share this job
                  </button>
                </>
              )}
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Or export JSON and send the file.
              </p>
            </div>
          )}

          {share && (
            <>
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  readOnly
                  aria-label="Share URL"
                  value={share.url}
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 min-w-0 px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-mono text-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                />
                <button
                  onClick={() => copyLink(share.url)}
                  className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white font-semibold cursor-pointer transition-colors"
                  title="Copy link"
                >
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
                {share.travelsWell && typeof navigator !== 'undefined' && 'share' in navigator && (
                  <button
                    onClick={() => shareToSystem(share)}
                    className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold cursor-pointer transition-colors"
                    title="Send it to a message, a post or another app"
                  >
                    <Share2 className="w-3 h-3" />
                    Send
                  </button>
                )}
              </div>
              <ul className="mt-1.5 space-y-1 text-[11px] text-slate-500 dark:text-slate-400 list-disc list-inside">
                {share.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
              {/* Only for a link that points at the account. A link with the job
                  inside it is already out there and cannot be recalled;
                  offering to turn one off would be a lie. */}
              {share.token && (
                <button
                  onClick={() => handleStopSharing(share.token!)}
                  disabled={shareBusy}
                  className="mt-2 text-[11px] text-red-600 dark:text-red-400 hover:underline disabled:opacity-50 cursor-pointer"
                >
                  {shareBusy ? 'Turning it off…' : 'Stop sharing this link'}
                </button>
              )}
            </>
          )}
          </div>
        </>,
          window.document.body
        )}

      {/* SVG import report — unit assumptions and skipped content matter on a
          machine, so they are surfaced rather than swallowed. Portalled for the
          same reason as the share panel above: it carried the same z-index and
          was under the same note card. */}
      {importReport &&
        ReactDOM.createPortal(
        <>
          <div
            className="lg:hidden fixed inset-0 z-40 bg-slate-950/40"
            onClick={() => setImportReport(null)}
          />
          <div
            role="status"
            aria-live="polite"
            className="fixed top-16 left-1/2 -translate-x-1/2 max-lg:top-1/2 max-lg:-translate-y-1/2 z-50 w-[26rem] max-w-[90vw] p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl text-xs"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-bold text-slate-800 dark:text-slate-100">{importReport.headline}</p>
                {importReport.notes.length > 0 && (
                  <ul className="mt-1.5 space-y-1 text-[11px] text-amber-700 dark:text-amber-400 list-disc list-inside max-h-40 overflow-y-auto">
                    {importReport.notes.slice(0, 8).map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                    {importReport.notes.length > 8 && <li>…and {importReport.notes.length - 8} more</li>}
                  </ul>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => setImportReport(null)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-white font-bold cursor-pointer px-1"
                title="Dismiss"
              >
                ✕
              </button>
            </div>
          </div>
        </>,
          window.document.body
        )}

      {/*
        Save / Save As name modal.

        Portalled to the body, like the login modal in UserProfileButton, and
        for the same reason: this navbar is `backdrop-blur-md`, and a
        backdrop-filter makes an element the containing block for its
        `position: fixed` descendants. Rendered in place, `fixed inset-0`
        resolved against the 3.5rem header instead of the viewport, so
        `items-center` centred the dialog on the navbar and left its top half
        above the top of the window, out of reach. Nothing about the dialog's
        own classes was wrong — the ancestor was.
      */}
      <DocumentBrowser onOpenFile={() => jsonInputRef.current?.click()} />

      {isSaveModalOpen &&
        ReactDOM.createPortal(
        <div
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          onClick={() => setIsSaveModalOpen(false)}
        >
          <div
            ref={saveModalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-design-title"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-2xl max-w-md w-full p-6 flex flex-col gap-4"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-red-100 dark:bg-red-950/60 flex items-center justify-center text-red-600 dark:text-red-400">
                <Save className="w-5 h-5" />
              </div>
              <div>
                <h2 id="save-design-title" className="font-bold text-slate-800 dark:text-slate-100 text-base">Save Design</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Give your design a name to save it locally
                </p>
              </div>
            </div>
            <input
              autoFocus
              type="text"
              aria-label="Design name"
              placeholder="e.g. Workshop Sign v2"
              value={presetNameInput}
              onChange={(e) => setPresetNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleConfirmSave();
                if (e.key === 'Escape') setIsSaveModalOpen(false);
              }}
              className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-lg text-sm outline-none focus:ring-2 focus:ring-red-500"
            />
            {userPresetNames.includes(presetNameInput.trim()) && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                A design called “{presetNameInput.trim()}” already exists — saving will overwrite it.
              </p>
            )}
            <div className="flex justify-end gap-2 text-xs">
              <button
                onClick={() => setIsSaveModalOpen(false)}
                className="px-4 py-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmSave}
                disabled={!presetNameInput.trim()}
                className="px-4 py-2 font-semibold text-white bg-red-500 hover:bg-red-600 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
              >
                Save
              </button>
            </div>
          </div>
        </div>,
        // `window.document` deliberately: `document` in this file is the
        // EtchDocument destructured from the store, not the DOM one.
        window.document.body
      )}
    </header>
  );
};
