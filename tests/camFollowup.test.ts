import { describe, it, expect } from 'vitest';
import {
  planToolpath,
  planAirCutBoundaries,
  SAFE_Z,
} from '../src/utils/gcodeExporter';
import { planMoves } from '../src/utils/toolpathMoves';
import { pocketRings } from '../src/utils/pocketOffset';
import { contourArea } from '../src/utils/contourOffset';
import { clearGeomBBoxCache } from '../src/utils/geom';
import { DEFAULT_CNC_TOOLS } from '../src/utils/tooling';
import type { EtchDocument, EtchElement } from '../src/types/etch';
import type { Pt } from '../src/utils/pathFlatten';

const tool = DEFAULT_CNC_TOOLS[0];

const machineClockwise = (pts: Pt[], flipsY: boolean) =>
  contourArea(pts) > 0 !== flipsY;

const square = (n: number, at = 0): Pt[] => [
  { x: at, y: at },
  { x: at + n, y: at },
  { x: at + n, y: at + n },
  { x: at, y: at + n },
  { x: at, y: at },
];

const unit = (a: Pt, b: Pt): Pt => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  return { x: dx / len, y: dy / len };
};

const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;

function cutDoc(elements: EtchElement[], thickness = 18): EtchDocument {
  return {
    id: 'd',
    name: 'Part',
    width: 300,
    height: 200,
    gridSize: 10,
    snapToGrid: false,
    machine: 'cnc',
    material: 'plywood',
    stockThickness: thickness,
    origin: 'top-left',
    layers: [
      {
        id: 'cut',
        name: 'Cut',
        color: '#f00',
        operation: 'cut',
        tool: tool.id,
        visible: true,
        locked: false,
        speed: 800,
        power: 100,
        passes: 1,
        zDepth: thickness,
      },
    ],
    elements,
  } as EtchDocument;
}

describe('Follow-up A.1: tangential leadOut arc direction', () => {
  it('leaves an outer rectangle tangentially forward into waste with no 180° hairpin', () => {
    clearGeomBBoxCache();
    const d = cutDoc([
      {
        id: 'r',
        name: 'Part',
        type: 'rect',
        layerId: 'cut',
        x: 40,
        y: 40,
        w: 60,
        h: 50,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        opacity: 1,
        strokeWidth: 0.2,
        visible: true,
        locked: false,
      } as EtchElement,
    ]);
    const { segments } = planToolpath(d);
    const finish = segments.find((s) => s.finishPass && s.leadOut)!;
    expect(finish).toBeTruthy();

    const pts = finish.points;
    const end = pts[pts.length - 1];
    const outTangent = unit(pts[pts.length - 2], end);
    const leadOut = finish.leadOut!;

    // Lead-out starts right on the contour's end point.
    expect(leadOut[0].x).toBeCloseTo(end.x, 6);
    expect(leadOut[0].y).toBeCloseTo(end.y, 6);

    // First step of lead-out continues forward along +outTangent (no 180° reversal).
    const depart = unit(leadOut[0], leadOut[1]);
    expect(dot(depart, outTangent)).toBeGreaterThan(0.95);

    // Final step of lead-out has curved ~90° off the wall into waste.
    const finalDir = unit(leadOut[leadOut.length - 2], leadOut[leadOut.length - 1]);
    expect(Math.abs(dot(finalDir, outTangent))).toBeLessThan(0.2);

    // Every point of lead-out stays strictly outside the kept rectangle.
    for (const p of leadOut) {
      const insidePart =
        p.x > 40 + 1e-6 && p.x < 100 - 1e-6 && p.y > 40 + 1e-6 && p.y < 90 - 1e-6;
      expect(insidePart).toBe(false);
    }
  });

  it('leaves an inner hole tangentially forward into the hole interior (waste)', () => {
    clearGeomBBoxCache();
    const d = cutDoc([
      {
        id: 'r',
        name: 'Part',
        type: 'rect',
        layerId: 'cut',
        x: 40,
        y: 40,
        w: 60,
        h: 50,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        opacity: 1,
        strokeWidth: 0.2,
        visible: true,
        locked: false,
      } as EtchElement,
      {
        id: 'hole',
        name: 'Hole',
        type: 'circle',
        layerId: 'cut',
        x: 70,
        y: 65,
        r: 12,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        opacity: 1,
        strokeWidth: 0.2,
        visible: true,
        locked: false,
      } as EtchElement,
    ]);
    const { segments } = planToolpath(d);
    const holeFinish = segments.find(
      (s) =>
        s.finishPass &&
        s.leadOut &&
        s.points.every((p) => Math.hypot(p.x - 70, p.y - 65) < 12)
    )!;
    expect(holeFinish).toBeTruthy();

    const pts = holeFinish.points;
    const end = pts[pts.length - 1];
    const outTangent = unit(pts[pts.length - 2], end);
    const leadOut = holeFinish.leadOut!;

    expect(leadOut[0].x).toBeCloseTo(end.x, 6);
    expect(leadOut[0].y).toBeCloseTo(end.y, 6);

    // Continues forward along +outTangent.
    const depart = unit(leadOut[0], leadOut[1]);
    expect(dot(depart, outTangent)).toBeGreaterThan(0.95);

    // Curves inward toward the hole centre (waste), never into the kept part.
    const startRadius = Math.hypot(leadOut[0].x - 70, leadOut[0].y - 65);
    const endRadius = Math.hypot(
      leadOut[leadOut.length - 1].x - 70,
      leadOut[leadOut.length - 1].y - 65
    );
    expect(endRadius).toBeLessThan(startRadius);
    for (const p of leadOut) {
      expect(Math.hypot(p.x - 70, p.y - 65)).toBeLessThanOrEqual(12 + 1e-6);
    }
  });
});

