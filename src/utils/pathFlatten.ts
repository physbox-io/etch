export interface Pt {
  x: number;
  y: number;
}

export interface SubPath {
  points: Pt[];
  closed: boolean;
}

/**
 * How far a flattened polyline may sit from the curve it replaces, in mm.
 *
 * This used to be a fixed 24 segments per curve, which is not a tolerance at
 * all — the error a fixed step count produces scales with the size of the
 * curve. A 5 mm circle got 96 points that no laser could resolve, while a
 * 300 mm sweep got the same 96 with a sixth of a millimetre of flat-sided
 * error baked in. Worse, the tracer emits one quadratic per pixel-scale
 * corner, so 24 steps turned a 209-point outline into 4994 points spaced
 * 0.025 mm apart: short enough that the controller runs out of blocks to
 * process before the machine reaches its feed rate, and an engrave set to
 * 3000 mm/min actually runs at a few hundred.
 *
 * Held deliberately tight against the arc fitter's own 0.02 mm so the two
 * stages together stay inside a 0.05 mm budget away from the drawn shape.
 * Anything that adds a third tolerance to that chain should come out of the
 * same budget rather than picking its own generous number.
 */
const FLATTEN_TOLERANCE_MM = 0.02;

/**
 * Ceiling on the segments one curve may flatten into.
 *
 * A tolerance on its own has no upper bound, and a single imported path
 * describing a metre-wide sweep would flatten into tens of thousands of points
 * on the main thread. At this cap a 150 mm radius holds about 0.05 mm, which
 * is the same budget the tolerance is aiming at anyway.
 */
const MAX_CURVE_STEPS = 128;

/**
 * Segments needed to keep a curve with this bound on |B''| inside tolerance.
 *
 * The chord error of a curve split into n uniform pieces is bounded by
 * max|B''| / (8n²); this inverts that. Curves flatter than the tolerance come
 * back as one straight line, which is the point — a traced outline is
 * thousands of curves each shorter than the beam is wide.
 */
function stepsForCurvature(maxSecondDeriv: number): number {
  if (!(maxSecondDeriv > 0)) return 1;
  const n = Math.ceil(Math.sqrt(maxSecondDeriv / (8 * FLATTEN_TOLERANCE_MM)));
  return Math.max(1, Math.min(MAX_CURVE_STEPS, n));
}

/**
 * Flattens an SVG path `d` string into polylines.
 *
 * Both the bounding-box code and the G-code exporter run through here, so a
 * shape's on-screen selection box and its toolpath can never disagree about
 * where the geometry actually is. Handles the full command set produced by the
 * app plus whatever comes in through SVG import: M/L/H/V/C/S/Q/T/A/Z, absolute
 * and relative.
 */
const flattenCache = new Map<string, SubPath[]>();
const MAX_FLATTEN_CACHE_SIZE = 200;

