import ClipperLib from 'clipper-lib';
import type { Pt } from './pathFlatten';

/**
 * Fixed-point scale for Clipper, which works in integers.
 *
 * 1000 puts the quantum at one micron — three orders of magnitude finer than
 * any machine this app drives can position, and small enough that the rounding
 * never shows up in the G-code, which is emitted to three decimals anyway.
 *
 * Shared across offsetting, booleans, joining, and papercut so every Clipper
 * caller rounds identically. Two modules scaling differently produce geometry
 * that disagrees in the last micron, surfacing as hairline slivers where a
 * unioned edge meets an offset one.
 */
export const CLIPPER_SCALE = 1000;

/** Default arc tolerance for rounded offset corners, in mm. */
export const ARC_TOLERANCE_MM = 0.01;

/**
 * Default arc tolerance for rounded offset corners, in scaled units (0.01 mm).
 * Exported so callers that construct `ClipperOffset` directly stay in lockstep.
 */
export const ARC_TOLERANCE = ARC_TOLERANCE_MM * CLIPPER_SCALE;

/**
 * True when a contour starts and ends at the same point (within `eps` mm) and
 * has at least `minPoints` vertices (default 4: three distinct corners plus the
 * closing repeat, i.e. a closed region).
 */
export function isClosedContour(c: Pt[], minPoints = 4, eps = 1e-6): boolean {
  if (c.length < minPoints) return false;
  const first = c[0];
  const last = c[c.length - 1];
  return Math.hypot(first.x - last.x, first.y - last.y) < eps;
}

/**
 * Drops the duplicated last point that a closed contour from the flattener
 * carries.
 *
 * Clipper's polygons are implicitly closed — the last point joins the first —
 * so a repeated vertex is a zero-length edge, and zero-length edges are exactly
 * what the offsetting arithmetic divides by.
 */
export function stripClosingPoint(c: Pt[], eps = 1e-6): Pt[] {
  if (c.length > 2) {
    const first = c[0];
    const last = c[c.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < eps) return c.slice(0, -1);
  }
  return c;
}

/** Re-closes a contour by repeating its first point at the end. */
export function closeContour(c: Pt[]): Pt[] {
  return c.length > 2 ? [...c, { ...c[0] }] : c;
}

/** Converts a single polyline in mm to a Clipper integer path. */
export function toClipperPath(contour: Pt[], scale = CLIPPER_SCALE): ClipperLib.Path {
  return contour.map((p) => ({ X: Math.round(p.x * scale), Y: Math.round(p.y * scale) }));
}

/** Converts a Clipper integer path back to mm points. */
export function fromClipperPath(path: ClipperLib.Path, scale = CLIPPER_SCALE): Pt[] {
  return path.map((pt) => ({ x: pt.X / scale, y: pt.Y / scale }));
}

/** Converts contours in mm to Clipper integer paths. */
export function toClipperPaths(contours: Pt[][], scale = CLIPPER_SCALE): ClipperLib.Paths {
  return contours.map((c) => toClipperPath(c, scale));
}

/** Converts Clipper integer paths back to mm contours. */
export function fromClipperPaths(paths: ClipperLib.Paths, scale = CLIPPER_SCALE): Pt[][] {
  return paths.map((p) => fromClipperPath(p, scale));
}

/** Unsigned area of a Clipper polygon, in mm². */
export function clipperAreaMm2(path: ClipperLib.Path, scale = CLIPPER_SCALE): number {
  return Math.abs(ClipperLib.Clipper.Area(path)) / (scale * scale);
}

/**
 * Runs a closed-polygon Clipper boolean operation (`ctUnion`, `ctDifference`,
 * `ctIntersection`, or `ctXor`).
 */
export function clipPaths(
  subject: ClipperLib.Paths,
  clip: ClipperLib.Paths,
  type: ClipperLib.ClipType,
  fillType: ClipperLib.PolyFillType = ClipperLib.PolyFillType.pftNonZero
): ClipperLib.Paths {
  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  if (clip.length > 0) clipper.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  const solution: ClipperLib.Paths = [];
  clipper.Execute(type, solution, fillType, fillType);
  return solution;
}

export interface OffsetPathsOptions {
  joinType?: ClipperLib.JoinType;
  endType?: ClipperLib.EndType;
  miterLimit?: number;
  /** Arc tolerance in mm (scaled by `scale`). Defaults to `ARC_TOLERANCE_MM` (0.01 mm). */
  arcToleranceMm?: number;
  /** Fixed-point scale (units per mm). Defaults to `CLIPPER_SCALE` (1000). */
  scale?: number;
}

/**
 * Offsets Clipper paths by `deltaMm` millimetres.
 *
 * Defaults to round joins on closed polygons with miter limit 2 and 0.01 mm arc
 * tolerance at `CLIPPER_SCALE`.
 */
export function offsetPaths(
  paths: ClipperLib.Paths,
  deltaMm: number,
  options: OffsetPathsOptions = {}
): ClipperLib.Paths {
  const {
    joinType = ClipperLib.JoinType.jtRound,
    endType = ClipperLib.EndType.etClosedPolygon,
    miterLimit = 2,
    arcToleranceMm = ARC_TOLERANCE_MM,
    scale = CLIPPER_SCALE,
  } = options;
  const co = new ClipperLib.ClipperOffset(miterLimit, arcToleranceMm * scale);
  co.AddPaths(paths, joinType, endType);
  const solution: ClipperLib.Paths = [];
  co.Execute(solution, deltaMm * scale);
  return solution;
}
