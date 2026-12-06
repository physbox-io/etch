import { describe, it, expect } from 'vitest';
import ClipperLib from 'clipper-lib';
import {
  ARC_TOLERANCE,
  ARC_TOLERANCE_MM,
  CLIPPER_SCALE,
  clipPaths,
  clipperAreaMm2,
  closeContour,
  fromClipperPath,
  fromClipperPaths,
  isClosedContour,
  offsetPaths,
  stripClosingPoint,
  toClipperPath,
  toClipperPaths,
} from '../src/utils/clipperHelpers';
import { parseSvgPath } from '../src/utils/pathTransform';
import type { Pt } from '../src/utils/pathFlatten';

const square = (x: number, y: number, size: number): Pt[] => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];

describe('clipperHelpers', () => {
  it('exports consistent scale and arc tolerance constants', () => {
    expect(CLIPPER_SCALE).toBe(1000);
    expect(ARC_TOLERANCE).toBe(ARC_TOLERANCE_MM * CLIPPER_SCALE);
  });

  it('detects, strips, and re-closes closed contours', () => {
    const open = square(0, 0, 10);
    const closed = closeContour(open);

    expect(closed).toHaveLength(5);
    expect(closed[4]).toEqual(open[0]);
    expect(isClosedContour(closed)).toBe(true);
    expect(isClosedContour(open)).toBe(false);
    expect(stripClosingPoint(closed)).toEqual(open);
    expect(stripClosingPoint(open)).toEqual(open);

    // A 3-point closed degenerate loop [A, B, A] is not a closed region under default minPoints=4,
    // but is closed under minPoints=3.
    const lineLoop: Pt[] = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 0 }];
    expect(isClosedContour(lineLoop)).toBe(false);
    expect(isClosedContour(lineLoop, 3)).toBe(true);
    expect(stripClosingPoint(lineLoop)).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }]);
  });

  it('round-trips coordinates at default and custom fixed-point scales', () => {
    const pts: Pt[] = [{ x: 1.234, y: -5.678 }, { x: 10.5, y: 0 }];
    expect(fromClipperPath(toClipperPath(pts))).toEqual(pts);

    const coarse = toClipperPath(pts, 100);
    expect(coarse).toEqual([{ X: 123, Y: -568 }, { X: 1050, Y: 0 }]);
    expect(fromClipperPath(coarse, 100)).toEqual([{ x: 1.23, y: -5.68 }, { x: 10.5, y: 0 }]);
  });

  it('performs boolean clipPaths and computes clipperAreaMm2', () => {
    const a = toClipperPaths([square(0, 0, 10)]);
    const b = toClipperPaths([square(5, 0, 10)]);

    const unioned = clipPaths(a, b, ClipperLib.ClipType.ctUnion);
    expect(unioned).toHaveLength(1);
    expect(clipperAreaMm2(unioned[0])).toBeCloseTo(150, 3);

    const diff = clipPaths(a, b, ClipperLib.ClipType.ctDifference);
    expect(diff).toHaveLength(1);
    expect(clipperAreaMm2(diff[0])).toBeCloseTo(50, 3);

    const inter = clipPaths(a, b, ClipperLib.ClipType.ctIntersection);
    expect(inter).toHaveLength(1);
    expect(clipperAreaMm2(inter[0])).toBeCloseTo(50, 3);
  });

  it('offsets closed polygons and open polylines with custom scale and options', () => {
    const sq = toClipperPaths([square(0, 0, 10)]);
    const shrunk = offsetPaths(sq, -2, { joinType: ClipperLib.JoinType.jtMiter });
    expect(shrunk).toHaveLength(1);
    expect(clipperAreaMm2(shrunk[0])).toBeCloseTo(36, 2);

    // Open polyline thickened into a capsule at scale 100
    const line = toClipperPaths([[{ x: 0, y: 0 }, { x: 10, y: 0 }]], 100);
    const capsule = offsetPaths(line, 1, {
      endType: ClipperLib.EndType.etOpenRound,
      arcToleranceMm: 0.02,
      scale: 100,
    });
    expect(capsule).toHaveLength(1);
    // Rectangle 10x2 (20) + polygonalised circle r=1 (≈3.06 at 0.02mm arc tol) ≈ 23.1 mm²
    expect(clipperAreaMm2(capsule[0], 100)).toBeCloseTo(20 + Math.PI, 0);

    const pts = fromClipperPaths(capsule, 100)[0];
    expect(pts.length).toBeGreaterThan(4);
  });
});

describe('parseSvgPath', () => {
  it('splits compact run-together arc flags and tracks subpath start across Z', () => {
    const events: string[] = [];
    parseSvgPath('M 0 0 a 5 5 0 0110 0 h 2 z l 3 4', {
      moveTo: (x, y) => events.push(`M ${x} ${y}`),
      lineTo: (x, y) => events.push(`L ${x} ${y}`),
      cubicTo: (_f, _c1, _c2, to) => events.push(`C ${to.x} ${to.y}`),
      quadTo: (_f, _c, to) => events.push(`Q ${to.x} ${to.y}`),
      arcTo: (_f, rx, ry, rot, largeArc, sweep, to) =>
        events.push(`A ${rx} ${ry} ${rot} ${largeArc ? 1 : 0} ${sweep ? 1 : 0} ${to.x} ${to.y}`),
      closePath: (sx, sy) => events.push(`Z ${sx} ${sy}`),
    });

    expect(events).toEqual([
      'M 0 0',
      'A 5 5 0 0 1 10 0',
      'L 12 0',
      'Z 0 0',
      'L 3 4',
    ]);
  });
});
