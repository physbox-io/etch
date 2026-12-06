import { useStore } from '../../store/useStore';
import { jobTools } from '../../utils/tooling';
import { DEFAULT_TEST_GRID, buildTestGrid, type TestGridOptions } from '../../utils/testGrid';
import { defaultRegistration, planRegistration } from '../../utils/registration';
import { defaultLivingHinge, planLivingHinge } from '../../utils/livingHinge';
import { defaultPerforation, planPerforation } from '../../utils/perforation';
import { ORNAMENTS, ornamentById, planOrnament, defaultOrnamentRegion } from '../../utils/ornaments';
import { asRecord, num, registerAliases, round3, type MCPHandler } from './types';

/*
 * Pin holes for a stack of sheets.
 *
 * The reason this is worth a tool of its own rather than three
 * `etch_add_element` calls: the positions come from the stock by a rule,
 * so an agent running it across six documents of the same size puts them
 * on the same millimetre every time — which is the entire point, and
 * exactly what hand-placed circles get wrong.
 */
const addRegistration: MCPHandler = (msg, store) => {
  const doc = store.document;
  const derived = defaultRegistration(doc, jobTools(store.document, store.cncTools));
  const count = msg.count === 2 ? 2 : msg.count === 3 || msg.count === undefined ? 3 : null;
  if (count === null) return { ok: false, error: 'count must be 2 or 3' };
  const diameterMm = Number(msg.diameterMm ?? derived.diameterMm);
  const insetMm = Number(msg.insetMm ?? derived.insetMm);
  if (!Number.isFinite(diameterMm) || !Number.isFinite(insetMm)) {
    return { ok: false, error: 'diameterMm and insetMm must be numbers, in mm' };
  }
  const plan = planRegistration(
    doc,
    { count, diameterMm, insetMm },
    jobTools(store.document, store.cncTools)
  );
  if (!plan.fits) return { ok: false, error: plan.notes.join(' ') };
  store.addRegistrationHoles(plan);
  return {
    ok: true,
    addedIds: plan.elements.map((el) => el.id),
    layerId: plan.layerId,
    holes: plan.holes.map((h) => ({ x: round3(h.x), y: round3(h.y), r: round3(h.r) })),
    note: plan.notes.join(' ') || undefined,
  };
};

/*
 * One tool for the four decorative generators rather than four.
 *
 * They take the same three things — which one, where, and its own
 * settings — and the settings are described by the generator itself, so
 * a separate tool per ornament would be four copies of this that differ
 * only in a string.
 */
const makeOrnament: MCPHandler = (msg, store) => {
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
  const sent = asRecord(msg.options) ?? {};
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
};

/*
 * A hinge is four hundred slits on an exact pitch, which is the kind of
 * thing an agent should ask for by name rather than emit as four hundred
 * elements. The layout rules — alternate rows offset half a period, no
 * slit reaching the edge — are what make it bend rather than tear, and
 * they are not obvious enough to expect a caller to reproduce.
 */
const makeLivingHinge: MCPHandler = (msg, store) => {
  const doc = store.document;
  const derived = defaultLivingHinge(doc);
  const opts = {
    x: num(msg.x, derived.x),
    y: num(msg.y, derived.y),
    width: num(msg.width, derived.width),
    height: num(msg.height, derived.height),
    axis: msg.axis === 'y' ? ('y' as const) : ('x' as const),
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
};

const makePerforation: MCPHandler = (msg, store) => {
  const doc = store.document;
  const derived = defaultPerforation(doc);
  const lattice = msg.lattice === 'grid' ? ('grid' as const) : ('hex' as const);
  const shape = msg.shape === 'slot' ? ('slot' as const) : ('round' as const);
  const ramp: 'linear' | 'radial' | 'none' =
    msg.ramp === 'linear' ? 'linear' : msg.ramp === 'radial' ? 'radial' : 'none';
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
};

/*
 * Replaces the document, exactly as the dialog does. Said plainly in
 * the reply because an agent that expected an addition would
 * otherwise report the drawing as lost.
 */
const makeTestGrid: MCPHandler = async (msg, store) => {
  const reqOpts = (asRecord(msg.options) ?? {}) as Partial<TestGridOptions>;
  const opts: TestGridOptions = { ...DEFAULT_TEST_GRID, ...reqOpts };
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
};

export const generatorHandlers = registerAliases([
  [['etch_add_registration', 'ADD_REGISTRATION'], addRegistration],
  [['etch_make_ornament', 'MAKE_ORNAMENT'], makeOrnament],
  [['etch_make_living_hinge', 'MAKE_LIVING_HINGE'], makeLivingHinge],
  [['etch_make_perforation', 'MAKE_PERFORATION'], makePerforation],
  [['etch_make_test_grid', 'MAKE_TEST_GRID'], makeTestGrid],
]);
