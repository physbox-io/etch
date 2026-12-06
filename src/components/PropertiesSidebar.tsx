import React from 'react';
import { noteText } from '../utils/planNotes';
import { useStore } from '../store/useStore';
import { useShallow } from 'zustand/react/shallow';
import { getLocalBBox } from '../utils/geom';
import { SHAPE_KINDS, defaultsFor, type ShapeKind } from '../utils/parametricShapes';
import { FontPicker } from './FontPicker';
import { ObjectsPanel } from './ObjectsPanel';
import { SymmetryPanel } from './SymmetryPanel';
import { FillPanel } from './FillPanel';
import { NumberInput } from '@physbox-io/ui';
import type { LayerOperation, EtchLayer, MachinedLayer } from '../types/etch';
import { isMachinedLayer } from '../types/etch';
import {
  SlidersHorizontal,
  Layers,
  Plus,
  Trash2,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Upload,
  Route,
  X,
  AlignHorizontalJustifyCenter,
  AlignVerticalJustifyCenter,
  Wand2,
  Expand,
  Shrink,
} from 'lucide-react';
import { hasFreshOutline, registerLocalFont } from '../utils/textVectorizer';
import { InfoTooltip } from './InfoTooltip';
import { DocsInfoButton } from './DocsModal';
import { jobTools,
  DEFAULT_TOOL,
  toolCatalog,
  offeredTools,
  retiredSuffix,
  findTool,
  rackMismatch,
  toolWarning,
  suggestTool,
  hasToolCatalog,
  machineKind as machineKindOf,
  type ToolProfile,
} from '../utils/tooling';
import { deriveFeeds, deriveLaserFeeds, feedsOperation, laserRefusal, planPasses, formatRpm, spindleRangeForMachine } from '../utils/feeds';
import {
  findMaterial,
  DEFAULT_STOCK_THICKNESS_MM,
  THROUGH_CUT_OVERCUT_MM,
  type MaterialProfile,
} from '../utils/materials';
import {
  readSpindleRange,
  readMotionProfile,
  describeLaserSource,
  type LaserSource,
} from '../utils/machineSettings';
import { DEFAULT_HATCH_ANGLE, DEFAULT_HATCH_SPACING } from '../utils/hatchFill';
import { DEFAULT_SHADE_PITCH_MM } from '../utils/rasterImage';
import type { EtchElement, BrushProfileId, SweepCap } from '../types/etch';
import { BOOLEAN_OP_LABEL, type BooleanOp } from '../utils/booleanOps';
import {
  BRUSH_PROFILES,
  MIN_SWEEP_WIDTH_MM,
  canSweepElement,
  detectBrushProfile,
  widthsForBrushProfile,
} from '../utils/sweepPath';
import { MIN_ERASER_WIDTH_MM } from '../utils/eraseMask';
import { canHoldFill, fillTargetLayerId } from '../utils/floodFill';

const NUM_INPUT =
  'w-full mt-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono';

const SMALL_INPUT =
  'w-full mt-0.5 px-1.5 py-0.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded font-mono text-slate-800 dark:text-slate-200 text-xs focus:outline-none focus:border-red-500';

const SMALL_LABEL =
  'block text-[9px] uppercase font-semibold text-slate-500 dark:text-slate-400';

/**
 * The machining settings for one layer on a laser.
 *
 * Deliberately the same shape as the router panel below it: what the job will
 * do, stated in the machine's own units, and the overrides shut away behind a
 * disclosure. Speed and power used to be two blank boxes here, which is a fair
 * description of what the app knew — and an unfair thing to ask of someone who
 * has just picked "Glass" and wants a coaster rather than a physics exercise.
 *
 * The tube itself is edited here too, next to the numbers it decides. It is a
 * property of the bench rather than of the drawing, so it is stored with the
 * machine settings and not in the document — a file sent to someone with a
 * different laser should derive that laser's numbers, not carry these.
 */
const LaserLayerCutting: React.FC<{
  /**
   * Narrower than `EtchLayer` on purpose: feeds are derived per operation, and
   * a ghost layer has none — it is a guide, not a thing the tube ever fires at.
   * Taking the narrow type is what makes the caller prove it before rendering.
   */
  layer: MachinedLayer;
  material: MaterialProfile;
  /** The laser on the bench, chosen in the status bar — see the store. */
  source: LaserSource;
  stockThickness: number;
  update: (patch: Partial<EtchLayer>, transient?: boolean) => void;
  commit: () => void;
}> = ({ layer, material, source, stockThickness, update, commit }) => {
  const [showAdvanced, setShowAdvanced] = React.useState(false);

  const recipe = React.useMemo(
    () => deriveLaserFeeds(material, feedsOperation(layer.operation), source, stockThickness),
    [material, layer.operation, source, stockThickness]
  );
  const refusal = laserRefusal(material, feedsOperation(layer.operation), source);

  const speed = layer.speedOverride ?? recipe?.speed ?? layer.speed;
  const power = layer.powerOverride ?? recipe?.power ?? layer.power;
  const passes = Math.max(layer.passes || 1, recipe?.passes ?? 1);

  return (
    <div
      className="mt-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/50 space-y-2"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="rounded bg-slate-100 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-2 py-1.5">
        <div className="flex items-baseline justify-between">
          <span className="text-[9px] uppercase font-semibold text-slate-500 dark:text-slate-400">
            {recipe ? `Derived for ${material.name}` : 'Not derivable'}
          </span>
          <span className="text-[10px] font-mono text-slate-600 dark:text-slate-300">
            {describeLaserSource(source)}
          </span>
        </div>
        <p className="mt-0.5 font-mono text-[11px] text-slate-800 dark:text-slate-100">
          {speed} mm/min · {power}% · {passes} pass{passes === 1 ? '' : 'es'}
        </p>
        {[...(refusal ? [refusal] : []), ...(recipe?.notes ?? []).map(noteText)].map((n) => (
          <p
            key={n}
            className="mt-1 flex items-start gap-1 text-[10px] text-amber-600 dark:text-amber-400 leading-snug"
          >
            <AlertTriangle className="w-3 h-3 mt-px flex-shrink-0" />
            <span>{n}</span>
          </p>
        ))}
      </div>

      {/*
        The laser's answer to the router's holding tabs, which it cannot have:
        a tab is material left at the bottom of a cut, and a beam goes through
        or it does not. Off by default, because a part dropping onto the
        honeycomb is what most laser jobs want — this is for the one that has
        to come off the bed in one piece.
      */}
      {layer.operation === 'cut' && (
        <label className="flex items-center gap-1.5 text-[10px] text-slate-600 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={layer.bridges === true}
            onChange={(e) => {
              update({ bridges: e.target.checked });
              commit();
            }}
            className="cursor-pointer"
          />
          <span>Bridges — leave the piece joined to the sheet</span>
          <InfoTooltip text="Short stretches of the outline left unburnt, so the part stays attached until you snap or knife it out. Width follows the stock thickness." />
        </label>
      )}

      <button
        type="button"
        aria-expanded={showAdvanced}
        onClick={() => setShowAdvanced((v) => !v)}
        className="w-full text-left text-[9px] uppercase font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
      >
        {showAdvanced ? '▾' : '▸'} Advanced — override the derived settings
      </button>

      {showAdvanced && (
        <div className="space-y-2">
          <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
            Leave speed and power blank to use the derived values. Passes are a floor, not a
            ceiling: ask for more and you get more, ask for fewer than the beam needs and it still
            makes the cut.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={SMALL_LABEL}>
                Speed (mm/min) <InfoTooltip text="Laser traverse speed. Higher speed cuts shallower and reduces thermal charring." />
              </label>
              <NumberInput
                step={50}
                min={1}
                allowEmpty
                placeholder={String(recipe?.speed ?? '')}
                value={layer.speedOverride}
                onChange={(val) => update({ speedOverride: val }, true)}
                onCommit={commit}
                className={SMALL_INPUT}
              />
            </div>
            <div>
              <label className={SMALL_LABEL}>
                Power (%) <InfoTooltip text="Laser diode/tube output power (0–100%). Higher power burns deeper into stock." />
              </label>
              <NumberInput
                step={5}
                min={0}
                max={100}
                allowEmpty
                placeholder={String(recipe?.power ?? '')}
                value={layer.powerOverride}
                onChange={(val) => update({ powerOverride: val }, true)}
                onCommit={commit}
                className={SMALL_INPUT}
              />
            </div>
            <div>
              <label className={SMALL_LABEL}>
                Passes <InfoTooltip text="Number of repeated laser passes over the vector path to achieve full cut depth." />
              </label>
              <NumberInput
                step={1}
                min={1}
                fallbackOnBlur={1}
                value={layer.passes ?? 1}
                onChange={(val) => update({ passes: val ?? 1 }, true)}
                onCommit={commit}
                className={SMALL_INPUT}
              />
            </div>
          </div>

        </div>
      )}
    </div>
  );
};

/**
 * The machining settings for one layer on a router.
 *
 * Everything here except the cut depth is derived from the material and the
 * tool, and shown rather than asked for. The overrides exist — someone who
 * knows their machine better than the feeds table does should be able to say so
 * — but they are behind a disclosure that is shut by default, because a
 * beginner opening this panel should see what the job is going to do, not six
 * numbers they have to be right about.
 */