export function flattenPath(d: string): SubPath[] {
  if (!d) return [];
  const hit = flattenCache.get(d);
  if (hit) return hit;

  const subPaths: SubPath[] = [];
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return subPaths;

  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  // Subpath start, restored by Z so the next segment continues from there.
  let sx = 0;
  let sy = 0;
  // Previous control point, for the smooth (S/T) shorthands.
  let prevCubicCtrl: Pt | null = null;
  let prevQuadCtrl: Pt | null = null;

  let current: SubPath | null = null;

  const startSubPath = (x: number, y: number) => {
    current = { points: [{ x, y }], closed: false };
    subPaths.push(current);
  };
  const lineTo = (x: number, y: number) => {
    if (!current) startSubPath(cx, cy);
    current!.points.push({ x, y });
  };

  const num = (): number => {
    const v = parseFloat(tokens[i++]);
    return Number.isFinite(v) ? v : 0;
  };
  /**
   * Reads an arc flag. Flags are single digits that SVGO and friends emit run
   * together with what follows ("a5 5 0 0110 0"), which a number tokenizer
   * reads as one 0110 — taking the flags, the endpoint and every command after
   * it in that path with it. Splitting the digit off the front of the token
   * puts the rest back for the next read.
   */
  const flag = (): number => {
    let t = tokens[i];
    while (t === '') t = tokens[++i];
    if (t === undefined) return 0;
    if (t === '0' || t === '1') {
      i++;
      return Number(t);
    }
    if (t[0] === '0' || t[0] === '1') {
      tokens[i] = t.slice(1);
      return Number(t[0]);
    }
    return num() !== 0 ? 1 : 0;
  };

  const isCommand = (t: string) => /^[a-zA-Z]$/.test(t);

  while (i < tokens.length) {
    if (isCommand(tokens[i])) {
      cmd = tokens[i++];
      // A bare M/m implies L/l for its trailing coordinate pairs.
      if (cmd === 'M' || cmd === 'm') {
        const rel = cmd === 'm';
        const x = num();
        const y = num();
        cx = rel ? cx + x : x;
        cy = rel ? cy + y : y;
        sx = cx;
        sy = cy;
        startSubPath(cx, cy);
        cmd = rel ? 'l' : 'L';
        prevCubicCtrl = prevQuadCtrl = null;
        continue;
      }
      if (cmd === 'Z' || cmd === 'z') {
        const lastSp = subPaths[subPaths.length - 1];
        if (lastSp) {
          lastSp.points.push({ x: sx, y: sy });
          lastSp.closed = true;
          current = null;
        }
        cx = sx;
        cy = sy;
        prevCubicCtrl = prevQuadCtrl = null;
        continue;
      }
      if (i >= tokens.length) break;
    }

    // A command letter is not repeated for each of its coordinate groups, so
    // fall through here with `cmd` unchanged to consume the next group.
    switch (cmd) {
      case 'L':
      case 'l': {
        const x = num();
        const y = num();
        cx = cmd === 'l' ? cx + x : x;
        cy = cmd === 'l' ? cy + y : y;
        lineTo(cx, cy);
        prevCubicCtrl = prevQuadCtrl = null;
        break;
      }
      case 'H':
      case 'h': {
        const x = num();
        cx = cmd === 'h' ? cx + x : x;
        lineTo(cx, cy);
        prevCubicCtrl = prevQuadCtrl = null;
        break;
      }
      case 'V':
      case 'v': {
        const y = num();
        cy = cmd === 'v' ? cy + y : y;
        lineTo(cx, cy);
        prevCubicCtrl = prevQuadCtrl = null;
        break;
      }
      case 'C':
      case 'c': {
        const rel = cmd === 'c';
        const x1 = num(), y1 = num(), x2 = num(), y2 = num(), x = num(), y = num();
        const c1 = { x: rel ? cx + x1 : x1, y: rel ? cy + y1 : y1 };
        const c2 = { x: rel ? cx + x2 : x2, y: rel ? cy + y2 : y2 };
        const end = { x: rel ? cx + x : x, y: rel ? cy + y : y };
        emitCubic({ x: cx, y: cy }, c1, c2, end, lineTo);
        cx = end.x; cy = end.y;
        prevCubicCtrl = c2;
        prevQuadCtrl = null;
        break;
      }
      case 'S':
      case 's': {
        const rel = cmd === 's';
        const x2 = num(), y2 = num(), x = num(), y = num();
        const c1 = prevCubicCtrl
          ? { x: 2 * cx - prevCubicCtrl.x, y: 2 * cy - prevCubicCtrl.y }
          : { x: cx, y: cy };
        const c2 = { x: rel ? cx + x2 : x2, y: rel ? cy + y2 : y2 };
        const end = { x: rel ? cx + x : x, y: rel ? cy + y : y };
        emitCubic({ x: cx, y: cy }, c1, c2, end, lineTo);
        cx = end.x; cy = end.y;
        prevCubicCtrl = c2;
        prevQuadCtrl = null;
        break;
      }
      case 'Q':
      case 'q': {
        const rel = cmd === 'q';
        const x1 = num(), y1 = num(), x = num(), y = num();
        const c = { x: rel ? cx + x1 : x1, y: rel ? cy + y1 : y1 };
        const end = { x: rel ? cx + x : x, y: rel ? cy + y : y };
        emitQuad({ x: cx, y: cy }, c, end, lineTo);
        cx = end.x; cy = end.y;
        prevQuadCtrl = c;
        prevCubicCtrl = null;
        break;
      }
      case 'T':
      case 't': {
        const rel = cmd === 't';
        const x = num(), y = num();
        const c: Pt = prevQuadCtrl
          ? { x: 2 * cx - prevQuadCtrl.x, y: 2 * cy - prevQuadCtrl.y }
          : { x: cx, y: cy };
        const end = { x: rel ? cx + x : x, y: rel ? cy + y : y };
        emitQuad({ x: cx, y: cy }, c, end, lineTo);
        cx = end.x; cy = end.y;
        prevQuadCtrl = c;
        prevCubicCtrl = null;
        break;
      }
      case 'A':
      case 'a': {
        const rel = cmd === 'a';
        const rx = num(), ry = num(), rot = num();
        const largeArc = flag(), sweep = flag();
        const x = num(), y = num();
        const end = { x: rel ? cx + x : x, y: rel ? cy + y : y };
        emitArc({ x: cx, y: cy }, rx, ry, rot, largeArc !== 0, sweep !== 0, end, lineTo);
        cx = end.x; cy = end.y;
        prevCubicCtrl = prevQuadCtrl = null;
        break;
      }
      default:
        // Unrecognised command: drop one token so the loop always advances.
        i++;
        break;
    }
  }

  const res = subPaths.filter((sp) => sp.points.length > 0);
  if (flattenCache.size >= MAX_FLATTEN_CACHE_SIZE) {
    const firstKey = flattenCache.keys().next().value;
    if (firstKey) flattenCache.delete(firstKey);
  }
  flattenCache.set(d, res);
  return res;
}