describe('Follow-up A.2: pocket island climb orientation and engagement', () => {
  const bboxWidth = (pts: Pt[]) => {
    const xs = pts.map((p) => p.x);
    return Math.max(...xs) - Math.min(...xs);
  };

  const enclosesCenter = (pts: Pt[], cx: number, cy: number) => {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return Math.min(...xs) < cx && Math.max(...xs) > cx && Math.min(...ys) < cy && Math.max(...ys) > cy;
  };

  for (const flipsY of [false, true]) {
    it(`climb-mills island rings clockwise and outer rings anti-clockwise (emitFlipsY=${flipsY})`, () => {
      // 60x60 pocket [0,60] with a 20x20 island [20,40], stepover 2 mm, tool 6 mm.
      // Outer rings have width > 44 (44..60); island rings have width < 40 (20..36)
      // and enclose the island centre (30,30). Corner lobes do not enclose (30,30).
      const pocket = [square(60), square(20, 20)];
      const { rings } = pocketRings(pocket, 2, 6, flipsY);

      const islandRings = rings.filter(
        (r) => enclosesCenter(r, 30, 30) && bboxWidth(r) <= 38
      );
      const outerRings = rings.filter(
        (r) => enclosesCenter(r, 30, 30) && bboxWidth(r) >= 42
      );

      expect(islandRings.length).toBeGreaterThanOrEqual(4);
      expect(outerRings.length).toBeGreaterThanOrEqual(4);

      // Solid material is INSIDE island rings -> climb-mill clockwise in machine frame.
      for (const r of islandRings) {
        expect(machineClockwise(r, flipsY)).toBe(true);
      }
      // Solid material is OUTSIDE outer rings -> climb-mill anti-clockwise in machine frame.
      for (const r of outerRings) {
        expect(machineClockwise(r, flipsY)).toBe(false);
      }
    });
  }

  it('classifies opened island rings at stepover engagement instead of full-width slot', () => {
    const pocket = [square(60), square(20, 20)];
    const stepover = 2;
    const toolDiameter = 6;
    const { rings, engagement } = pocketRings(pocket, stepover, toolDiameter, false);

    // Find all island rings (enclose (30,30) with width <= 38).
    // Ordered innermost-first in `rings`, so for islands they step inward:
    // largest island ring (36 mm) first, down to the 20 mm island wall last.
    const islandIndices = rings
      .map((r, i) => ({ r, i, w: bboxWidth(r) }))
      .filter(({ r, w }) => enclosesCenter(r, 30, 30) && w <= 38);

    expect(islandIndices.length).toBeGreaterThanOrEqual(4);

    // The first (largest) island ring has no larger island ring before it -> slot (1).
    expect(engagement[islandIndices[0].i]).toBe(1);

    // Every subsequent inward-stepping island ring (including the final 20 mm wall)
    // is enclosed by the previous level's island ring -> opened engagement.
    for (let k = 1; k < islandIndices.length; k++) {
      expect(engagement[islandIndices[k].i]).toBeCloseTo(stepover / toolDiameter, 6);
    }
  });
});

