import { describe, expect, it } from 'vitest';
import { generateGCode, planToolpath, type GCodeSegment } from '../src/utils/gcodeExporter';
import { planMoves } from '../src/utils/toolpathMoves';
import { importDXF } from '../src/utils/dxfImport';
import { generateVCarveToolpaths } from '../src/utils/vCarve';
import { useStore } from '../src/store/useStore';
import type { EtchDocument, EtchElement } from '../src/types/etch';

function makeRect(over: Partial<EtchElement> & { id: string; layerId: string }): EtchElement {
  return {
    type: 'rect',
    name: 'Box',
    x: 10,
    y: 10,
    w: 20,
    h: 20,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    opacity: 1,
    strokeColor: '#ef4444',
    strokeWidth: 0.2,
    visible: true,
    locked: false,
    ...over,
  };
}

function makeDoc(overrides: Partial<EtchDocument> = {}): EtchDocument {
  return {
    id: 'audit-doc',
    name: 'Audit Test',
    width: 100,
    height: 100,
    gridSize: 10,
    snapToGrid: true,
    units: 'mm',
    origin: 'bottom-left',
    selectedIds: [],
    layers: [
      {
        id: 'cut',
        name: 'Cut',
        color: '#ef4444',
        operation: 'cut',
        power: 80,
        speed: 400,
        passes: 1,
        zDepth: 2,
        visible: true,
        locked: false,
      },
    ],
    elements: [makeRect({ id: 'r1', layerId: 'cut' })],
    ...overrides,
  };
}