/**
 * Ramer–Douglas–Peucker, replacing a colinearity test that only ever fired on
 * perfectly axis-aligned runs.
 *
 * A marching-squares outline is a staircase: every step is one pixel and every
 * corner is a right angle, so a 300 px image traces tens of thousands of points
 * that describe a shape a few hundred would describe as well. Keeping them all
 * is what made the resulting element slow to render, slow to hit-test, and slow
 * to plan a toolpath over long after the trace itself had finished — each `Q`
 * becomes 24 flattened points downstream.
 *
 * `epsilon` is in output units (mm once scaled), so the tolerance is a real
 * distance on the material rather than a pixel count.
 *
 * Shared with the arc fitter, which runs it over already-flattened toolpaths
 * for the same reason: whatever produced the points, a run of them within a
 * hair of a straight line is a straight line as far as the machine goes.
 */
export function simplifyPolyline(points: Pt[], epsilon: number): Pt[] {
  if (points.length <= 3 || epsilon <= 0) return points;

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  // Iterative to keep a 100k-point staircase off the call stack.
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop()!;
    if (hi - lo < 2) continue;
    const a = points[lo];
    const b = points[hi];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    let worst = -1;
    let worstIdx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const p = points[i];
      // Degenerate span (a closed loop's ends coincide): fall back to radius.
      const dist =
        len < 1e-9
          ? Math.hypot(p.x - a.x, p.y - a.y)
          : Math.abs(dy * (p.x - a.x) - dx * (p.y - a.y)) / len;
      if (dist > worst) {
        worst = dist;
        worstIdx = i;
      }
    }
    if (worst > epsilon && worstIdx > 0) {
      keep[worstIdx] = 1;
      stack.push([lo, worstIdx], [worstIdx, hi]);
    }
  }

  const res: Pt[] = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) res.push(points[i]);
  return res;
}