describe('Follow-up A.3: final pocket ring wall flag and at-depth linking', () => {
  const pocketDoc = (hatchOutline: boolean): EtchDocument =>
    ({
      id: 'd',
      name: 'Pocket',
      width: 200,
      height: 150,
      gridSize: 10,
      snapToGrid: false,
      units: 'mm',
      origin: 'top-left',
      machine: 'cnc',
      material: 'plywood',
      stockThickness: 12,
      layers: [
        {
          id: 'fill',
          name: 'Pocket',
          color: '#0f0',
          operation: 'fill',
          tool: 1,
          visible: true,
          locked: false,
          speed: 1200,
          power: 100,
          passes: 1,
          zDepth: 0.5,
        },
      ],
      elements: [
        {
          id: 'p',
          name: 'Pocket',
          type: 'rect',
          layerId: 'fill',
          x: 40,
          y: 40,
          w: 40,
          h: 30,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.2,
          machining: 'filled',
          hatchSpacing: 1.5,
          hatchOutline,
          visible: true,
          locked: false,
        } as EtchElement,
      ],
    }) as EtchDocument;

  it('preserves fillGroup and tags isPocketWall on the final ring, linking at depth with no retract', () => {
    clearGeomBBoxCache();
    const d = pocketDoc(true);
    const { segments } = planToolpath(d, { laserMode: false });
    expect(segments.length).toBeGreaterThan(2);

    const lastIdx = segments.length - 1;
    const prevSeg = segments[lastIdx - 1];
    const wallSeg = segments[lastIdx];

    // Final pocket wall keeps the same fillGroup as its pocket and carries isPocketWall.
    expect(wallSeg.fillGroup).toBeGreaterThanOrEqual(0);
    expect(wallSeg.fillGroup).toBe(prevSeg.fillGroup);
    expect(wallSeg.isPocketWall).toBe(true);
    expect(prevSeg.isPocketWall).toBeUndefined();

    // Air-cut dry run still treats the final pocket wall as a real outline (not a box).
    const boundaries = planAirCutBoundaries(segments);
    expect(boundaries).toHaveLength(1);
    expect(boundaries[0].isBox).toBe(false);
    expect(boundaries[0].points).toEqual(wallSeg.points);

    // Move planner links from the penultimate ring to the final wall at depth
    // without retracting or plunging.
    const { moves } = planMoves(segments, {
      laserMode: false,
      safeZ: SAFE_Z,
      travelSpeed: 2000,
      toolChanges: new Map(),
    });
    const wallMoves = moves.filter((m) => m.segIndex === lastIdx);
    expect(wallMoves.length).toBeGreaterThan(0);
    expect(wallMoves.some((m) => m.kind === 'retract')).toBe(false);
    expect(wallMoves.some((m) => m.kind === 'travel')).toBe(false);
    expect(wallMoves.some((m) => m.kind === 'plunge')).toBe(false);
    // First move into the wall is a flat at-depth cut link from the previous ring's end.
    const prevEnd = moves.filter((m) => m.segIndex === lastIdx - 1).at(-1)!;
    const linkMove = wallMoves[0];
    expect(linkMove.kind).toBe('cut');
    expect(linkMove.x1).toBeCloseTo(prevEnd.x2, 6);
    expect(linkMove.y1).toBeCloseTo(prevEnd.y2, 6);
    expect(linkMove.z1).toBeCloseTo(prevEnd.z2, 6);
    expect(linkMove.z2).toBeCloseTo(prevEnd.z2, 6);
  });

  it('does not tag isPocketWall when hatchOutline is false (air-cut uses bounding box)', () => {
    clearGeomBBoxCache();
    const d = pocketDoc(false);
    const { segments } = planToolpath(d, { laserMode: false });
    expect(segments.every((s) => !s.isPocketWall)).toBe(true);

    const boundaries = planAirCutBoundaries(segments);
    expect(boundaries).toHaveLength(1);
    expect(boundaries[0].isBox).toBe(true);
  });
});