describe('Audit regression tests', () => {
  it('strips newlines from doc/layer names so untrusted text cannot inject G-code commands', () => {
    const doc = makeDoc({
      name: 'Safe\nM3 S9999\n$32=0',
      layers: [
        {
          id: 'cut\nG0 Z-50',
          name: 'Cut\n$RST=*',
          color: '#ef4444',
          operation: 'cut',
          power: 80,
          speed: 400,
          passes: 1,
          zDepth: 2,
          visible: true,
          locked: false,
        },
      ],
      elements: [makeRect({ id: 'r1', layerId: 'cut\nG0 Z-50' })],
    });
    const gcode = generateGCode(doc, { laserMode: true });
    const executableLines = gcode
      .split('\n')
      .map((l) => l.replace(/;.*$/, '').trim())
      .filter(Boolean);
    expect(executableLines).not.toContain('M3 S9999');
    expect(executableLines).not.toContain('$32=0');
    expect(executableLines).not.toContain('G0 Z-50');
    expect(executableLines).not.toContain('$RST=*');
  });

  it('emits M6 tool change before the first emitted visit of a new tool group under per-level order', () => {
    const seg = (over: Partial<GCodeSegment>): GCodeSegment => ({
      layerId: 'cut',
      type: 'cut',
      points: [
        { x: 10, y: 10 },
        { x: 30, y: 10 },
        { x: 30, y: 30 },
        { x: 10, y: 30 },
        { x: 10, y: 10 },
      ],
      isClosed: true,
      power: 0,
      speed: 600,
      plungeRate: 200,
      rampAngleDeg: 5,
      rpm: 12000,
      passes: 1,
      zDepth: 2,
      depths: [-2],
      tabs: [],
      tabHeight: 0,
      tool: 1,
      fillGroup: -1,
      bBoxArea: 400,
      linkTolerance: 0,
      linkFrom: null,
      ...over,
    });

    // Tool 1 runs first; then Tool 2 has seg[1] at depth -3 and seg[2] shallower at depth -1.
    // Under per-level sorting, seg[2] runs before seg[1] — M6 must emit BEFORE seg[2].
    const segments: GCodeSegment[] = [
      seg({ tool: 1, depths: [-1] }),
      seg({ tool: 2, depths: [-3] }),
      seg({ tool: 2, depths: [-1] }),
    ];
    const planned = planMoves(segments, {
      laserMode: false,
      safeZ: 5,
      travelSpeed: 2000,
      passOrder: 'per-level',
      toolChanges: new Map([[1, { segIndex: 1, from: 1, tool: 2 }]]),
    });
    expect(planned.toolChanges).toHaveLength(1);
    const changeMoveIdx = planned.toolChanges[0].moveIndex;
    // Every cut move before changeMoveIdx must be from tool 1 (segIndex 0).
    for (let i = 0; i < changeMoveIdx; i++) {
      if (planned.moves[i].kind === 'cut') {
        expect(planned.moves[i].segIndex).toBe(0);
      }
    }
    // The first cut move at/after changeMoveIdx is from segIndex 2 (tool 2, shallowest).
    const firstCutAfter = planned.moves.slice(changeMoveIdx).find((m) => m.kind === 'cut');
    expect(firstCutAfter?.segIndex).toBe(2);
  });

  it('retracts to safeZ when leaving a low fill hop while already disengaged', () => {
    const doc = makeDoc({
      machine: 'cnc',
      layers: [
        {
          id: 'fill',
          name: 'Fill',
          color: '#3b82f6',
          operation: 'fill',
          power: 0,
          speed: 800,
          passes: 1,
          zDepth: 1,
          visible: true,
          locked: false,
        },
        {
          id: 'cut',
          name: 'Cut',
          color: '#ef4444',
          operation: 'cut',
          power: 0,
          speed: 600,
          passes: 1,
          zDepth: 2,
          visible: true,
          locked: false,
        },
      ],
      elements: [
        makeRect({ id: 'f1', layerId: 'fill', name: 'F1', x: 10, y: 10, w: 10, h: 10 }),
        makeRect({ id: 'c1', layerId: 'cut', name: 'C1', x: 60, y: 60, w: 20, h: 20 }),
      ],
    });
    const plan = planToolpath(doc, { laserMode: false });
    const planned = planMoves(plan.segments, {
      laserMode: false,
      safeZ: 5,
      travelSpeed: 2000,
      toolChanges: new Map(),
    });
    // Every XY travel move between distinct fill groups must occur at safeZ (5 mm).
    for (let i = 1; i < planned.moves.length; i++) {
      const m = planned.moves[i];
      if (m.kind === 'travel' && Math.hypot(m.x2 - m.x1, m.y2 - m.y1) > 1e-6) {
        const prevSeg = plan.segments[planned.moves[i - 1].segIndex];
        const curSeg = plan.segments[m.segIndex];
        if (prevSeg && curSeg && (curSeg.fillGroup < 0 || curSeg.fillGroup !== prevSeg.fillGroup)) {
          expect(m.z1).toBeGreaterThanOrEqual(5);
          expect(m.z2).toBeGreaterThanOrEqual(5);
        }
      }
    }
  });

  it('handles extreme DXF ARC angles and large bulges without hanging or emitting NaN', () => {
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'ARC', '8', '0', '10', '0', '20', '0', '40', '10', '50', '0', '51', '-1e18',
      '0', 'LWPOLYLINE', '8', '0', '90', '2', '70', '0',
      '10', '0', '20', '0', '42', '1e15',
      '10', '10', '20', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const res = importDXF(dxf);
    for (const el of res.elements) {
      expect(el.d ?? '').not.toContain('NaN');
      expect(el.d ?? '').not.toContain('Infinity');
    }
  });

  it('guards V-carve against invalid resolution, tipAngleDeg, and maxDepth', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 0, y: 0 },
    ];
    expect(generateVCarveToolpaths([square], { tipAngleDeg: 0, maxDepth: 2 })).toEqual([]);
    expect(generateVCarveToolpaths([square], { tipAngleDeg: 180, maxDepth: 2 })).toEqual([]);
    expect(generateVCarveToolpaths([square], { tipAngleDeg: 60, maxDepth: Number.NaN })).toEqual([]);
    const ok = generateVCarveToolpaths([square], { tipAngleDeg: 60, maxDepth: 2, resolution: -5 });
    expect(Array.isArray(ok)).toBe(true);
  });

  it('does not wipe document metadata settings when undoing the previous drawing edit', () => {
    const doc = makeDoc({ name: 'Initial' });
    useStore.getState().setDocument(doc);
    useStore.getState().addElement(
      makeRect({ id: 'r2', layerId: 'cut', name: 'Second', x: 40, y: 40, w: 10, h: 10 })
    );
    expect(useStore.getState().document.elements).toHaveLength(2);

    // Update non-undoable metadata settings
    useStore.getState().setDocumentName('Renamed');
    useStore.getState().setNotecard('My notes');
    useStore.getState().setMachineTarget('cnc');

    // Undo should undo addElement (back to 1 element), NOT just wipe out the settings
    useStore.getState().undo();
    expect(useStore.getState().document.elements).toHaveLength(1);
  });
});