/** All points of a path, flattened into one list (subpath boundaries dropped). */
export function pathPoints(d: string): Pt[] {
  return flattenPath(d).flatMap((sp) => sp.points);
}

function emitCubic(p0: Pt, c1: Pt, c2: Pt, p1: Pt, out: (x: number, y: number) => void) {
  // |B''| of a cubic is largest at one end or the other, so bounding both
  // control differences bounds the whole curve. A cubic that loops back on
  // itself has a small chord and a large second difference, and comes out of
  // this with the many steps it needs rather than the one its endpoints suggest.
  const d1 = Math.hypot(p0.x - 2 * c1.x + c2.x, p0.y - 2 * c1.y + c2.y);
  const d2 = Math.hypot(c1.x - 2 * c2.x + p1.x, c1.y - 2 * c2.y + p1.y);
  const CURVE_STEPS = stepsForCurvature(6 * Math.max(d1, d2));
  for (let s = 1; s <= CURVE_STEPS; s++) {
    const t = s / CURVE_STEPS;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const dd = t * t * t;
    out(
      a * p0.x + b * c1.x + c * c2.x + dd * p1.x,
      a * p0.y + b * c1.y + c * c2.y + dd * p1.y
    );
  }
}

function emitQuad(p0: Pt, c: Pt, p1: Pt, out: (x: number, y: number) => void) {
  // A quadratic's second derivative is constant, so this bound is exact.
  const CURVE_STEPS = stepsForCurvature(
    2 * Math.hypot(p0.x - 2 * c.x + p1.x, p0.y - 2 * c.y + p1.y)
  );
  for (let s = 1; s <= CURVE_STEPS; s++) {
    const t = s / CURVE_STEPS;
    const mt = 1 - t;
    out(
      mt * mt * p0.x + 2 * mt * t * c.x + t * t * p1.x,
      mt * mt * p0.y + 2 * mt * t * c.y + t * t * p1.y
    );
  }
}

/** Endpoint-parameterised arc → centre parameterisation (SVG spec F.6.5). */
function emitArc(
  p0: Pt,
  rx: number,
  ry: number,
  xAxisRotDeg: number,
  largeArc: boolean,
  sweep: boolean,
  p1: Pt,
  out: (x: number, y: number) => void
) {
  if (p0.x === p1.x && p0.y === p1.y) return;
  if (rx === 0 || ry === 0) {
    out(p1.x, p1.y);
    return;
  }
  rx = Math.abs(rx);
  ry = Math.abs(ry);

  const phi = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (p0.x - p1.x) / 2;
  const dy2 = (p0.y - p1.y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // Scale up radii that are too small to span the endpoints.
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const sign = largeArc === sweep ? -1 : 1;
  const numerator = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const denom = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  if (denom <= 1e-24) {
    out(p1.x, p1.y);
    return;
  }
  const coef = sign * Math.sqrt(Math.max(0, numerator / denom));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  const cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) / 2;

  const angle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    let a = Math.acos(Math.min(1, Math.max(-1, dot / (len || 1))));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };

  const theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

  // Sagitta of a circular arc split into n pieces is r·dθ²/(8n²) — the same
  // shape as the Bézier bound, so it goes through the same inversion. The
  // larger radius bounds an ellipse. The floor of two matters only for a sweep
  // past a half turn, where the chord between the endpoints is not merely
  // inaccurate but describes a different shape entirely.
  const rMax = Math.max(rx, ry);
  const steps = Math.max(
    Math.abs(dTheta) > Math.PI ? 2 : 1,
    stepsForCurvature(rMax * dTheta * dTheta)
  );
  for (let s = 1; s <= steps; s++) {
    const t = theta1 + (dTheta * s) / steps;
    const px = cosPhi * rx * Math.cos(t) - sinPhi * ry * Math.sin(t) + cx;
    const py = sinPhi * rx * Math.cos(t) + cosPhi * ry * Math.sin(t) + cy;
    out(px, py);
  }
}