const CncLayerCutting: React.FC<{
  layer: EtchLayer;
  profile: ToolProfile | undefined;
  material: MaterialProfile;
  stockThickness: number;
  update: (patch: Partial<EtchLayer>, transient?: boolean) => void;
  commit: () => void;
}> = ({ layer, profile, material, stockThickness, update, commit }) => {
  const [showAdvanced, setShowAdvanced] = React.useState(false);

  // The spindle is a property of the bench, so it is read here rather than
  // being threaded through the document.
  // Cut to the controller's `$30` the way the planner cuts it, or this panel
  // quotes an RPM the job will not be run at.
  const spindle = React.useMemo(
    () => spindleRangeForMachine(readSpindleRange(), readMotionProfile()).range,
    []
  );
  const recipe = React.useMemo(
    () => (profile ? deriveFeeds(profile, material, spindle, readMotionProfile()) : null),
    [profile, material, spindle]
  );

  const depth = Math.abs(layer.zDepth ?? 0);
  const feed = layer.feedOverride ?? recipe?.feed ?? layer.speed;
  const rpm = layer.rpmOverride ?? recipe?.rpm ?? 0;
  const stepdown = layer.stepdownOverride ?? recipe?.stepdown ?? depth;
  const passes = depth > 0 ? planPasses(depth, stepdown).depths.length : 0;

  /** The depth that just clears the stock, grazing the spoilboard. */
  const throughDepth = round1(stockThickness + THROUGH_CUT_OVERCUT_MM);
  const isThrough = depth > throughDepth - 0.05;

  return (
    <div
      className="mt-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/50 space-y-2"
      onClick={(e) => e.stopPropagation()}
    >
      <div>
        <div className="flex items-center justify-between">
          <label className={SMALL_LABEL}>
            Depth / Z (mm) <InfoTooltip text="Total Z cut depth into material. Split into passes based on Stepdown." />
          </label>
          {/* "Through" is the depth people actually want and the one they get
              wrong: it is the stock thickness plus enough to not leave a fringe
              of uncut fuzz holding the part in. A depth that gets there says so;
              one that falls short offers the depth that would. The offer used to
              be the only state shown, so it read as a label — present on 3.4 mm
              in 3 mm stock, which cuts through, and gone on 3.3, which also does. */}
          {layer.operation === 'cut' &&
            (isThrough ? (
              <span
                className="text-[9px] px-1 py-px rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300"
                title={`Goes ${round1(depth - stockThickness)} mm past the ${stockThickness} mm stock, into the spoilboard`}
              >
                cuts through
              </span>
            ) : (
              <button
                onClick={() => {
                  update({ zDepth: throughDepth });
                  commit();
                }}
                className="text-[9px] px-1 py-px rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer"
                title={`Cut through ${stockThickness} mm of stock, plus ${THROUGH_CUT_OVERCUT_MM} mm into the spoilboard`}
              >
                set through ({throughDepth} mm)
              </button>
            ))}
        </div>
        <NumberInput
          step={0.1}
          min={0}
          fallbackOnBlur={1}
          value={layer.zDepth ?? 1}
          onChange={(val) => update({ zDepth: val ?? 0 }, true)}
          onCommit={commit}
          className={SMALL_INPUT}
        />
      </div>

      {/* What the job will actually do, in the units the machine uses. */}
      <div className="rounded bg-slate-100 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-2 py-1.5">
        <div className="flex items-baseline justify-between">
          <span className="text-[9px] uppercase font-semibold text-slate-500 dark:text-slate-400">
            {recipe ? `Derived for ${material.name}` : 'Uncatalogued tool'}
          </span>
          {passes > 0 && (
            <span className="text-[10px] font-mono text-slate-600 dark:text-slate-300">
              {passes} pass{passes === 1 ? '' : 'es'}
            </span>
          )}
        </div>
        <p className="mt-0.5 font-mono text-[11px] text-slate-800 dark:text-slate-100">
          {rpm > 0 ? `${formatRpm(rpm)} RPM · ` : ''}
          {feed} mm/min · {stepdown} mm/pass
        </p>
        {recipe?.notes.map(noteText).map((n) => (
          <p
            key={n}
            className="mt-1 flex items-start gap-1 text-[10px] text-amber-600 dark:text-amber-400 leading-snug"
          >
            <AlertTriangle className="w-3 h-3 mt-px flex-shrink-0" />
            <span>{n}</span>
          </p>
        ))}
      </div>

      {layer.operation === 'cut' && (
        <label className="flex items-center gap-1.5 text-[10px] text-slate-600 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={layer.tabs ?? true}
            onChange={(e) => {
              update({ tabs: e.target.checked });
              commit();
            }}
            className="cursor-pointer"
          />
          <span>Holding tabs — leave the part attached until you snap it out</span>
          <InfoTooltip text="Uncut bridges left around perimeter to hold part in place until manually snapped out." />
        </label>
      )}

      {layer.operation === 'etch' && profile?.tipAngleDeg && (
        <label className="flex items-center gap-1.5 text-[10px] text-indigo-600 dark:text-indigo-300 font-medium cursor-pointer">
          <input
            type="checkbox"
            checked={layer.vCarve3D ?? true}
            onChange={(e) => {
              update({ vCarve3D: e.target.checked });
              commit();
            }}
            className="cursor-pointer text-indigo-600 rounded"
          />
          <span>3D V-Carve (Variable depth for sharp corners)</span>
          <InfoTooltip text="V-carves along the medial axis, raising the bit at sharp corners and clearing wide flat areas at maximum depth." />
        </label>
      )}

      <button
        type="button"
        aria-expanded={showAdvanced}
        onClick={() => setShowAdvanced((v) => !v)}
        className="w-full text-left text-[9px] uppercase font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
      >
        {showAdvanced ? '▾' : '▸'} Advanced — override the derived feeds
      </button>

      {showAdvanced && (
        <div className="space-y-2">
          <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
            Leave these blank to use the derived values. A number here is used exactly as typed,
            including one the cutter cannot survive.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={SMALL_LABEL}>
                Feed (mm/min) <InfoTooltip text="Horizontal cutting speed through material. Leave blank to use derived tool & material feeds." />
              </label>
              <NumberInput
                step={50}
                min={1}
                allowEmpty
                placeholder={String(recipe?.feed ?? '')}
                value={layer.feedOverride}
                onChange={(val) => update({ feedOverride: val }, true)}
                onCommit={commit}
                className={SMALL_INPUT}
              />
            </div>
            <div>
              <label className={SMALL_LABEL}>
                Spindle (RPM) <InfoTooltip text="Rotational speed of cutter spindle in RPM. Calculated from material surface speed and tool diameter." />
              </label>
              <NumberInput
                /*
                 * No floor, and a step that can reach a router's dial settings.
                 *
                 * This number is written straight out as the `S` word. On the
                 * app's own default of `$30=1000` that is a 0-1000 PWM scale, so
                 * a floor of 1000 turned a requested 60% into full output — the
                 * only clamp in either app that moved a value in the dangerous
                 * direction. Zero is also a real setting: a drag knife or a
                 * laser module on a CNC gantry wants the spindle off, and the
                 * emitter already branches on `rpm > 0`.
                 */
                step={100}
                min={0}
                allowEmpty
                placeholder={String(recipe?.rpm ?? '')}
                value={layer.rpmOverride}
                onChange={(val) => update({ rpmOverride: val }, true)}
                onCommit={commit}
                className={SMALL_INPUT}
              />
            </div>
            <div>
              <label className={SMALL_LABEL}>
                Stepdown (mm) <InfoTooltip text="Maximum depth cut in a single pass (mm/pass). Total depth divided by stepdown determines the number of passes calculated for this layer." />
              </label>
              <NumberInput
                step={0.1}
                min={0.05}
                allowEmpty
                placeholder={String(recipe?.stepdown ?? '')}
                value={layer.stepdownOverride}
                onChange={(val) => update({ stepdownOverride: val }, true)}
                onCommit={commit}
                className={SMALL_INPUT}
              />
            </div>
            <div>
              <label className={SMALL_LABEL}>
                Cutter offset <InfoTooltip text="Shifts toolpath outside, inside, or directly on drawn geometry to compensate for tool kerf width." />
              </label>
              <select
                value={layer.cutSide ?? 'auto'}
                onChange={(e) => update({ cutSide: e.target.value as EtchLayer['cutSide'] })}
                className={`${SMALL_INPUT} cursor-pointer`}
                title="Which side of the line the cutter runs on"
              >
                <option value="auto">Auto</option>
                <option value="outside">Outside</option>
                <option value="inside">Inside</option>
                <option value="on">On the line</option>
              </select>
            </div>
          </div>
          {(layer.cutSide ?? 'auto') === 'on' && layer.operation === 'cut' && (
            <p className="flex items-start gap-1 text-[10px] text-amber-600 dark:text-amber-400 leading-snug">
              <AlertTriangle className="w-3 h-3 mt-px flex-shrink-0" />
              <span>
                Cutting on the line makes the part {profile?.diameter ?? 0} mm smaller than drawn,
                and its holes that much bigger.
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  );
};

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Only closed geometry has an interior worth hatching. */
/**
 * Whether an element can be machined at its drawn stroke width.
 *
 * Broader than `canBeFilled` on purpose: an open line has no interior to hatch
 * but is the commonest thing anyone draws thick and expects to come out thick.
 * Only an image is excluded, for the same reason it is excluded from filling —
 * it is swept as tone and has no stroke of its own.
 */
function canBeStroked(el: EtchElement): boolean {
  if (el.type === 'image') return false;
  // An eraser is machined as nothing at all — it is the absence of a cut, and
  // its width is already the only thing it has to say.
  if (el.type === 'erase') return false;
  if (el.type === 'text') return hasFreshOutline(el);
  return true;
}

function canBeFilled(el: EtchElement): boolean {
  // An image is neither outlined nor hatched: it is swept as tone, and its own
  // controls are the sweep's.
  if (el.type === 'image') return false;
  if (el.type === 'erase') return false;
  if (el.type === 'text') return hasFreshOutline(el);
  if (el.type === 'line' || el.type === 'freehand') return false;
  if (el.type === 'path' || el.type === 'bezier' || el.type === 'symbol') {
    return /z\s*$/i.test((el.d || '').trim());
  }
  return true;
}

/**
 * What each boolean does, phrased around the key object, because the buttons
 * themselves cannot say it: "subtract" from a shape you did not mean is a
 * deletion, and the only defence is naming the base before the click.
 */
const COMBINE_HINT: Record<BooleanOp, (base: string) => string> = {
  union: (base) => `Merge everything selected into ${base}`,
  subtract: (base) => `Cut the other shapes out of ${base}`,
  intersect: (base) => `Keep only where the shapes overlap ${base}`,
  exclude: (base) => `Keep everything except where the shapes overlap ${base}`,
};

export const PropertiesSidebar: React.FC = () => {
  const {
    document,
    selectedIds,
    activeLayerId,
    activeTool,
    eraserWidth,
    setEraserWidth,
    shapeSettings,
    setShapeSettings,
    brushSettings,
    setBrushSettings,
    updateElement,
    updateElements,
    centerSelected,
    combineSelected,
    papercutSelected,
    combineNotice,
    offsetSelected,
    offsetNotice,
    sweepSelected,
    unsweepSelected,
    sweepNotice,
    beautifySelected,
    beautifyNotice,
    setActiveLayer,
    addLayer,
    updateLayer,
    deleteLayer,
    commitHistory,
    vectorizeText,
    isVectorizing,
    textVectorizeError,
    laserSource,
    cncTools,
    rack,
    setCncTools,
    openToolConfigModal,
    isPropertiesOpen,
    setPropertiesOpen,
  } = useStore(
    useShallow((s) => ({
      document: s.document,
      selectedIds: s.selectedIds,
      activeLayerId: s.activeLayerId,
      activeTool: s.activeTool,
      eraserWidth: s.eraserWidth,
      setEraserWidth: s.setEraserWidth,
      shapeSettings: s.shapeSettings,
      setShapeSettings: s.setShapeSettings,
      brushSettings: s.brushSettings,
      setBrushSettings: s.setBrushSettings,
      updateElement: s.updateElement,
      updateElements: s.updateElements,
      centerSelected: s.centerSelected,
      combineSelected: s.combineSelected,
      papercutSelected: s.papercutSelected,
      combineNotice: s.combineNotice,
      offsetSelected: s.offsetSelected,
      offsetNotice: s.offsetNotice,
      sweepSelected: s.sweepSelected,
      unsweepSelected: s.unsweepSelected,
      sweepNotice: s.sweepNotice,
      beautifySelected: s.beautifySelected,
      beautifyNotice: s.beautifyNotice,
      setActiveLayer: s.setActiveLayer,
      addLayer: s.addLayer,
      updateLayer: s.updateLayer,
      deleteLayer: s.deleteLayer,
      commitHistory: s.commitHistory,
      vectorizeText: s.vectorizeText,
      isVectorizing: s.isVectorizing,
      textVectorizeError: s.textVectorizeError,
      laserSource: s.laserSource,
      cncTools: jobTools(s.document, s.cncTools),
      rack: s.cncTools,
      setCncTools: s.setCncTools,
      openToolConfigModal: s.openToolConfigModal,
      isPropertiesOpen: s.isPropertiesOpen,
      setPropertiesOpen: s.setPropertiesOpen,
    })),
  );

  /**
   * How far the next offset grows or shrinks by, in mm.
   *
   * Component state rather than document state: it is how the operator is
   * working right now, not a property of the drawing, and putting it in the
   * document would mean it travelled to whoever opened the file next.
   */
  const [offsetDistance, setOffsetDistance] = React.useState(2);
  const [sweepWidthsText, setSweepWidthsText] = React.useState('10, 2');

  /*
    The *last* selected element, not the first one in document order. With a
    multiple selection the inspector edits the element you most recently
    clicked — that is the one the centre buttons move onto the first-selected
    element, and showing some other element's numbers while a different one
    jumps would be unreadable.
  */
  const selectedElement =
    document.elements.find((el) => el.id === selectedIds[selectedIds.length - 1]) ?? null;
  const anchorElement =
    selectedIds.length > 1
      ? document.elements.find((el) => el.id === selectedIds[0]) ?? null
      : null;

  const [lastSweepOwner, setLastSweepOwner] = React.useState<string | null>(null);
  const currentSweepOwner = selectedElement?.sweep ? `${selectedElement.id}:${selectedElement.sweep.widths.join(',')}` : null;
  if (currentSweepOwner !== lastSweepOwner) {
    setLastSweepOwner(currentSweepOwner);
    if (selectedElement?.sweep) {
      setSweepWidthsText(selectedElement.sweep.widths.join(', '));
    }
  }

  /*
    Layer, rotation, line thickness and machining apply to the *whole*
    selection. They used to go only to the last-clicked element, so moving ten
    parts onto the etch layer moved one, and the other nine were cut straight
    through — with the panel showing the one it had moved. Name, position,
    size and shape stay per element: ten parts given one name or one X is
    never what anyone meant.
  */
  const selectedEls = React.useMemo(() => {
    const byId = new Map(document.elements.map((el) => [el.id, el]));
    return selectedIds.map((id) => byId.get(id)).filter((el): el is EtchElement => !!el);
  }, [document.elements, selectedIds]);

  /**
   * Writes to every element in `targets`, as one undo step.
   *
   * `transient` is for number fields, which fire per keystroke: they write
   * without history and commit on blur, or typing "12.5" into ten elements
   * would leave forty entries on the undo stack.
   */
  const applyTo = (
    targets: EtchElement[],
    make: (el: EtchElement) => Partial<EtchElement>,
    transient = false,
  ) => {
    if (targets.length === 0) return;
    updateElements(
      targets.map((el) => ({ id: el.id, updates: make(el) })),
      transient,
    );
  };

  /** The value every target shares, or null when they differ — shown as "Mixed". */
  const sharedValue = <T,>(targets: EtchElement[], read: (el: EtchElement) => T): T | null => {
    if (targets.length === 0) return null;
    const first = read(targets[0]);
    return targets.every((el) => read(el) === first) ? first : null;
  };

  /*
    An eraser's stroke width is how much it rubs out, not a line thickness, so
    the field edits erasers or everything else according to which the
    last-clicked element is — never both at once.
  */
  const strokeTargets = selectedElement
    ? selectedEls.filter((el) => (el.type === 'erase') === (selectedElement.type === 'erase'))
    : [];
  const machiningTargets = selectedEls.filter(canBeStroked);
  const fillableTargets = machiningTargets.filter(canBeFilled);
  const filledTargets = machiningTargets.filter((el) => el.machining === 'filled');
  const wTargets = selectedEls.filter((el) => el.w !== undefined);
  const hTargets = selectedEls.filter((el) => el.h !== undefined);
  const rTargets = selectedEls.filter((el) => el.r !== undefined);
  const sidesTargets = selectedEls.filter((el) => el.sides !== undefined);
  const rx2Targets = selectedEls.filter((el) => el.rx2 !== undefined);
  const ry2Targets = selectedEls.filter((el) => el.ry2 !== undefined);
  const rectTargets = selectedEls.filter((el) => el.type === 'rect');
  const textTargets = selectedEls.filter((el) => el.type === 'text');
  const imageTargets = selectedEls.filter((el) => el.type === 'image');
  const allLocked = selectedEls.length > 0 && selectedEls.every((el) => el.locked);
  const allVisible = selectedEls.length > 0 && selectedEls.every((el) => el.visible !== false);
  const sharedLayerId = sharedValue(selectedEls, (el) => el.layerId);
  const sharedRotation = sharedValue(selectedEls, (el) => el.rotation ?? 0);
  const sharedStrokeWidth = sharedValue(strokeTargets, (el) => el.strokeWidth);
  const sharedMachining = sharedValue(machiningTargets, (el) => el.machining ?? 'outline');
  const sharedW = sharedValue(wTargets, (el) => round1(el.w!));
  const sharedH = sharedValue(hTargets, (el) => round1(el.h!));
  const sharedR = sharedValue(rTargets, (el) => round1(el.r!));
  const sharedSides = sharedValue(sidesTargets, (el) => el.sides!);
  const sharedRx2 = sharedValue(rx2Targets, (el) => round1(el.rx2!));
  const sharedRy2 = sharedValue(ry2Targets, (el) => round1(el.ry2!));
  const sharedCornerRadius = sharedValue(rectTargets, (el) => round1(el.rx || 0));
  const sharedFontSize = sharedValue(textTargets, (el) => round1(el.fontSize || 14));
  const sharedFontFamily = sharedValue(textTargets, (el) => el.fontFamily || 'Outfit');
  const sharedImageAngle = sharedValue(imageTargets, (el) => el.hatchAngle ?? 0);
  const sharedImagePitch = sharedValue(
    imageTargets,
    (el) => el.hatchSpacing ?? DEFAULT_SHADE_PITCH_MM,
  );
  const sharedHatchAngle = sharedValue(
    filledTargets,
    (el) => el.hatchAngle ?? document.defaultHatchAngle ?? DEFAULT_HATCH_ANGLE,
  );
  const sharedHatchSpacing = sharedValue(
    filledTargets,
    (el) => el.hatchSpacing ?? document.defaultHatchSpacing ?? DEFAULT_HATCH_SPACING,
  );
  const sharedHatchOutline = sharedValue(filledTargets, (el) => el.hatchOutline !== false);

  /**
   * What the selected shape element is, and how big.
   *
   * The radius is read off the element's own box when it carries no
   * `outerRadius`, which is every star drawn before the tool was parametric:
   * the dropdown has to turn one of those into a heart of the *same size*, not
   * of a default size.
   */
  const toolShapeInfo = SHAPE_KINDS.find((k) => k.id === shapeSettings.kind) ?? null;
  const shapeKind: ShapeKind = (selectedElement?.shape ?? 'star') as ShapeKind;
  const shapeInfo = SHAPE_KINDS.find((k) => k.id === shapeKind) ?? null;
  const shapeBox =
    selectedElement && selectedElement.shape && selectedElement.outerRadius === undefined
      ? getLocalBBox(selectedElement)
      : null;
  const shapeRadius =
    selectedElement?.outerRadius ?? (shapeBox ? Math.max(shapeBox.width, shapeBox.height) / 2 : 20);
  // Laser is the default target — most Etch documents are cut on one, and the
  // exporter treats an unset machine as a laser too.
  const machineKind = machineKindOf(document);
  const isLaser = machineKind === 'laser';
  const tools = toolCatalog(machineKind, cncTools);
  // How many tools this job actually calls for. One means the machine never
  // stops; two or more means the operator is standing there for each change,
  // which is worth saying before they start rather than after.
  const distinctTools = new Set(document.layers.map((l) => l.tool ?? DEFAULT_TOOL)).size;
  const material = findMaterial(document.material);
  const stockThickness = document.stockThickness ?? DEFAULT_STOCK_THICKNESS_MM;

  const asideRef = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    const syncInert = () => {
      const el = asideRef.current as (HTMLElement & { inert?: boolean }) | null;
      if (!el) return;
      const hiddenOnMobile = !isPropertiesOpen && window.innerWidth < 1024;
      el.inert = hiddenOnMobile;
    };
    syncInert();
    window.addEventListener('resize', syncInert);
    return () => window.removeEventListener('resize', syncInert);
  }, [isPropertiesOpen]);

  return (
    /*
      Below `lg` there is not room for a permanent 18rem column beside a
      drawing, so the inspector slides in over the canvas instead.

      Written as `max-lg:` overrides rather than as a mobile base with `lg:`
      restoring it, so that at desktop width this element carries exactly the
      classes it always did — no stray transform, which would otherwise make
      the aside a containing block and re-anchor the absolutely positioned
      dropdowns inside it.

      `absolute inset-y-0` against the workspace, not `fixed` at a measured
      offset: below `lg` the top and bottom bars wrap onto as many rows as
      their contents need, so their heights are not knowable here. Anything
      pinned to `top-14 bottom-8` would tuck under a two-row navbar the moment
      a preset name got longer.
    */
    <aside
      ref={asideRef}
      data-tour="right-layers"
      aria-label="Properties and Layers"
      className={`w-72 h-full min-h-0 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-l border-slate-200 dark:border-slate-800/80 flex flex-col z-20 select-none overflow-hidden transition-colors max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:h-auto max-lg:w-80 max-lg:max-w-[85vw] max-lg:shadow-2xl max-lg:transition-transform max-lg:duration-200 ${
        isPropertiesOpen ? 'max-lg:translate-x-0' : 'max-lg:translate-x-full max-lg:pointer-events-none max-lg:invisible'
      }`}
    >
      {/* Element Properties Header */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800/80 flex items-center justify-between gap-2">
        <h2 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-2">
          <SlidersHorizontal className="w-3.5 h-3.5 text-red-500" />
          <span>Properties Inspector</span>
        </h2>
        {/* The drawer covers the canvas, so it has to carry its own way out. */}
        <button
          type="button"
          onClick={() => setPropertiesOpen(false)}
          aria-label="Close properties inspector"
          className="lg:hidden p-1 -m-1 max-lg:min-h-9 max-lg:min-w-9 flex items-center justify-center rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          title="Close the properties inspector"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* The inspector body scrolls on its own so that however long a
          selection's fields get, the layer manager below stays on screen. */}
      <div className="flex-1 min-h-0 overflow-y-auto">
      {/*
        The eraser's own settings, shown the moment the tool is picked up.

        Which layer it will erase is the first question the tool raises and the
        one nothing on the canvas can answer, so it is asked here, up front and
        as a control rather than as a sentence. It used to say the name and
        point at the layer manager, which meant the target could only really be
        changed after the fact, by drawing a stroke and re-homing it — finding
        out where an eraser lands by making a mark and looking.
      */}
      {/*
        The shape tool's own panel, shown before anything is drawn.

        Which of eleven shapes the tool will produce is a question nothing on
        the canvas can answer, and the old answer — draw one and look — is the
        same mistake the eraser's target layer used to make. The preview under
        the cursor follows this too, so the drag shows the shape it is about to
        make rather than always a star.
      */}
      {activeTool === 'star' && (
        <div className="p-4 space-y-2 text-xs border-b border-slate-200 dark:border-slate-800/80">
          <h3 className="text-[10px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
            Shape Tool
          </h3>
          <div>
            <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
              Shape{' '}
              <InfoTooltip text="What the next drag will draw. The size comes from the drag; these are everything else about it, and every one of them stays editable after the shape exists." />
            </label>
            <select
              value={shapeSettings.kind}
              onChange={(e) => setShapeSettings({ kind: e.target.value as ShapeKind })}
              className={NUM_INPUT}
            >
              {SHAPE_KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
          </div>
          {toolShapeInfo?.countLabel && (
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                {toolShapeInfo.countLabel}
              </label>
              <NumberInput
                min={3}
                max={64}
                fallbackOnBlur={5}
                value={shapeSettings.pointsCount}
                onChange={(val) => setShapeSettings({ pointsCount: val ? Math.round(val) : 5 })}
                className={NUM_INPUT}
              />
            </div>
          )}
          {toolShapeInfo?.innerLabel && (
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                {toolShapeInfo.innerLabel} (% of size){' '}
                <InfoTooltip text="As a percentage rather than millimetres, because how big the shape will be is not decided until the drag has happened." />
              </label>
              <NumberInput
                min={1}
                max={99}
                step={5}
                fallbackOnBlur={40}
                value={Math.round(shapeSettings.innerRatio * 100)}
                onChange={(val) => setShapeSettings({ innerRatio: Math.min(0.99, Math.max(0.01, (val ?? 40) / 100)) })}
                className={NUM_INPUT}
              />
            </div>
          )}
        </div>
      )}

      {/* The paint bucket says where its fill will go, and is where you change
          it — the same as the eraser's "Erases On". The bucket always used the
          active layer (or fell back off a cut layer), but the active layer is
          only a faint highlight in the Layers panel, so with fills at several
          depths there was no telling which one a click would land on. */}
      {activeTool === 'fill' && (() => {
        const fillLayers = document.layers.filter((l) => canHoldFill(l.operation));
        const target = fillTargetLayerId(document, activeLayerId);
        const targetLayer = document.layers.find((l) => l.id === target);
        return (
          <div className="p-4 space-y-2 text-xs border-b border-slate-200 dark:border-slate-800/80">
            <h3 className="text-[10px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
              Fill
            </h3>
            {fillLayers.length > 0 ? (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                  Fills On{' '}
                  <InfoTooltip text="The layer a click fills onto. Its depth, power and hatch are what the fill is machined with. Only fill and etch layers are offered — a fill on a cut layer would go straight through." />
                </label>
                <select
                  value={target}
                  onChange={(e) => setActiveLayer(e.target.value)}
                  className="w-full mt-1 px-2 py-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100"
                >
                  {fillLayers.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.operation}
                      {!isLaser && isMachinedLayer(l) ? `, ${l.zDepth} mm deep` : ''})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-snug">
                No fill or etch layer, so fills land on
                {targetLayer ? ` "${targetLayer.name}"` : ' the active layer'}. Add a layer below and
                set it to Fill to keep fills off the cut.
              </p>
            )}
            <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
              Click inside a closed shape to fill it. Choosing a layer here also makes it the
              active layer in the Layers panel.
            </p>
          </div>
        );
      })()}

      {activeTool === 'erase' && (
        <div className="p-4 space-y-2 text-xs border-b border-slate-200 dark:border-slate-800/80">
          <h3 className="text-[10px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
            Eraser
          </h3>
          <div>
            <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
              Thickness (mm){' '}
              <InfoTooltip text="How wide a band the stroke masks. Nothing is cut at this width — it is what is left uncut." />
            </label>
            <NumberInput
              step={0.5}
              min={MIN_ERASER_WIDTH_MM}
              fallbackOnBlur={MIN_ERASER_WIDTH_MM}
              value={eraserWidth}
              onChange={(val) => setEraserWidth(val ?? MIN_ERASER_WIDTH_MM)}
              className={NUM_INPUT}
            />
          </div>
          <div>
            <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
              Erases On{' '}
              <InfoTooltip text="The layer this eraser masks. Everything on every other layer is left alone — and still machined." />
            </label>
            <select
              value={activeLayerId}
              onChange={(e) => setActiveLayer(e.target.value)}
              className="w-full mt-1 px-2 py-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100"
            >
              {document.layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.operation})
                </option>
              ))}
            </select>
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
            That layer only — anything on the others is untouched and still cut. The drawing
            underneath is untouched too: delete the eraser stroke and all of it is machined again.
            {document.snapToGrid && ' Snapping is on, so the stroke lands on the grid.'}
          </p>
        </div>
      )}

      {(activeTool === 'freehand' || activeTool === 'grid-freehand' || activeTool === 'bezier') && (() => {
        const activeBrush = BRUSH_PROFILES.find((p) => p.id === brushSettings.profile);
        return (
          <div className="p-4 space-y-2 text-xs border-b border-slate-200 dark:border-slate-800/80">
            <h3 className="text-[10px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
              {activeTool === 'bezier' ? 'Bezier Pen & Brush' : 'Pencil & Brush'}
            </h3>
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                Brush Profile{' '}
                <InfoTooltip text="Hairline draws an open path. Any other profile sweeps a closed variable-width outline along the stroke — and the centreline stays editable in the Node Editor afterwards." />
              </label>
              <select
                value={brushSettings.profile}
                onChange={(e) => setBrushSettings({ profile: e.target.value as BrushProfileId })}
                className={NUM_INPUT}
              >
                {BRUSH_PROFILES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            {brushSettings.profile !== 'none' && brushSettings.profile !== 'custom' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                    Brush Width (mm)
                  </label>
                  <NumberInput
                    step={0.5}
                    min={MIN_SWEEP_WIDTH_MM}
                    fallbackOnBlur={6}
                    value={brushSettings.widthMm}
                    onChange={(val) => setBrushSettings({ widthMm: val ?? 6 })}
                    className={NUM_INPUT}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                    Ends
                  </label>
                  <select
                    value={brushSettings.cap}
                    onChange={(e) => setBrushSettings({ cap: e.target.value as SweepCap })}
                    className={NUM_INPUT}
                  >
                    <option value="round">Round</option>
                    <option value="flat">Flat</option>
                  </select>
                </div>
              </div>
            )}
            {brushSettings.profile === 'custom' && (
              <div className="space-y-2">
                <div>
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                    Widths Along Stroke (mm)
                  </label>
                  <input
                    type="text"
                    value={brushSettings.customWidths}
                    onChange={(e) => setBrushSettings({ customWidths: e.target.value })}
                    placeholder="e.g. 6, 12, 5, 9, 0"
                    className={NUM_INPUT}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                    Ends
                  </label>
                  <select
                    value={brushSettings.cap}
                    onChange={(e) => setBrushSettings({ cap: e.target.value as SweepCap })}
                    className={NUM_INPUT}
                  >
                    <option value="round">Round</option>
                    <option value="flat">Flat</option>
                  </select>
                </div>
              </div>
            )}
            {activeTool === 'freehand' && (
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold flex items-center gap-1">
                    <span>Hand Smoothing</span>
                    <InfoTooltip text="Filters out hand tremor along the stroke and fits clean cubic Bézier curves. Set to 0 mm for raw unsmoothed points, or raise to 3–6 mm for steady calligraphy curves." />
                  </label>
                  <span className="text-[10px] font-mono text-slate-600 dark:text-slate-300">
                    {brushSettings.smoothingMm === 0 ? 'Off' : `${brushSettings.smoothingMm.toFixed(1)} mm`}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={8}
                  step={0.5}
                  value={brushSettings.smoothingMm}
                  onChange={(e) => setBrushSettings({ smoothingMm: parseFloat(e.target.value) })}
                  className="w-full mt-1 accent-red-500 cursor-pointer"
                />
              </div>
            )}
            {activeBrush?.hint && (
              <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                {activeBrush.hint}
              </p>
            )}
          </div>
        );
      })()}

      {selectedElement ? (
        <div className="p-4 space-y-4 text-xs">
          {/* Which of a multiple selection these fields are editing. Without
              this the panel silently speaks for one of several selected
              elements, and an edit lands somewhere the operator did not
              expect. */}
          {anchorElement && (
            <div className="px-2.5 py-1.5 rounded bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-[10px] text-slate-600 dark:text-slate-400 leading-relaxed">
              {selectedIds.length} selected — editing{' '}
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {selectedElement.name}
              </span>
              , aligning to{' '}
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {anchorElement.name}
              </span>
              . Shared dimensions, layer, rotation, line thickness and machining apply across all{' '}
              {selectedIds.length}.
            </div>
          )}

          {/* Element Name + Batch Visibility / Lock */}
          <div>
            <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Element Name</label>
            <div className="mt-1 flex items-center gap-1.5">
              <input
                type="text"
                value={selectedElement.name}
                onChange={(e) => updateElement(selectedElement.id, { name: e.target.value }, true)}
                onBlur={commitHistory}
                className="flex-1 min-w-0 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono focus:outline-none focus:border-red-500"
              />
              <button
                type="button"
                aria-label={allVisible ? 'Hide selected' : 'Show selected'}
                aria-pressed={allVisible}
                onClick={() => applyTo(selectedEls, () => ({ visible: !allVisible }))}
                title={
                  selectedEls.length > 1
                    ? allVisible
                      ? `Hide all ${selectedEls.length} selected elements`
                      : `Show all ${selectedEls.length} selected elements`
                    : allVisible
                      ? 'Hide element'
                      : 'Show element'
                }
                className="p-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
              >
                {allVisible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-slate-400" />}
              </button>
              <button
                type="button"
                aria-label={allLocked ? 'Unlock selected' : 'Lock selected'}
                aria-pressed={allLocked}
                onClick={() => applyTo(selectedEls, () => ({ locked: !allLocked }))}
                title={
                  selectedEls.length > 1
                    ? allLocked
                      ? `Unlock all ${selectedEls.length} selected elements`
                      : `Lock all ${selectedEls.length} selected elements`
                    : allLocked
                      ? 'Unlock element'
                      : 'Lock element'
                }
                className={`p-1.5 border rounded cursor-pointer transition-colors ${
                  allLocked
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/25'
                    : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {allLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* What the shape *is* to the machine — its layer, angle, line and
              machining — comes straight after its name: it is what most edits
              are for. Position and size next, then the occasional tools. */}
          {/* Layer assignment — elements were stuck on whatever layer they were
              drawn on, with no way to move them between cut and etch. */}
          <div>
            <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Layer</label>
            <select
              value={sharedLayerId ?? ''}
              onChange={(e) => applyTo(selectedEls, () => ({ layerId: e.target.value }))}
              className="w-full mt-1 px-2 py-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100"
            >
              {sharedLayerId === null && (
                <option value="" disabled>
                  Mixed — pick one to move all {selectedEls.length}
                </option>
              )}
              {document.layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.operation})
                </option>
              ))}
            </select>
          </div>

          {/* Rotation & Stroke Width */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Rotation (deg)</label>
              <NumberInput
                value={sharedRotation}
                placeholder="Mixed"
                allowEmpty={sharedRotation === null}
                onChange={(val) => {
                  // Empty is "leave them as they are": tabbing through a Mixed
                  // field must not square every part up to 0.
                  if (val === undefined && sharedRotation === null) return;
                  applyTo(selectedEls, () => ({ rotation: val ?? 0 }), true);
                }}
                onCommit={commitHistory}
                className="w-full mt-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                {selectedElement.type === 'erase' ? (
                  <>
                    Eraser Width (mm){' '}
                    <InfoTooltip text="How wide a band this stroke masks out of its layer. Widening it rubs out more; nothing underneath is changed either way." />
                  </>
                ) : (
                  <>
                    Line Thickness (mm){' '}
                    <InfoTooltip text="Visual stroke width on canvas. Tool diameter determines physical cut width." />
                  </>
                )}
              </label>
              <NumberInput
                step={0.1}
                min={0.1}
                fallbackOnBlur={sharedStrokeWidth === null ? undefined : 0.1}
                value={sharedStrokeWidth}
                placeholder="Mixed"
                allowEmpty={sharedStrokeWidth === null}
                onChange={(val) => {
                  if (val === undefined && sharedStrokeWidth === null) return;
                  applyTo(strokeTargets, () => ({ strokeWidth: val ?? 0.1 }), true);
                }}
                onCommit={commitHistory}
                className="w-full mt-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
          </div>

          {/* Machining mode: trace the edge, engrave the interior, or cut the
              line at the width it was drawn. */}
          {machiningTargets.length > 0 && (
            <div className="space-y-2">
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                Machining
              </label>
              <div
                className={`grid ${
                  fillableTargets.length > 0 ? 'grid-cols-3' : 'grid-cols-2'
                } gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700`}
              >
                {(fillableTargets.length > 0
                  ? (['outline', 'filled', 'stroked'] as const)
                  : (['outline', 'stroked'] as const)
                ).map((mode) => {
                  const active = sharedMachining === mode;
                  // "Filled" goes only to the shapes that have an interior to
                  // hatch; an open line in the selection keeps what it had.
                  const targets = mode === 'filled' ? fillableTargets : machiningTargets;
                  return (
                    <button
                      key={mode}
                      onClick={() =>
                        applyTo(targets, (el) => ({
                          machining: mode,
                          hatchAngle: el.hatchAngle ?? document.defaultHatchAngle ?? DEFAULT_HATCH_ANGLE,
                          hatchSpacing: el.hatchSpacing ?? document.defaultHatchSpacing ?? DEFAULT_HATCH_SPACING,
                        }))
                      }
                      title={
                        mode === 'filled' && fillableTargets.length < machiningTargets.length
                          ? `Fills the ${fillableTargets.length} closed shapes; open lines have no inside to fill`
                          : undefined
                      }
                      className={`py-1 rounded-md font-semibold capitalize transition-colors cursor-pointer ${
                        active
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      {mode}
                    </button>
                  );
                })}
              </div>

              {sharedMachining === 'stroked' && (
                <p className="pl-2 border-l-2 border-slate-200 dark:border-slate-700 text-[10px] leading-snug text-slate-500 dark:text-slate-400">
                  Cut as a band {sharedStrokeWidth ?? selectedElement.strokeWidth ?? 0} mm wide, in passes laid side by
                  side. Set the width under Stroke, above. This is area work — it takes
                  proportionally longer than scoring the line once.
                </p>
              )}

              {filledTargets.length > 0 && (
                <div className="space-y-2 pl-2 border-l-2 border-slate-200 dark:border-slate-700">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                        Hatch Angle <InfoTooltip text="Scanline angle (in degrees) used for raster engrave fill paths." />
                      </label>
                      <NumberInput
                        step={5}
                        value={sharedHatchAngle}
                        placeholder="Mixed"
                        allowEmpty={sharedHatchAngle === null}
                        onChange={(val) => {
                          if (val === undefined && sharedHatchAngle === null) return;
                          applyTo(filledTargets, () => ({ hatchAngle: val ?? 0 }), true);
                        }}
                        onCommit={commitHistory}
                        className={NUM_INPUT}
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                        Spacing (mm) <InfoTooltip text="Distance between parallel raster passes. Match tool/beam diameter for 100% overlap coverage." />
                      </label>
                      <NumberInput
                        step={0.05}
                        min={0.02}
                        fallbackOnBlur={sharedHatchSpacing === null ? undefined : 0.02}
                        value={sharedHatchSpacing}
                        placeholder="Mixed"
                        allowEmpty={sharedHatchSpacing === null}
                        onChange={(val) => {
                          if (val === undefined && sharedHatchSpacing === null) return;
                          applyTo(filledTargets, () => ({ hatchSpacing: val ?? 0.02 }), true);
                        }}
                        onCommit={commitHistory}
                        className={NUM_INPUT}
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sharedHatchOutline !== false}
                      ref={(input) => {
                        if (input) input.indeterminate = sharedHatchOutline === null;
                      }}
                      onChange={(e) =>
                        applyTo(filledTargets, () => ({ hatchOutline: e.target.checked }))
                      }
                      className="w-3.5 h-3.5 accent-red-500 rounded cursor-pointer"
                    />
                    <span>Also cut the outline</span>
                  </label>
                  <p className="text-[10px] text-slate-400 dark:text-slate-500 leading-snug">
                    Tip: set spacing near your beam or bit width for solid coverage.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Position & Size */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">X Position (mm)</label>
              <NumberInput
                value={round1(selectedElement.x)}
                onChange={(val) => updateElement(selectedElement.id, { x: val ?? 0 }, true)}
                onCommit={commitHistory}
                className="w-full mt-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Y Position (mm)</label>
              <NumberInput
                value={round1(selectedElement.y)}
                onChange={(val) => updateElement(selectedElement.id, { y: val ?? 0 }, true)}
                onCommit={commitHistory}
                className="w-full mt-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
            {/*
              Centring is on bed boxes, not on `x`/`y`, so a rotated shape
              lands where it looks centred rather than where its origin
              happens to be. With more than one element selected the target is
              the first-selected element's middle rather than the stock's. The
              keyboard does the same thing: H and V in App.tsx call the same
              store action.
            */}
            <div className="col-span-2 flex gap-2">
              <button
                onClick={() => centerSelected('horizontal')}
                className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                title={
                  anchorElement
                    ? `Centre horizontally on ${anchorElement.name} (H)`
                    : 'Centre horizontally on the stock (H)'
                }
              >
                <AlignHorizontalJustifyCenter className="w-3.5 h-3.5" />
                Center H
              </button>
              <button
                onClick={() => centerSelected('vertical')}
                className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                title={
                  anchorElement
                    ? `Centre vertically on ${anchorElement.name} (V)`
                    : 'Centre vertically on the stock (V)'
                }
              >
                <AlignVerticalJustifyCenter className="w-3.5 h-3.5" />
                Center V
              </button>
            </div>

            {/*
              Make Pretty. Offered from one shape upwards: with one selected it
              is "what was this circle trying to be", and with several it is
              also "these were meant to match, and to be arranged".

              No options and no dialog. Everything it needs — how much wobble to
              take out, what counts as the same shape, what counts as the same
              size — scales off the drawing itself, and a slider for any of it
              would be asking the operator a question the geometry has already
              answered. It says what it did afterwards instead, and it is one
              undo.
            */}
            <div className="col-span-2">
              <button
                onClick={beautifySelected}
                className="w-full flex items-center justify-center gap-1.5 px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                title={
                  selectedIds.length > 1
                    ? 'Straighten and smooth these shapes, match the ones that are the same, and even up how they are arranged'
                    : 'Straighten and smooth this shape — a drawn circle becomes a circle, a drawn box becomes a rectangle'
                }
              >
                <Wand2 className="w-3.5 h-3.5" />
                Make Pretty
              </button>
              {beautifyNotice && (
                <div className="mt-1.5 flex items-start gap-1.5 text-[10px] text-slate-600 dark:text-slate-400">
                  <Wand2 className="w-3 h-3 shrink-0 mt-px" />
                  <span>{beautifyNotice}</span>
                </div>
              )}
            </div>

            {/*
              Offset: grow or shrink by a distance, as a new shape alongside the
              original.

              Not the same thing as the width and height fields below, and the
              difference is worth stating in the tooltip: scaling a 100 x 20 mm
              plate to 110 wide makes it 22 tall, while growing it by 5 makes it
              110 x 30. One keeps proportions, the other keeps wall thicknesses
              and clearances — which is what an inlay, a press fit or a sticker
              cut line is asking for.

              Two buttons rather than a signed number, because "shrink by -3" is
              a sentence people get backwards, and getting it backwards here
              makes a part that does not fit.
            */}
            <div className="col-span-2">
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                Inset / Outset (mm)
              </label>
              <div className="mt-1 flex gap-1">
                <NumberInput
                  min={0.01}
                  step={0.5}
                  fallbackOnBlur={2}
                  value={offsetDistance}
                  onChange={(val) => setOffsetDistance(val ?? 2)}
                  className="w-16 px-2 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono"
                />
                <button
                  onClick={() => offsetSelected(Math.abs(offsetDistance))}
                  className="flex-1 flex items-center justify-center gap-1 px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                  title={`Outset: a new outline ${Math.abs(offsetDistance)} mm outside this one. Every edge moves out by the same distance, so corners and wall thicknesses are kept — which is what scaling with the Width and Height fields does not do. Select a shape and the holes in it together and the holes are offset as holes.`}
                >
                  <Expand className="w-3.5 h-3.5" />
                  Outset
                </button>
                <button
                  onClick={() => offsetSelected(-Math.abs(offsetDistance))}
                  className="flex-1 flex items-center justify-center gap-1 px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                  title={`Inset: a new outline ${Math.abs(offsetDistance)} mm inside this one — for a pocket a part drops into, or a press fit.`}
                >
                  <Shrink className="w-3.5 h-3.5" />
                  Inset
                </button>
              </div>
              {offsetNotice && (
                <div className="mt-1.5 flex items-start gap-1.5 text-[10px] text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="w-3 h-3 shrink-0 mt-px" />
                  <span>{offsetNotice}</span>
                </div>
              )}
            </div>

            {/*
              Brush / Sweep a variable-width body along a curve — a snake, a
              tentacle, a tapered ribbon or horn. Offered whenever a curve or an
              already-swept path is selected; the spine stays live for the Node
              Editor and Hairline / Unsweep gives the open curve back.
            */}
            {selectedEls.some(canSweepElement) && (() => {
              const detected = detectBrushProfile(selectedElement?.sweep?.widths);
              const currentCap: SweepCap = selectedElement?.sweep?.cap ?? 'round';
              return (
                <div className="col-span-2 space-y-1.5">
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold flex items-center gap-1">
                    <span>Brush / Sweep Profile</span>
                    <InfoTooltip text="Pick a preset brush profile or enter custom widths in mm from start to end — e.g. '10, 2' for a taper, or '6, 12, 5, 9, 0' for a snake's neck, head, neck, body and pointed tail. The Node Editor bends the spine down the middle live, and Hairline / Unsweep restores the open curve." />
                  </label>
                  <div className="flex gap-1">
                    <select
                      value={detected.profile}
                      onChange={(e) => {
                        const nextProfile = e.target.value as BrushProfileId;
                        if (nextProfile === 'none') {
                          unsweepSelected();
                          return;
                        }
                        const widths = widthsForBrushProfile(
                          nextProfile,
                          detected.widthMm,
                          sweepWidthsText,
                        );
                        if (widths) {
                          setSweepWidthsText(widths.join(', '));
                          sweepSelected(widths, currentCap, brushSettings.smoothingMm);
                        }
                      }}
                      className="flex-1 min-w-0 px-2 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 text-xs"
                    >
                      {BRUSH_PROFILES.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={currentCap}
                      onChange={(e) => {
                        const nextCap = e.target.value as SweepCap;
                        if (selectedElement?.sweep) {
                          sweepSelected(selectedElement.sweep.widths, nextCap);
                        }
                      }}
                      title="How non-zero ends of the swept stroke are capped"
                      className="w-20 px-1.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 text-xs"
                    >
                      <option value="round">Round</option>
                      <option value="flat">Flat</option>
                    </select>
                  </div>
                  <div className="flex gap-1">
                    <input
                      type="text"
                      value={sweepWidthsText}
                      onChange={(e) => setSweepWidthsText(e.target.value)}
                      onBlur={() => sweepSelected(sweepWidthsText, currentCap, brushSettings.smoothingMm)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') sweepSelected(sweepWidthsText, currentCap, brushSettings.smoothingMm);
                      }}
                      placeholder="Widths in mm, e.g. 6, 12, 5, 9, 0"
                      className="flex-1 min-w-0 px-2 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono text-xs"
                    />
                    <button
                      onClick={() => sweepSelected(sweepWidthsText, currentCap, brushSettings.smoothingMm)}
                      className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                      title="Sweep these widths (mm) along the curve from start to end"
                    >
                      {selectedEls.some((el) => !!el.sweep) ? 'Re-sweep' : 'Sweep'}
                    </button>
                    {selectedEls.some((el) => !!el.sweep) && (
                      <button
                        onClick={unsweepSelected}
                        className="px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                        title="Restore the swept shape back to its open spine curve"
                      >
                        Unsweep
                      </button>
                    )}
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold flex items-center gap-1">
                        <span>Spine Smoothing</span>
                        <InfoTooltip text="Smooth out hand wobble along the spine curve when sweeping or re-sweeping." />
                      </label>
                      <span className="text-[10px] font-mono text-slate-600 dark:text-slate-300">
                        {brushSettings.smoothingMm === 0 ? 'Off' : `${brushSettings.smoothingMm.toFixed(1)} mm`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={8}
                      step={0.5}
                      value={brushSettings.smoothingMm}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        setBrushSettings({ smoothingMm: val });
                        if (selectedElement?.sweep) {
                          sweepSelected(selectedElement.sweep.widths, currentCap, val);
                        }
                      }}
                      className="w-full mt-0.5 accent-red-500 cursor-pointer"
                    />
                  </div>
                  {sweepNotice && (
                    <div className="mt-1.5 flex items-start gap-1.5 text-[10px] text-amber-700 dark:text-amber-400">
                      <AlertTriangle className="w-3 h-3 shrink-0 mt-px" />
                      <span>{sweepNotice}</span>
                    </div>
                  )}
                </div>
              );
            })()}

            {/*
              Boolean combining. Only offered with two or more selected, because
              with one shape there is nothing to combine it with and a row of
              dead buttons reads as a broken feature.

              The wording says which shape is the base rather than leaving it to
              be discovered: "subtract" is the only one where the order matters,
              and getting it backwards silently deletes the wrong shape.
            */}
            {selectedIds.length > 1 && (
              <div className="col-span-2">
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold flex items-center gap-1">
                  <span>Combine Shapes</span>
                  <DocsInfoButton tab="combine" size="w-3 h-3" />
                </label>
                <div className="grid grid-cols-2 gap-1 mt-1">
                  {(['union', 'subtract', 'intersect', 'exclude'] as const).map((op) => (
                    <button
                      key={op}
                      onClick={() => combineSelected(op)}
                      className="flex items-center justify-center gap-1.5 px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                      title={COMBINE_HINT[op](anchorElement?.name ?? 'the first shape')}
                    >
                      {BOOLEAN_OP_LABEL[op]}
                    </button>
                  ))}
                  <button
                    onClick={papercutSelected}
                    className="col-span-2 flex items-center justify-center gap-1.5 px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded text-[10px] uppercase font-semibold text-slate-600 dark:text-slate-300 cursor-pointer transition-colors"
                    title={`Fretwork (papercut, filigree): cut away everything inside ${anchorElement?.name ?? 'the first shape'} except the other shapes, which are kept — lace, a scroll-saw panel, a shadow-box layer. Lines become strands. Anything that would fall out is bridged on, and gaps too narrow to cut are filled in.`}
                  >
                    Fretwork
                  </button>
                </div>
                {combineNotice && (
                  <div className="mt-1.5 flex items-start gap-1.5 text-[10px] text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="w-3 h-3 shrink-0 mt-px" />
                    <span>{combineNotice}</span>
                  </div>
                )}
              </div>
            )}
            {wTargets.length > 0 && (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Width (mm)</label>
                <NumberInput
                  min={0.1}
                  fallbackOnBlur={sharedW === null ? undefined : 5}
                  value={sharedW}
                  placeholder="Mixed"
                  allowEmpty={sharedW === null}
                  onChange={(val) => {
                    if (val === undefined && sharedW === null) return;
                    applyTo(wTargets, () => ({ w: val ?? 5 }), true);
                  }}
                  onCommit={commitHistory}
                  className="w-full mt-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono"
                />
              </div>
            )}
            {hTargets.length > 0 && (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Height (mm)</label>
                <NumberInput
                  min={0.1}
                  fallbackOnBlur={sharedH === null ? undefined : 5}
                  value={sharedH}
                  placeholder="Mixed"
                  allowEmpty={sharedH === null}
                  onChange={(val) => {
                    if (val === undefined && sharedH === null) return;
                    applyTo(hTargets, () => ({ h: val ?? 5 }), true);
                  }}
                  onCommit={commitHistory}
                  className="w-full mt-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono"
                />
              </div>
            )}
          </div>

          {/* Type-specific size fields — the SE handle is not the only way to
              set a radius, and circles/polygons have no w/h at all. */}
          <div className="grid grid-cols-2 gap-2">
            {rTargets.length > 0 && (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Radius (mm)</label>
                <NumberInput
                  step={0.5}
                  min={0.1}
                  fallbackOnBlur={sharedR === null ? undefined : 0.1}
                  value={sharedR}
                  placeholder="Mixed"
                  allowEmpty={sharedR === null}
                  onChange={(val) => {
                    if (val === undefined && sharedR === null) return;
                    applyTo(rTargets, () => ({ r: val ?? 0.1 }), true);
                  }}
                  onCommit={commitHistory}
                  className={NUM_INPUT}
                />
              </div>
            )}
            {/*
              The shape tool's dropdown. A star, a heart, a gear and a crescent
              are one tool with one pair of numbers, so this is a list rather
              than eleven buttons in the toolbar.

              Changing anything here clears any baked path the element carries.
              A star drawn before the tool was parametric has its outline
              written into `d`, which wins over the numbers — so without the
              clear, the dropdown would appear to do nothing on exactly the
              shapes people have already drawn.
            */}
            {selectedElement.type === 'star' && (
              <>
                <div className="col-span-2">
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                    Shape
                  </label>
                  <select
                    value={selectedElement.shape ?? 'star'}
                    onChange={(e) => {
                      const kind = e.target.value as ShapeKind;
                      updateElement(selectedElement.id, {
                        shape: kind,
                        d: undefined,
                        ...defaultsFor(kind, shapeRadius),
                      });
                      commitHistory();
                    }}
                    className={NUM_INPUT}
                  >
                    {SHAPE_KINDS.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                    Size (mm)
                  </label>
                  <NumberInput
                    step={1}
                    min={0.5}
                    fallbackOnBlur={20}
                    value={round1(shapeRadius * 2)}
                    onChange={(val) => {
                      const nextOuter = Math.max(0.25, (val ?? 40) / 2);
                      updateElement(selectedElement.id, {
                        d: undefined,
                        shape: shapeKind,
                        outerRadius: nextOuter,
                        innerRadius:
                          selectedElement.innerRadius !== undefined
                            ? selectedElement.innerRadius * (nextOuter / shapeRadius)
                            : undefined,
                      }, true);
                    }}
                    onCommit={commitHistory}
                    className={NUM_INPUT}
                  />
                </div>
                {shapeInfo?.countLabel && (
                  <div>
                    <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                      {shapeInfo.countLabel}
                    </label>
                    <NumberInput
                      min={3}
                      max={64}
                      fallbackOnBlur={5}
                      value={selectedElement.pointsCount ?? defaultsFor(shapeKind, shapeRadius).pointsCount ?? 5}
                      onChange={(val) =>
                        updateElement(selectedElement.id, {
                          d: undefined,
                          shape: shapeKind,
                          outerRadius: shapeRadius,
                          pointsCount: val ? Math.round(val) : 5,
                        }, true)
                      }
                      onCommit={commitHistory}
                      className={NUM_INPUT}
                    />
                  </div>
                )}
                {shapeInfo?.innerLabel && (
                  <div className={shapeInfo.countLabel ? '' : 'col-span-1'}>
                    <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                      {shapeInfo.innerLabel} (mm)
                    </label>
                    <NumberInput
                      step={0.5}
                      min={0.1}
                      fallbackOnBlur={round1(shapeRadius * 0.4)}
                      value={round1(
                        selectedElement.innerRadius ??
                          defaultsFor(shapeKind, shapeRadius).innerRadius ??
                          shapeRadius * 0.4
                      )}
                      onChange={(val) =>
                        updateElement(selectedElement.id, {
                          d: undefined,
                          shape: shapeKind,
                          outerRadius: shapeRadius,
                          innerRadius: val ?? shapeRadius * 0.4,
                        }, true)
                      }
                      onCommit={commitHistory}
                      className={NUM_INPUT}
                    />
                  </div>
                )}
              </>
            )}
            {sidesTargets.length > 0 && (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Sides</label>
                <NumberInput
                  min={3}
                  max={64}
                  fallbackOnBlur={sharedSides === null ? undefined : 3}
                  value={sharedSides}
                  placeholder="Mixed"
                  allowEmpty={sharedSides === null}
                  onChange={(val) => {
                    if (val === undefined && sharedSides === null) return;
                    applyTo(sidesTargets, () => ({ sides: val ? Math.round(val) : 3 }), true);
                  }}
                  onCommit={commitHistory}
                  className={NUM_INPUT}
                />
              </div>
            )}
            {rx2Targets.length > 0 && (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Radius X (mm)</label>
                <NumberInput
                  step={0.5}
                  min={0.1}
                  fallbackOnBlur={sharedRx2 === null ? undefined : 0.1}
                  value={sharedRx2}
                  placeholder="Mixed"
                  allowEmpty={sharedRx2 === null}
                  onChange={(val) => {
                    if (val === undefined && sharedRx2 === null) return;
                    applyTo(rx2Targets, () => ({ rx2: val ?? 0.1 }), true);
                  }}
                  onCommit={commitHistory}
                  className={NUM_INPUT}
                />
              </div>
            )}
            {ry2Targets.length > 0 && (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Radius Y (mm)</label>
                <NumberInput
                  step={0.5}
                  min={0.1}
                  fallbackOnBlur={sharedRy2 === null ? undefined : 0.1}
                  value={sharedRy2}
                  placeholder="Mixed"
                  allowEmpty={sharedRy2 === null}
                  onChange={(val) => {
                    if (val === undefined && sharedRy2 === null) return;
                    applyTo(ry2Targets, () => ({ ry2: val ?? 0.1 }), true);
                  }}
                  onCommit={commitHistory}
                  className={NUM_INPUT}
                />
              </div>
            )}
            {rectTargets.length > 0 && (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                  Corner Radius <InfoTooltip text="Rounds rectangle corners to specified radius (mm)." />
                </label>
                <NumberInput
                  step={0.5}
                  min={0}
                  fallbackOnBlur={sharedCornerRadius === null ? undefined : 0}
                  value={sharedCornerRadius}
                  placeholder="Mixed"
                  allowEmpty={sharedCornerRadius === null}
                  onChange={(val) => {
                    if (val === undefined && sharedCornerRadius === null) return;
                    applyTo(rectTargets, () => ({ rx: val ?? 0 }), true);
                  }}
                  onCommit={commitHistory}
                  className={NUM_INPUT}
                />
              </div>
            )}
            {textTargets.length > 0 && (
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Font Size (mm)</label>
                <NumberInput
                  step={1}
                  min={1}
                  fallbackOnBlur={sharedFontSize === null ? undefined : 14}
                  value={sharedFontSize}
                  placeholder="Mixed"
                  allowEmpty={sharedFontSize === null}
                  onChange={(val) => {
                    if (val === undefined && sharedFontSize === null) return;
                    applyTo(textTargets, () => ({ fontSize: val ?? 1 }), true);
                  }}
                  onCommit={commitHistory}
                  className={NUM_INPUT}
                />
              </div>
            )}
          </div>

          {/* Vector Text Content & Font Family */}
          {textTargets.length > 0 && (
            <>
              {selectedElement.type === 'text' && (
                <div>
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Text Content</label>
                  <input
                    type="text"
                    value={selectedElement.text || ''}
                    onChange={(e) => updateElement(selectedElement.id, { text: e.target.value }, true)}
                    onBlur={commitHistory}
                    className="w-full mt-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-sans"
                  />
                </div>
              )}
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Google Font</label>
                <FontPicker
                  value={sharedFontFamily ?? selectedElement.fontFamily ?? 'Outfit'}
                  onChange={(family) => applyTo(textTargets, () => ({ fontFamily: family }))}
                />
              </div>
            </>
          )}

          {/* Text on Path options */}
          {selectedElement.type === 'text' && (
            <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold flex items-center gap-1">
                  <Route className="w-3.5 h-3.5 text-cyan-500" />
                  <span>Text on Path</span>
                </label>
                {selectedElement.textPathId && (
                  <button
                    onClick={() => updateElement(selectedElement.id, { textPathId: undefined, textPathOffset: 0 })}
                    className="text-[10px] text-red-500 hover:text-red-600 font-semibold cursor-pointer"
                  >
                    Detach
                  </button>
                )}
              </div>

              <div>
                <select
                  value={selectedElement.textPathId || ''}
                  onChange={(e) => updateElement(selectedElement.id, { textPathId: e.target.value || undefined })}
                  className="w-full px-2 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 text-xs cursor-pointer"
                >
                  <option value="">None (Straight line)</option>
                  {document.elements
                    .filter((e) => ['bezier', 'path', 'freehand', 'line', 'polygon', 'star'].includes(e.type) && e.id !== selectedElement.id)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name} ({e.type})
                      </option>
                    ))}
                </select>
              </div>

              {selectedElement.textPathId && (
                <div className="space-y-2 pt-1 border-t border-slate-200 dark:border-slate-700/60">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Start Offset (mm)</label>
                      <NumberInput
                        step={1}
                        value={selectedElement.textPathOffset || 0}
                        onChange={(val) => updateElement(selectedElement.id, { textPathOffset: val ?? 0 }, true)}
                        onCommit={commitHistory}
                        className="w-full mt-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Side</label>
                      <select
                        value={selectedElement.textPathSide || 'above'}
                        onChange={(e) => updateElement(selectedElement.id, { textPathSide: e.target.value as 'above' | 'below' })}
                        className="w-full mt-1 px-2 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100 text-xs cursor-pointer"
                      >
                        <option value="above">Above Path</option>
                        <option value="below">Below Path</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Alignment</label>
                    <div className="grid grid-cols-3 gap-1 mt-1">
                      {(['left', 'center', 'right'] as const).map((align) => (
                        <button
                          key={align}
                          onClick={() => updateElement(selectedElement.id, { textPathAlign: align })}
                          className={`py-1 text-[10px] font-semibold capitalize rounded border cursor-pointer ${
                            (selectedElement.textPathAlign || 'left') === align
                              ? 'bg-cyan-500/20 border-cyan-500 text-cyan-600 dark:text-cyan-400'
                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {align}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Machinability of text: outlines are what actually gets cut. */}
          {selectedElement.type === 'text' && (
            <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 space-y-2">
              <div className="flex items-center gap-1.5">
                {hasFreshOutline(selectedElement) ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                      Vectorized — ready to cut
                    </span>
                  </>
                ) : isVectorizing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
                    <span className="text-slate-600 dark:text-slate-300">Converting to outlines…</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span className="text-amber-700 dark:text-amber-400 font-semibold">
                      Not vectorized — will not cut
                    </span>
                  </>
                )}
              </div>

              {textVectorizeError && !hasFreshOutline(selectedElement) && (
                <p className="text-[10px] text-red-600 dark:text-red-400 leading-snug">
                  {textVectorizeError}
                </p>
              )}

              <div className="flex gap-1.5">
                <button
                  onClick={() => vectorizeText([selectedElement.id])}
                  disabled={isVectorizing}
                  className="flex-1 py-1 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 rounded font-semibold disabled:opacity-40 transition-colors cursor-pointer"
                >
                  {hasFreshOutline(selectedElement) ? 'Re-vectorize' : 'Convert to Outlines'}
                </button>
                <label
                  className="px-2 py-1 bg-slate-200/60 dark:bg-slate-700/60 hover:bg-slate-300/60 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 rounded font-semibold text-slate-600 dark:text-slate-300 focus-within:ring-2 focus-within:ring-cyan-500 cursor-pointer flex items-center"
                  title="Use a font file from disk (.ttf, .otf, .woff2) — needed for fonts Google does not serve, or when offline"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <input
                    type="file"
                    accept=".ttf,.otf,.woff2"
                    aria-label="Upload local font file (.ttf, .otf, .woff2)"
                    className="sr-only"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      await registerLocalFont(
                        selectedElement.fontFamily || 'Outfit',
                        await file.arrayBuffer()
                      );
                      await vectorizeText([selectedElement.id]);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>
          )}

          {/* A shaded image: the sweep, not the shape. Angle and pitch are the
              hatch fields, because sweeping a picture and sweeping a fill are
              the same motion — what differs is that here the tone varies along
              the sweep instead of being one setting for all of it. */}
          {imageTargets.length > 0 && (
            <div className="space-y-2">
              <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                Shading
              </label>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                    Sweep Angle <InfoTooltip text="Direction the machine sweeps across the picture, in degrees. 0 is left-to-right." />
                  </label>
                  <NumberInput
                    step={5}
                    value={sharedImageAngle}
                    placeholder="Mixed"
                    allowEmpty={sharedImageAngle === null}
                    onChange={(val) => {
                      if (val === undefined && sharedImageAngle === null) return;
                      applyTo(imageTargets, () => ({ hatchAngle: val ?? 0 }), true);
                    }}
                    onCommit={commitHistory}
                    className={NUM_INPUT}
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">
                    Pitch (mm) <InfoTooltip text="Distance between sweeps. Finer resolves more tone and takes proportionally longer — halving it doubles the job." />
                  </label>
                  <NumberInput
                    step={0.05}
                    min={0.02}
                    fallbackOnBlur={sharedImagePitch === null ? undefined : 0.02}
                    value={sharedImagePitch}
                    placeholder="Mixed"
                    allowEmpty={sharedImagePitch === null}
                    onChange={(val) => {
                      if (val === undefined && sharedImagePitch === null) return;
                      applyTo(
                        imageTargets,
                        () => ({ hatchSpacing: val ?? DEFAULT_SHADE_PITCH_MM }),
                        true,
                      );
                    }}
                    onCommit={commitHistory}
                    className={NUM_INPUT}
                  />
                </div>
              </div>
              <p className="text-[10px] text-slate-400 dark:text-slate-500 leading-snug">
                {isLaser
                  ? 'Black burns at the layer\u2019s power; lighter greys burn proportionally less. It needs a Shade layer — anywhere else it will not be machined.'
                  : 'Black carves to the layer\u2019s depth; lighter greys stay nearer the surface. It needs a Shade layer — anywhere else it will not be machined.'}
              </p>
            </div>
          )}

          {/* Copies by rotation, reflection or translation — see SymmetryPanel. */}
          <SymmetryPanel />
          {/* Lace and the tiled textures — see FillPanel. */}
          <FillPanel />
        </div>
      ) : activeTool === 'erase' || activeTool === 'star' || activeTool === 'fill' ? null : (
        <div className="p-6 text-center text-slate-400 dark:text-slate-500 text-xs">
          Select any element on the canvas to inspect and edit properties.
        </div>
      )}
      </div>

      {/* What each shape is part of, between "what is this shape" above and
          "what does the machine do to it" below. */}
      <ObjectsPanel />

      {/* Layer Manager */}
      <div className="shrink-0 max-h-[45%] overflow-y-auto border-t border-slate-200 dark:border-slate-800/80 p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-2">
            <Layers className="w-3.5 h-3.5 text-cyan-500" />
            <span>Operation Layers</span>
          </h3>
          <button
            type="button"
            aria-label="Add layer"
            onClick={() =>
              addLayer({
                name: 'New Cut Layer',
                color: '#ec4899',
                operation: 'cut',
                visible: true,
                locked: false,
                speed: 600,
                power: 80,
                passes: 1,
                zDepth: 2,
                tool: suggestTool(machineKind, 'cut', cncTools),
              })
            }
            className="p-1 max-lg:min-h-9 max-lg:min-w-9 flex items-center justify-center bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
            title="Add Layer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Gated on the machine as well as the count: a laser has no tool
            catalogue and never stops to swap, but a design cut on a router
            first still carries its layers' T-numbers, so the count alone
            promised laser users a tool change that will never happen. */}
        {distinctTools > 1 && !isLaser && (
          <p className="mb-2 text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
            {distinctTools} tools in this job — it runs one tool at a time and stops for you to swap,
            fill and etch first, cuts last.
          </p>
        )}

        <div className="space-y-2 text-xs">
          {document.layers.map((layer) => {
            const isActive = activeLayerId === layer.id;
            const tool = layer.tool ?? DEFAULT_TOOL;
            const profile = findTool(machineKind, tool, cncTools);
            const warning = toolWarning(machineKind, tool, layer, cncTools);
            return (
              <div
                key={layer.id}
                role="button"
                tabIndex={0}
                aria-pressed={isActive}
                onClick={() => setActiveLayer(layer.id)}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    setActiveLayer(layer.id);
                  }
                }}
                className={`p-2.5 rounded-lg border transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                  isActive
                    ? 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-600 shadow-xs'
                    : 'bg-white dark:bg-slate-900/60 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5 flex-1 mr-1 overflow-hidden" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="color"
                      aria-label={`Layer color for ${layer.name}`}
                      value={layer.color}
                      onChange={(e) => updateLayer(layer.id, { color: e.target.value }, true)}
                      onBlur={commitHistory}
                      className="w-3.5 h-3.5 rounded-full border-0 cursor-pointer bg-transparent p-0 flex-shrink-0"
                      title="Layer Color"
                    />
                    <input
                      type="text"
                      aria-label="Layer name"
                      value={layer.name}
                      onChange={(e) => updateLayer(layer.id, { name: e.target.value }, true)}
                      onBlur={commitHistory}
                      className="font-semibold text-slate-800 dark:text-slate-200 bg-transparent border-b border-transparent hover:border-slate-300 dark:hover:border-slate-600 focus:border-red-500 focus:outline-none text-xs truncate min-w-0 flex-1 px-0.5"
                    />
                    <select
                      aria-label={`Operation for ${layer.name}`}
                      value={layer.operation}
                      onChange={(e) => updateLayer(layer.id, { operation: e.target.value as LayerOperation })}
                      className="text-[9px] uppercase px-1 py-0.5 rounded font-mono bg-slate-200 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-800 cursor-pointer"
                    >
                      <option value="cut">Cut</option>
                      <option value="etch">Etch</option>
                      <option value="fill">Fill</option>
                      <option value="shade">Shade</option>
                      <option value="ghost">Ghost</option>
                    </select>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      aria-label={layer.visible ? `Hide layer ${layer.name}` : `Show layer ${layer.name}`}
                      aria-pressed={layer.visible}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateLayer(layer.id, { visible: !layer.visible });
                      }}
                      className="text-slate-400 hover:text-slate-700 dark:hover:text-white p-0.5 max-lg:min-h-9 max-lg:min-w-9 flex items-center justify-center rounded"
                      title={layer.visible ? "Hide Layer" : "Show Layer"}
                    >
                      {layer.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                    </button>
                    {document.layers.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Delete layer ${layer.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteLayer(layer.id);
                        }}
                        className="text-red-500 hover:text-red-600 dark:hover:text-red-300 p-0.5 max-lg:min-h-9 max-lg:min-w-9 flex items-center justify-center rounded"
                        title="Delete Layer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/*
                  What this layer does at the machine.

                  Both panels now answer the same question the same way — here is
                  what the job will do, derived from the stock and the machine,
                  and here is the disclosure for saying otherwise. The laser side
                  used to be two blank boxes, which was an honest description of
                  what the app knew and an unfair thing to hand someone who had
                  just picked a material.
                */}
                {!isMachinedLayer(layer) ? (
                  <div className="p-2 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700/60 text-[10px] text-slate-600 dark:text-slate-300 space-y-1">
                    <div className="font-semibold flex items-center gap-1 text-slate-700 dark:text-slate-200">
                      <span>👻 Ghost Layer (Guide / Reference)</span>
                    </div>
                    <p className="leading-snug text-slate-500 dark:text-slate-400">
                      Geometry on this layer serves as guides and anchors (e.g. text-on-path). It is visible on canvas with dashed styling but is excluded from toolpaths and G-code.
                    </p>
                  </div>
                ) : isLaser ? (
                  <LaserLayerCutting
                    layer={layer}
                    material={material}
                    source={laserSource}
                    stockThickness={stockThickness}
                    update={(patch, transient) => updateLayer(layer.id, patch, transient)}
                    commit={commitHistory}
                  />
                ) : (
                  <CncLayerCutting
                    layer={layer}
                    profile={profile}
                    material={material}
                    stockThickness={stockThickness}
                    update={(patch, transient) => updateLayer(layer.id, patch, transient)}
                    commit={commitHistory}
                  />
                )}

                {/* Tool, on a machine that has them. Layers that disagree here
                    are cut in separate blocks with a pause between them, so this
                    is a machining decision as much as a settings one. A laser
                    has no catalogue and no choice to make — see tooling.ts. */}
                {isMachinedLayer(layer) && hasToolCatalog(machineKind, cncTools) && (
                  <div
                    className="mt-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/50"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between">
                      <label className="block text-[9px] uppercase font-semibold text-slate-500 dark:text-slate-400">
                        Tool
                      </label>
                      <button
                        onClick={openToolConfigModal}
                        className="text-[9px] font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                        title="Configure CNC tool rack"
                      >
                        ⚙️ Edit Tool Rack
                      </button>
                    </div>
                    <select
                      aria-label={`Tool for ${layer.name}`}
                      value={tool}
                      onChange={(e) => updateLayer(layer.id, { tool: parseInt(e.target.value, 10) })}
                      className="w-full mt-0.5 px-1.5 py-0.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-800 dark:text-slate-200 text-[10px] cursor-pointer"
                    >
                      {offeredTools(tools, [tool]).map((t) => (
                        <option key={t.id} value={t.id}>
                          T{t.id} — {t.name}
                          {retiredSuffix(t)}
                        </option>
                      ))}
                      {/* A document cut on another machine can carry a T-number
                          this catalogue has never heard of. Keep it selectable
                          rather than silently snapping the layer onto T1. */}
                      {!profile && <option value={tool}>T{tool} — uncatalogued</option>}
                    </select>
                    <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                      {profile
                        ? profile.guidance
                        : 'Not in the catalogue. The job will still pause for it, but Etch cannot advise on it.'}
                    </p>
                    {/* The document carries the tool it was planned with, and
                        that is what it cuts with. Say so when this machine's
                        rack has no such number, or a different tool under it. */}
                    {(() => {
                      const mismatch = rackMismatch(document, rack, tool);
                      if (!mismatch || !profile) return null;
                      return (
                        <div className="mt-1 text-[10px] leading-snug text-amber-700 dark:text-amber-400">
                          {mismatch.kind === 'missing'
                            ? `T${tool} is not in this machine's rack. The job is cut for the ${profile.name} it was planned with.`
                            : `This machine's T${tool} is the ${mismatch.rackTool.name}. The job is cut for the ${profile.name} it was planned with — fit that.`}{' '}
                          <button
                            onClick={() =>
                              setCncTools(
                                [...rack.filter((t) => t.id !== tool), profile].sort((a, b) => a.id - b.id)
                              )
                            }
                            className="font-semibold underline cursor-pointer"
                          >
                            {mismatch.kind === 'missing' ? 'Add to rack' : `Load as T${tool}`}
                          </button>
                        </div>
                      );
                    })()}

                    {/* Roughing, offered only where it pays: a relief is the one
                        operation whose finishing tool is a bad clearing tool. A
                        cut is one lap of an outline and an etch removes almost
                        nothing, so neither has ground for a second tool to
                        clear. */}
                    {layer.operation === 'shade' && (
                      <div className="mt-2">
                        <label className="block text-[9px] uppercase font-semibold text-slate-500 dark:text-slate-400">
                          Rough first with
                        </label>
                        <select
                          value={layer.roughTool ?? ''}
                          onChange={(e) =>
                            updateLayer(layer.id, {
                              roughTool: e.target.value === '' ? undefined : Number(e.target.value),
                            })
                          }
                          className="w-full mt-0.5 px-1.5 py-0.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-800 dark:text-slate-200 text-[10px] cursor-pointer"
                        >
                          <option value="">No roughing pass — one tool</option>
                          {offeredTools(tools, layer.roughTool != null ? [layer.roughTool] : [])
                            .filter((t) => t.id !== tool)
                            .map((t) => (
                              <option key={t.id} value={t.id}>
                                T{t.id} — {t.name}
                                {retiredSuffix(t)}
                              </option>
                            ))}
                        </select>
                        {layer.roughTool != null && (
                          <div className="mt-1 flex items-center gap-1.5">
                            <label className="text-[10px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              Leave (mm)
                            </label>
                            <NumberInput
                              step={0.1}
                              min={0.05}
                              fallbackOnBlur={0.5}
                              value={layer.roughLeaveMm ?? 0.5}
                              onChange={(val) => updateLayer(layer.id, { roughLeaveMm: val ?? 0.5 }, true)}
                              onCommit={commitHistory}
                              className={NUM_INPUT}
                            />
                          </div>
                        )}
                        <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                          {layer.roughTool == null
                            ? 'A ball nose models a surface well and clears ground badly. A bigger cutter roughing first, and this one finishing in a single pass, is usually several times quicker.'
                            : `Clears the ground at the rougher’s own stepover, then ${
                                profile?.name ?? 'this tool'
                              } finishes in one pass. Rough with a cutter narrow enough to reach the design’s tightest corner — anywhere it cannot, the finisher meets full material.`}
                        </p>
                      </div>
                    )}
                    {warning && (
                      <p className="mt-1 flex items-start gap-1 text-[10px] text-amber-600 dark:text-amber-400 leading-snug">
                        <AlertTriangle className="w-3 h-3 mt-px flex-shrink-0" />
                        <span>{warning}</span>
                      </p>
                    )}
                  </div>
                )}

                {isLaser && (
                  <p className="mt-2 text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                    Laser target: there is no Z. How deep it goes is speed, power and passes, derived
                    above. Switch to CNC in the status bar to set cut depths.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
};
