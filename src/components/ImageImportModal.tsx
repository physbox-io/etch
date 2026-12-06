import React, { useState, useEffect, useMemo, useRef } from 'react';
import { NumberInput } from '@physbox-io/ui';
import { useStore } from '../store/useStore';
import { useShallow } from 'zustand/react/shallow';
import {
  loadImageElement,
  processImageCanvas,
  DEFAULT_IMAGE_OPTIONS,
  DITHER_LABELS,
  type CutoutInfo,
  type DitherMode,
  type ImageProcessOptions,
} from '../utils/imageProcessor';
import { camWorker } from '../utils/camWorkerClient';
import { usePanZoom } from '../hooks/usePanZoom';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { ZoomControls } from './ZoomControls';
import { BusyToast } from './BusyToast';
import { DocsInfoButton } from './DocsModal';
import { planImageImport, resolveCutLayer } from '../utils/imageImport';
import { jobTools, machineKind } from '../utils/tooling';
import {
  X,
  Upload,
  Sparkles,
  Check,
  RefreshCw,
  Grid,
  AlignJustify,
  Image as ImageIcon,
  Sun,
  Scissors,
} from 'lucide-react';

export const ImageImportModal: React.FC = () => {
  const {
    isImageImportOpen,
    imageImportFile,
    closeImageImport,
    document: doc,
    activeLayerId,
    cncTools,
  } = useStore(
    useShallow((s) => ({
      isImageImportOpen: s.isImageImportOpen,
      imageImportFile: s.imageImportFile,
      closeImageImport: s.closeImageImport,
      document: s.document,
      activeLayerId: s.activeLayerId,
      cncTools: jobTools(s.document, s.cncTools),
    })),
  );

  const laserMode = machineKind(doc) === 'laser';

  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  /**
   * The traced geometry, kept as geometry.
   *
   * It used to be stroked straight into the preview canvas, which is a 300 px
   * bitmap — fine at the size the dialog shows it and useless the moment you
   * zoom in, because the thing you are zooming in to judge is whether the
   * outline follows the picture, and both would be equally blurred. Held here
   * and drawn as an SVG over the canvas, the outline stays sharp at any
   * magnification while the pixels underneath it go frankly blocky, which is
   * the honest rendering: those really are the pixels it was traced from.
   */
  const [overlay, setOverlay] = useState<{
    imgW: number;
    imgH: number;
    scaleX: number;
    scaleY: number;
    strokeD?: string;
    fillD?: string;
    /** The cut line around a cut-out subject, drawn in the cut layer's colour. */
    outlineD?: string;
  } | null>(null);

  /**
   * What the backdrop detector found on the last preview, so the dialog can
   * say "white, read off the edges" rather than leaving the operator to infer
   * it from a preview that may or may not have changed.
   */
  const [cutoutInfo, setCutoutInfo] = useState<CutoutInfo | null>(null);

  /** Zoom, so the simplification setting can be judged on actual detail. */
  const view = usePanZoom(16);
  /**
   * Destructured rather than used as `view.attachHost` at the call site: the
   * lint rule that guards against reading refs during render treats any object
   * a `ref` prop is taken from as a ref itself, and then flags every other
   * property of it read in the same element.
   */
  const { attachHost } = view;

  const [options, setOptions] = useState<ImageProcessOptions>(DEFAULT_IMAGE_OPTIONS);

  /**
   * Millimetres per traced pixel, so the simplification tolerance can be shown
   * as a distance on the material as well as a pixel count. The trace runs on
   * a copy downsampled to 300 px on its long side, so the source image's own
   * resolution past that point is not what the tolerance is measured against.
   */
  const mmPerPixel = useMemo(() => {
    if (!loadedImg) return 0;
    const w = loadedImg.naturalWidth || loadedImg.width || 0;
    const h = loadedImg.naturalHeight || loadedImg.height || 0;
    if (!w || !h) return 0;
    const scale = Math.min(1, 300 / Math.max(w, h));
    return Math.min(
      options.targetWidth / Math.max(1, Math.round(w * scale)),
      options.targetHeight / Math.max(1, Math.round(h * scale))
    );
  }, [loadedImg, options.targetWidth, options.targetHeight]);
  /*
   * The size fields keep the picture's proportions. It was a piece of state
   * with no control attached to it and no way to turn it off, which is a
   * setting in name only — a photograph stretched by typing one number into
   * one box is nobody's intent.
   */
  const lockAspect = true;
  const [aspectRatio, setAspectRatio] = useState<number>(1);
  const [targetLayerId, setTargetLayerId] = useState<string>(activeLayerId || doc.layers[0]?.id || 'cut');
  const wasOpen = useRef(false);

  /**
   * The layers a shaded image may land on, and the one it will.
   *
   * An image on a cut or etch layer is skipped by the planner, so the dialog
   * refuses to aim there rather than letting the import look like it worked.
   * The picked layer is honoured when it is a shade layer — a document may have
   * more than one — and otherwise the first one, or a new one.
   */
  const shadeLayers = doc.layers.filter((l) => l.operation === 'shade');
  const shadeTargetId =
    shadeLayers.find((l) => l.id === targetLayerId)?.id ?? shadeLayers[0]?.id ?? '';

  /** Where the cut-out outline will land — named in the dialog, not discovered afterwards. */
  const cutLayerForOutline = useMemo(() => resolveCutLayer(doc, cncTools), [doc, cncTools]);

  /**
   * Turning the cutout on moves the inside off a cut layer.
   *
   * The outline takes the cut; if the picture stays aimed at the cut layer as
   * well, the person's features are cut through and the outline releases a
   * lace. The first etch layer is what "the rest is etched" means, and the
   * dropdown is left for anyone who meant something else.
   */
  const setCutout = (on: boolean) => {
    setOptions({ ...options, cutout: on });
    if (on && options.mode !== 'shade') {
      const current = doc.layers.find((l) => l.id === targetLayerId);
      if (!current || current.operation === 'cut') {
        const etch = doc.layers.find((l) => l.operation === 'etch' || l.operation === 'fill');
        if (etch) setTargetLayerId(etch.id);
      }
    }
  };

  /** Sweeps the pitch slider is about to ask for, so its cost is on screen. */
  const shadeSweepEstimate = Math.max(
    1,
    Math.round(options.targetHeight / Math.max(0.02, options.shadePitch))
  );

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  /**
   * The target layer is re-picked every time the dialog opens.
   *
   * This component is mounted for the life of the app — it renders null while
   * closed — so the `useState` initializer above ran once, at boot, against the
   * document that happened to be loaded then. Load an SVG or a saved file after
   * that and its layers are named for the artwork ('svg_1', …), while this still
   * said 'cut'. The `<select>` shows its first option when its value matches no
   * option, so the dialog looked right and the import landed on a layer the
   * document did not have. Such an element still draws on the canvas — the
   * canvas iterates elements — but the toolpath planner iterates *layers*, so it
   * was never reached: the artwork appeared on the bed and the preview said
   * there was nothing to machine. That is what "image import will not etch" was.
   */
  useEffect(() => {
    if (isImageImportOpen && !wasOpen.current) {
      setTargetLayerId(
        doc.layers.some((l) => l.id === activeLayerId) ? activeLayerId : doc.layers[0]?.id || ''
      );
    }
    wasOpen.current = isImageImportOpen;
  }, [isImageImportOpen, doc.layers, activeLayerId]);

  /*
   * Load the picture the dialog was opened with.
   *
   * Only the arrival of an image sets state here, in the callback — the
   * "opened with no file" case is handled by clearing on the way out
   * (`close` below) rather than by clearing on the way in, which would be a
   * second render before the dialog had drawn once.
   *
   * The object URL is revoked and the load is marked cancelled on the way out,
   * so picking a second file while the first is still decoding cannot have the
   * slower one land afterwards and replace it.
   */
  useEffect(() => {
    if (!isImageImportOpen || !imageImportFile) return;
    let cancelled = false;
    const url = URL.createObjectURL(imageImportFile);
    loadImageElement(url)
      .then((img) => {
        if (cancelled) return;
        setLoadedImg(img);
        const ratio = (img.naturalWidth || img.width || 100) / (img.naturalHeight || img.height || 100);
        setAspectRatio(ratio);
        const w = Math.min(doc.width * 0.6, 100);
        const h = Math.round(w / ratio);
        setOptions((prev) => ({ ...prev, targetWidth: Math.round(w), targetHeight: Math.round(h) }));
      })
      .catch((err) => console.error('Failed to load image:', err));
    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [isImageImportOpen, imageImportFile, doc.width]);

  /**
   * Shut the dialog, and forget the picture with it.
   *
   * The forgetting has to happen somewhere, or opening the importer a second
   * time with no file shows the last photograph as though it were about to be
   * imported again. Here rather than on open, because a click is a plain event
   * and clearing on open is a render the dialog spends undoing itself.
   */
  const close = React.useCallback(() => {
    setLoadedImg(null);
    closeImageImport();
  }, [closeImageImport]);

  const fileLoadSeqRef = useRef(0);

  // Handle local file selection
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const seq = ++fileLoadSeqRef.current;
    const url = URL.createObjectURL(file);
    loadImageElement(url)
      .then((img) => {
        if (seq !== fileLoadSeqRef.current) return;
        setLoadedImg(img);
        const ratio = (img.naturalWidth || img.width || 100) / (img.naturalHeight || img.height || 100);
        setAspectRatio(ratio);
        const w = Math.min(doc.width * 0.6, 100);
        const h = Math.round(w / ratio);
        setOptions((prev) => ({ ...prev, targetWidth: Math.round(w), targetHeight: Math.round(h) }));
      })
      .catch((err) => console.error('Failed to load image:', err))
      .finally(() => URL.revokeObjectURL(url));
  };

  /**
   * Re-draws the preview off the back of a debounce.
   *
   * 30 ms was not a debounce so much as a yield: the work is synchronous and
   * costs far more than that, so dragging a slider queued a full re-trace per
   * pixel of travel and each one ran to completion. 180 ms is long enough that a
   * drag produces one render at the end of it rather than a hundred during it.
   *
   * The generators are also given the *real* mm-per-pixel scale, the same one
   * `handleImport` uses, and the canvas is scaled back to pixels to draw the
   * result. They previously got 1:1, which made the preview a different picture
   * from the import — halftone stepped every 2 px instead of every 12, so the
   * preview showed 36x the dots it was about to place and did 36x the work to
   * be wrong.
   */
  const [tracing, setTracing] = useState(false);

  useEffect(() => {
    if (!loadedImg || !previewCanvasRef.current) return;

    let cancelled = false;
    setTracing(true);
    const timer = setTimeout(async () => {
      try {
        const { imageData, cutout } = processImageCanvas(loadedImg, options, 300);
        const canvas = previewCanvasRef.current;
        if (!canvas || cancelled) return;
        setCutoutInfo(cutout ?? null);

        canvas.width = imageData.width;
        canvas.height = imageData.height;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const scaleX = options.targetWidth / imageData.width;
        const scaleY = options.targetHeight / imageData.height;

        // Draw background processed image
        ctx.putImageData(imageData, 0, 0);

        // Run tracing in background Web Worker
        const traceResult = await camWorker.traceImage(
          imageData,
          options,
          scaleX,
          scaleY
        );
        if (cancelled) return;

        const base = {
          imgW: imageData.width,
          imgH: imageData.height,
          scaleX,
          scaleY,
          outlineD: traceResult.outlineD,
        };
        if (traceResult.mode === 'vector' || traceResult.mode === 'scanline') {
          setOverlay({ ...base, strokeD: traceResult.compoundD });
        } else if (traceResult.mode === 'halftone') {
          setOverlay({ ...base, fillD: traceResult.pathD });
        } else if (traceResult.mode === 'shade') {
          // Shading has no outline to draw: the processed greyscale on the
          // canvas below *is* the preview.
          setOverlay({ ...base });
        }
      } catch (err) {
        if (!cancelled) console.error('Error rendering image preview:', err);
      } finally {
        if (!cancelled) setTracing(false);
      }
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [loadedImg, options, targetLayerId]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, isImageImportOpen, close);

  if (!isImageImportOpen) return null;

  const handleWidthChange = (val: number | undefined) => {
    if (val === undefined) return;
    const w = Math.max(1, val);
    if (lockAspect && aspectRatio) {
      setOptions({ ...options, targetWidth: w, targetHeight: Math.round(w / aspectRatio) });
    } else {
      setOptions({ ...options, targetWidth: w });
    }
  };

  const handleHeightChange = (val: number | undefined) => {
    if (val === undefined) return;
    const h = Math.max(1, val);
    if (lockAspect && aspectRatio) {
      setOptions({ ...options, targetHeight: h, targetWidth: Math.round(h * aspectRatio) });
    } else {
      setOptions({ ...options, targetHeight: h });
    }
  };

  const handleImport = () => {
    if (!loadedImg) return;

    try {
      const { imageData } = processImageCanvas(loadedImg, options, 300);

      /**
       * Belt and braces on the layer the artwork lands on.
       *
       * The effect above keeps this in step with the document, but an element
       * whose layer does not exist is the one failure mode here that is
       * completely silent — it draws, it exports to SVG, and the planner never
       * sees it — so it is worth refusing to construct one at all.
       */
      const layerId = doc.layers.some((l) => l.id === targetLayerId)
        ? targetLayerId
        : doc.layers[0]?.id;
      if (!layerId) {
        alert('This design has no layers to import onto. Add a layer first.');
        return;
      }

      // Shared with the MCP bridge, so an agent-driven import produces exactly
      // the same element — including the shade layer a shaded image needs and
      // makes for itself when the document has none.
      const { element, newShadeLayer, outline, newCutLayer } = planImageImport(
        doc,
        imageData,
        options,
        options.mode === 'shade' ? shadeTargetId || layerId : layerId,
        cncTools
      );

      /**
       * An image that traced to nothing closes the dialog with nothing to show
       * for it, which is indistinguishable from an import that worked and put
       * the artwork somewhere off screen. Say which knob answers it — the
       * threshold is what decides whether any pixel counts as dark at all — and
       * leave the dialog open so it can be turned.
       *
       * A cutout whose inside traced to nothing is still an import: a blank
       * silhouette is a thing people cut. Only nothing at all is refused.
       */
      if (!element && !outline) {
        alert(
          options.cutout
            ? `Nothing was found to cut out. The backdrop was read as ${cutoutInfo?.background ?? 'white'} ` +
                `and everything matched it — lower the background tolerance under Advanced, or set the ` +
                `backdrop colour there if the picture's edges are cluttered.`
            : `Nothing was traced from this image at a threshold of ${options.threshold}. ` +
                `Raise the threshold (or the contrast) until the preview shows the outline you want, ` +
                `or invert it if the artwork is light on a dark background.`
        );
        return;
      }

      const added = [element, outline].filter((e): e is NonNullable<typeof e> => !!e);
      const newLayers = [newShadeLayer, newCutLayer].filter(
        (l): l is NonNullable<typeof l> => !!l
      );
      useStore.getState().appendImported({
        elements: added,
        layers: newLayers,
      });

      close();
    } catch (err) {
      console.error('Failed to import image elements:', err);
      alert('Failed to process and import image elements.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-4 select-none">
      {/* Tracing runs on the CAM worker, so the sliders keep moving while it
          works — and the preview underneath is still the previous trace until
          it comes back. */}
      <BusyToast show={tracing} label="Tracing image…" />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="image-import-modal-title" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden text-slate-800 dark:text-slate-100">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-900/50">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center text-white shadow-md">
              <ImageIcon className="w-5 h-5" />
            </div>
            <div>
              <h2 id="image-import-modal-title" className="text-lg font-bold flex items-center gap-1.5">
                <span>Import &amp; Vectorize Image</span>
                <DocsInfoButton tab="images" size="w-4 h-4" />
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Convert raster images into vector traces, halftone grids, or engrave paths
              </p>
            </div>
          </div>
          <button
            onClick={close}
            aria-label="Close"
            title="Close"
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-800/50 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body. Side by side, only the settings column scrolls: the
            preview is the thing being judged while a slider moves, and it used
            to slide off the top of the dialog along with the settings above it.
            Stacked on a narrow screen the whole body scrolls instead, since the
            preview then sits below the settings and has to be reachable. */}
        <div className="flex-1 min-h-0 overflow-y-auto md:overflow-hidden p-6 grid grid-cols-1 md:grid-cols-12 gap-6">
          {/* Controls Column (5 cols) */}
          <div className="md:col-span-5 md:min-h-0 md:overflow-y-auto flex flex-col gap-5 border-r border-slate-200 dark:border-slate-800 pr-0 md:pr-6">
            {!loadedImg ? (
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-cyan-500 rounded-2xl p-8 flex flex-col items-center justify-center cursor-pointer transition-colors text-center bg-slate-50/50 dark:bg-slate-800/50"
              >
                <Upload className="w-10 h-10 text-slate-400 mb-3" />
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Click to select an image
                </p>
                <p className="text-xs text-slate-400 mt-1">PNG, JPG, WebP, SVG, BMP</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            ) : (
              <>
                {/* Processing Mode Selection */}
                <div>
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2 block">
                    Processing Mode
                  </label>
                  <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-slate-800/70 p-1 rounded-xl">
                    <button
                      onClick={() => setOptions({ ...options, mode: 'vector' })}
                      className={`py-2 px-2 text-xs font-semibold rounded-lg flex flex-col items-center gap-1 transition-all ${
                        options.mode === 'vector'
                          ? 'bg-white dark:bg-slate-700 text-cyan-600 dark:text-cyan-400 shadow-sm'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      <Sparkles className="w-4 h-4" />
                      Vector Trace
                    </button>
                    <button
                      onClick={() => setOptions({ ...options, mode: 'halftone' })}
                      className={`py-2 px-2 text-xs font-semibold rounded-lg flex flex-col items-center gap-1 transition-all ${
                        options.mode === 'halftone'
                          ? 'bg-white dark:bg-slate-700 text-cyan-600 dark:text-cyan-400 shadow-sm'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      <Grid className="w-4 h-4" />
                      Halftone Grid
                    </button>
                    <button
                      onClick={() => setOptions({ ...options, mode: 'scanline' })}
                      className={`py-2 px-2 text-xs font-semibold rounded-lg flex flex-col items-center gap-1 transition-all ${
                        options.mode === 'scanline'
                          ? 'bg-white dark:bg-slate-700 text-cyan-600 dark:text-cyan-400 shadow-sm'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      <AlignJustify className="w-4 h-4" />
                      Engrave Lines
                    </button>
                    <button
                      onClick={() => setOptions({ ...options, mode: 'shade' })}
                      className={`py-2 px-2 text-xs font-semibold rounded-lg flex flex-col items-center gap-1 transition-all ${
                        options.mode === 'shade'
                          ? 'bg-white dark:bg-slate-700 text-cyan-600 dark:text-cyan-400 shadow-sm'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      <Sun className="w-4 h-4" />
                      {laserMode ? 'Photo Tone' : 'Carved Relief'}
                    </button>
                  </div>
                  {options.mode === 'shade' && (
                    <p className="mt-2 text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                      {laserMode
                        ? 'The picture goes in as greys, and the beam varies its power across it — dark burns hard, light barely at all. The layer\u2019s power is what black comes out at.'
                        : 'The picture goes in as greys, and the cutter varies its depth across it — dark carves deep, light stays near the surface. The layer\u2019s depth is what black comes out at.'}
                    </p>
                  )}
                </div>

                {/* Cut out the subject. A toggle over the four modes rather
                    than a fifth mode: how the inside is rendered and whether
                    the backdrop is removed and the edge cut are independent
                    questions, and a photo of someone wants tone inside and a
                    cut around, while a logo on white wants a trace inside and
                    the same cut around. */}
                <div
                  className={`space-y-2 p-4 rounded-xl border ${
                    options.cutout
                      ? 'bg-rose-50/60 dark:bg-rose-950/20 border-rose-300 dark:border-rose-800'
                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <label className="flex items-center gap-2 text-xs font-bold cursor-pointer text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={options.cutout}
                      onChange={(e) => setCutout(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-700 text-rose-500 focus:ring-rose-500"
                    />
                    <Scissors className="w-3.5 h-3.5" />
                    Cut out the subject
                  </label>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                    For a photo against a plain white or black backdrop. The backdrop is found
                    from the picture's edges and ignored, the edge of what is left goes on the
                    cut layer as one outline, and the mode above is applied to the subject only.
                    Anything enclosed by the subject — a white shirt on a white wall — stays
                    inside the outline.
                  </p>
                  {options.cutout && (
                    <p className="text-[10px] text-slate-600 dark:text-slate-300 leading-snug font-medium">
                      {cutoutInfo
                        ? `Backdrop: ${cutoutInfo.background === 'any' ? 'the colour at the edges' : cutoutInfo.background} (edges read ${Math.round(cutoutInfo.borderGray)}, tolerance ±${Math.round(cutoutInfo.tolerance)}). ` +
                          `${Math.round(cutoutInfo.subjectFraction * 100)}% of the picture kept.`
                        : 'Reading the backdrop…'}{' '}
                      Outline goes on{' '}
                      {cutLayerForOutline.isNew
                        ? `a new cut layer, ${laserMode ? '' : `${cutLayerForOutline.layer.zDepth} mm deep, `}since this design has none`
                        : `“${cutLayerForOutline.layer.name}”`}
                      .
                    </p>
                  )}
                  {options.cutout && cutoutInfo && cutoutInfo.subjectFraction > 0.98 && (
                    <p className="text-[10px] text-amber-700 dark:text-amber-300 leading-snug">
                      Almost nothing was removed. The edges of the picture may not be backdrop —
                      set the backdrop colour under Advanced, or raise the tolerance there.
                    </p>
                  )}
                  {options.cutout && cutoutInfo && cutoutInfo.subjectFraction < 0.02 && (
                    <p className="text-[10px] text-amber-700 dark:text-amber-300 leading-snug">
                      Almost everything was removed. Lower the background tolerance under Advanced.
                    </p>
                  )}
                </div>

                {/* Adjustments: Threshold, Contrast, Brightness */}
                <div className="space-y-4 bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Threshold / Binarization
                    </span>
                    <span className="text-xs font-mono text-cyan-500">{options.threshold}</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="255"
                    value={options.threshold}
                    onChange={(e) => setOptions({ ...options, threshold: Number(e.target.value) })}
                    className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                  />

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Brightness
                    </span>
                    <span className="text-xs font-mono text-cyan-500">{options.brightness}</span>
                  </div>
                  <input
                    type="range"
                    min="-100"
                    max="100"
                    value={options.brightness}
                    onChange={(e) => setOptions({ ...options, brightness: Number(e.target.value) })}
                    className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                  />

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Contrast
                    </span>
                    <span className="text-xs font-mono text-cyan-500">{options.contrast}</span>
                  </div>
                  <input
                    type="range"
                    min="-100"
                    max="100"
                    value={options.contrast}
                    onChange={(e) => setOptions({ ...options, contrast: Number(e.target.value) })}
                    className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                  />

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Gamma (midtones)
                    </span>
                    <span className="text-xs font-mono text-cyan-500">
                      {options.gamma.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0.2"
                    max="3"
                    step="0.05"
                    value={options.gamma}
                    onChange={(e) => setOptions({ ...options, gamma: Number(e.target.value) })}
                    className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                  />
                  {/* The control brightness and contrast cannot substitute for:
                      both are straight lines, so rescuing a scorched sky with
                      either also flattens the shadows that were already right. */}
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug -mt-2">
                    Bends the middle greys without moving black or white. Above 1 lightens them —
                    the usual fix for a photograph coming out too dark — and below 1 deepens them.
                  </p>

                  <div className="flex items-center gap-2 pt-1">
                    <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={options.invert}
                        onChange={(e) => setOptions({ ...options, invert: e.target.checked })}
                        className="rounded border-slate-300 dark:border-slate-700 text-cyan-500 focus:ring-cyan-500"
                      />
                      Invert Light / Dark
                    </label>
                  </div>
                </div>

                {/* Mode Specific Options */}
                {options.mode === 'halftone' && (
                  <div className="space-y-3 bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                        Dot Spacing (mm)
                      </span>
                      <span className="text-xs font-mono text-cyan-500">
                        {options.halftoneSpacing} mm
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0.5"
                      max="5.0"
                      step="0.1"
                      value={options.halftoneSpacing}
                      onChange={(e) =>
                        setOptions({ ...options, halftoneSpacing: Number(e.target.value) })
                      }
                      className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                    />
                  </div>
                )}

                {options.mode === 'scanline' && (
                  <div className="space-y-3 bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                        Line Pitch / Spacing (mm)
                      </span>
                      <span className="text-xs font-mono text-cyan-500">
                        {options.scanlineSpacing} mm
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0.2"
                      max="3.0"
                      step="0.1"
                      value={options.scanlineSpacing}
                      onChange={(e) =>
                        setOptions({ ...options, scanlineSpacing: Number(e.target.value) })
                      }
                      className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                    />
                  </div>
                )}

                {/* Advanced. The outline controls apply to a traced outline —
                    the vector trace, or the cut line around a cutout, which is
                    traced the same way. The other three modes decide at import
                    that a pixel is either cut or not, and simplifying an
                    outline is meaningless to a dot grid or a scan. */}
                {(options.mode === 'vector' || options.cutout) && (
                  <div>
                    <button
                      onClick={() => setShowAdvanced((v) => !v)}
                      className="w-full text-left text-[10px] uppercase font-bold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showAdvanced ? '▾' : '▸'} Advanced
                    </button>

                    {showAdvanced && (
                      <div className="space-y-3 mt-2 bg-slate-50 dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                        {options.cutout && (
                          <>
                            <div>
                              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                                Backdrop
                              </label>
                              <select
                                value={options.cutoutBackground}
                                onChange={(e) =>
                                  setOptions({
                                    ...options,
                                    cutoutBackground: e.target.value as ImageProcessOptions['cutoutBackground'],
                                  })
                                }
                                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                              >
                                <option value="auto">White or black, read from the edges</option>
                                <option value="white">White</option>
                                <option value="black">Black</option>
                                <option value="any">Any colour — whatever the edges are</option>
                              </select>
                              <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                                {options.cutoutBackground === 'any'
                                  ? 'Matches the colour at the edges, in colour rather than grey, so a green wall behind a grey shirt still comes off. Less certain than a plain white or black backdrop: anything the same colour as the wall goes with it.'
                                  : 'Set white or black when the edges are not backdrop — a hat brim or a hand at the frame reads as the wall.'}
                              </p>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                                Background tolerance
                              </span>
                              <span className="text-xs font-mono text-cyan-500">
                                {options.cutoutTolerance > 0
                                  ? `±${options.cutoutTolerance}`
                                  : `auto${cutoutInfo ? ` (±${Math.round(cutoutInfo.tolerance)})` : ''}`}
                              </span>
                            </div>
                            <input
                              type="range"
                              min="0"
                              max="128"
                              step="1"
                              value={options.cutoutTolerance}
                              onChange={(e) =>
                                setOptions({ ...options, cutoutTolerance: Number(e.target.value) })
                              }
                              className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                            />
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                              How far a pixel may differ from the backdrop and still be backdrop.
                              At zero it is read from how evenly the backdrop was lit. Raise it
                              when shadows on the wall are being kept as part of the subject;
                              lower it when the subject's edge is being eaten.
                            </p>
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                                Tidy the outline
                              </span>
                              <span className="text-xs font-mono text-cyan-500">
                                {options.cutoutSmoothPx} px
                                {mmPerPixel > 0 && ` · ${(options.cutoutSmoothPx * mmPerPixel).toFixed(2)} mm`}
                              </span>
                            </div>
                            <input
                              type="range"
                              min="0"
                              max="6"
                              step="1"
                              value={options.cutoutSmoothPx}
                              onChange={(e) =>
                                setOptions({ ...options, cutoutSmoothPx: Number(e.target.value) })
                              }
                              className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                            />
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                              Removes hairs, dust and notches narrower than this from the cut line.
                              A spike one pixel wide is a whisker of material that breaks off in the
                              hand.
                            </p>
                          </>
                        )}
                        {options.mode === 'vector' && (
                          <>
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                            Simplify
                          </span>
                          <span className="text-xs font-mono text-cyan-500">
                            {options.simplifyPx.toFixed(2)} px
                            {mmPerPixel > 0 && ` · ${(options.simplifyPx * mmPerPixel).toFixed(3)} mm`}
                          </span>
                        </div>
                        <input
                          type="range"
                          min="0.25"
                          max="4"
                          step="0.25"
                          value={options.simplifyPx}
                          onChange={(e) =>
                            setOptions({ ...options, simplifyPx: Number(e.target.value) })
                          }
                          className="w-full accent-cyan-500 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
                        />
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                          How far the traced outline may sit from the picture. A trace follows the
                          pixel grid one step at a time, and most of those steps are finer than
                          anything this machine can resolve — but the controller still has to run
                          every one, which is what makes an imported image take far longer to etch
                          than its size suggests. Raise this until the preview starts losing detail
                          you wanted, then come back one notch.
                        </p>
                        <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer pt-1">
                          <input
                            type="checkbox"
                            checked={options.smoothing}
                            onChange={(e) =>
                              setOptions({ ...options, smoothing: e.target.checked })
                            }
                            className="rounded border-slate-300 dark:border-slate-700 text-cyan-500 focus:ring-cyan-500"
                          />
                          Fit curves to the outline
                        </label>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                          Rounds off the pixel staircase. Off, the outline is emitted as the
                          straight lines it was traced as — squarer, and fewer moves.
                        </p>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Target Size & Layer */}
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="img-import-width" className="text-xs font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                        Width (mm)
                      </label>
                      <NumberInput
                        id="img-import-width"
                        min={1}
                        integer
                        fallbackOnBlur={options.targetWidth}
                        value={options.targetWidth}
                        onChange={handleWidthChange}
                        className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                      />
                    </div>
                    <div>
                      <label htmlFor="img-import-height" className="text-xs font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                        Height (mm)
                      </label>
                      <NumberInput
                        id="img-import-height"
                        min={1}
                        integer
                        fallbackOnBlur={options.targetHeight}
                        value={options.targetHeight}
                        onChange={handleHeightChange}
                        className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                      />
                    </div>
                  </div>

                  {options.mode === 'shade' && (
                    <div>
                      <label className="text-xs font-semibold text-slate-500 block mb-1">
                        Dithering
                      </label>
                      <select
                        value={options.dither}
                        onChange={(e) =>
                          setOptions({ ...options, dither: e.target.value as DitherMode })
                        }
                        className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                      >
                        {(Object.keys(DITHER_LABELS) as DitherMode[]).map((m) => (
                          <option key={m} value={m}>
                            {DITHER_LABELS[m]}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-[10px] text-slate-400 leading-snug">
                        {options.dither === 'none'
                          ? `Greys reach the machine as ${laserMode ? 'varying power' : 'varying depth'}. Right when the machine resolves them — and on a diode laser it often does not, because 8% and 12% mark the same and the shadows collapse into one flat tone.`
                          : 'The picture becomes pure black-and-white dots, fired at one power, like a newspaper photograph. Sidesteps a machine that cannot hold a steady low power.'}
                      </p>
                      {/* A dithered picture *is* its dots, so sweeping coarser
                          than the dots samples them almost at random: the tone
                          comes out noisy and wrong rather than merely coarse.
                          Pitch and pixel size have to be told to agree. */}
                      {options.dither !== 'none' && mmPerPixel > 0 && options.shadePitch > mmPerPixel * 1.5 && (
                        <button
                          onClick={() =>
                            setOptions({
                              ...options,
                              shadePitch: Math.max(0.02, Number(mmPerPixel.toFixed(2))),
                            })
                          }
                          className="mt-1.5 w-full px-2 py-1 text-[10px] font-semibold rounded-lg border border-amber-400 dark:border-amber-600 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 cursor-pointer"
                        >
                          Line pitch is coarser than the dots — set it to {mmPerPixel.toFixed(2)} mm
                        </button>
                      )}

                      <div className="flex items-center justify-between mb-1 mt-3">
                        <label className="text-xs font-semibold text-slate-500">Line Pitch</label>
                        <span className="text-xs font-mono text-cyan-500">{options.shadePitch} mm</span>
                      </div>
                      <input
                        type="range"
                        /*
                         * 0.02 to match the same quantity everywhere else: the
                         * element's own Pitch in the inspector and the engrave
                         * fill spacing both floor at 0.02, so this dialog's
                         * 0.05 was two and a half times stricter about the
                         * number you would be editing five minutes later. The
                         * ceiling is a stepover on a router, where 1 mm is far
                         * too fine to rough with a 3 mm cutter.
                         */
                        min={0.02}
                        max={3}
                        step={0.01}
                        value={options.shadePitch}
                        onChange={(e) =>
                          setOptions({ ...options, shadePitch: Number(e.target.value) })
                        }
                        className="w-full accent-cyan-500"
                      />
                      {/* The one setting here with a cost attached, so it says
                          what the cost is: halving the pitch doubles both the
                          job and the file. */}
                      <p className="mt-1 text-[10px] text-slate-400 leading-snug">
                        About {shadeSweepEstimate} sweeps across the picture. Finer resolves more
                        tone and takes proportionally longer.
                      </p>
                    </div>
                  )}

                  <div>
                    <label className="text-xs font-semibold text-slate-500 block mb-1">
                      {options.cutout ? 'Layer for the inside' : 'Target Layer'}
                    </label>
                    {/* In tone mode only a Shade layer is a legal target: the
                        planner will not machine an image anywhere else, so
                        offering the cut and etch layers was offering an import
                        that silently does nothing. They are shown greyed rather
                        than hidden, so the list still matches the document and
                        it is obvious *why* they cannot be picked. */}
                    <select
                      value={options.mode === 'shade' ? shadeTargetId : targetLayerId}
                      onChange={(e) => setTargetLayerId(e.target.value)}
                      disabled={options.mode === 'shade' && shadeLayers.length === 0}
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {options.mode === 'shade' && shadeLayers.length === 0 && (
                        <option value="">
                          {laserMode ? 'Photo Tone' : 'Carved Relief'} (new shade layer)
                        </option>
                      )}
                      {doc.layers.map((l) => {
                        const blocked = options.mode === 'shade' && l.operation !== 'shade';
                        return (
                          <option key={l.id} value={l.id} disabled={blocked}>
                            {l.name} ({l.operation})
                            {blocked ? ' — tone needs a shade layer' : ''}
                          </option>
                        );
                      })}
                    </select>
                    {options.mode === 'shade' && shadeLayers.length === 0 && (
                      <p className="mt-1 text-[10px] text-slate-400 leading-snug">
                        This design has no shade layer, so the import makes one. Its power
                        {laserMode ? '' : ' and depth'} {laserMode ? 'is' : 'are'} what black comes
                        out at — change {laserMode ? 'it' : 'them'} in the layer inspector.
                      </p>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Canvas Preview Column (7 cols) */}
          <div className="md:col-span-7 md:min-h-0 flex flex-col items-center justify-center bg-slate-950/80 rounded-2xl p-4 border border-slate-800 relative min-h-[320px]">
            {loadedImg ? (
              /* Fills the column rather than shrink-wrapping the image. The
                 transform does not affect layout, so a box sized to the canvas
                 is a viewport the size of the *unzoomed* picture: zooming then
                 grows the contents inside a window that never grows with them,
                 and all the new detail lands outside the clip. */
              <div
                // The wheel and the drag belong to the whole viewport, not to
                // the picture inside it: at any zoom past 1 most of what you
                // want to point at is off to one side, and a zoom that only
                // works while the pointer happens to be over the image reads as
                // a zoom that has stopped working.
                //
                // Anchoring stays honest because the inner element is centred
                // here, so the two share a centre — which is what the transform
                // scales about.
                className="relative flex-1 w-full min-h-0 flex items-center justify-center overflow-hidden rounded-xl touch-none"
                ref={attachHost}
                style={{
                  cursor: view.zoom > 1 ? (view.panning ? 'grabbing' : 'grab') : undefined,
                }}
                onPointerDown={view.onPointerDown}
                onPointerMove={view.onPointerMove}
                onPointerUp={view.onPointerUp}
                onPointerCancel={view.onPointerUp}
              >
                {/* Canvas and outline are transformed together, so the outline
                    stays registered to the pixels it was traced from at every
                    zoom. */}
                <div className="relative" style={{ transform: view.transform }}>
                  <canvas
                    ref={previewCanvasRef}
                    // Blocky rather than smeared when magnified: the steps are
                    // the source pixels, and whether the traced outline is
                    // following them or chasing them is the question the
                    // simplification setting is asking.
                    // Capped so a 300 px trace is not upscaled into a blur just
                    // because the window is tall, but never taller than the
                    // window either — at 1x this has to fit, whatever the panel
                    // has been resized to.
                    style={{ imageRendering: 'pixelated', maxHeight: 'min(420px, 100%)' }}
                    className="block max-w-full border border-slate-700/50 shadow-2xl rounded-lg"
                  />
                  {overlay && (overlay.strokeD || overlay.fillD || overlay.outlineD) && (
                    <svg
                      className="absolute inset-0 w-full h-full pointer-events-none"
                      viewBox={`0 0 ${overlay.imgW} ${overlay.imgH}`}
                      preserveAspectRatio="none"
                    >
                      {/* Geometry arrives in mm; this box is in source pixels. */}
                      <g transform={`scale(${1 / overlay.scaleX}, ${1 / overlay.scaleY})`}>
                        {overlay.fillD && <path d={overlay.fillD} fill="#00e5ff" />}
                        {overlay.strokeD && (
                          <path
                            d={overlay.strokeD}
                            fill="none"
                            stroke="#00e5ff"
                            strokeWidth={1.5 * Math.min(overlay.scaleX, overlay.scaleY)}
                          />
                        )}
                        {/* The cut line, in the cut layer's colour so it reads
                            as a different job from the cyan etch inside it. */}
                        {overlay.outlineD && (
                          <path
                            d={overlay.outlineD}
                            fill="none"
                            stroke={cutLayerForOutline.layer.color}
                            strokeWidth={2 * Math.min(overlay.scaleX, overlay.scaleY)}
                          />
                        )}
                      </g>
                    </svg>
                  )}
                </div>

                <ZoomControls view={view} className="absolute bottom-3 right-3 z-10" />

                <div className="absolute top-3 right-3 bg-slate-900/80 backdrop-blur-md border border-slate-700 px-3 py-1.5 rounded-lg text-[11px] font-mono text-cyan-400 flex items-center gap-2">
                  <span>
                    Size: {options.targetWidth} × {options.targetHeight} mm
                  </span>
                  <span>|</span>
                  <span>
                    {overlay?.outlineD ? 'Inside + Cut Outline (2)' : 'Compound Element (1)'}
                  </span>
                </div>
              </div>
            ) : (
              <div className="text-center text-slate-500">
                <ImageIcon className="w-12 h-12 mx-auto mb-2 opacity-40" />
                <p className="text-xs">No image loaded yet</p>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-900/50">
          <button
            onClick={() => fileInputRef.current?.click()}
            className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Change Image
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="hidden"
            />
          </button>

          <div className="flex items-center gap-3">
            <button
              onClick={close}
              className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 rounded-xl transition-colors"
            >
              Cancel
            </button>
            <button
              disabled={!loadedImg}
              onClick={handleImport}
              className="px-5 py-2 text-xs font-bold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 rounded-xl shadow-md transition-all flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              Import to Canvas
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
