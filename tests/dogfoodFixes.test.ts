import { describe, it, expect, beforeEach } from 'vitest';
import { planToolpath, planProgramMoves, generateGCode } from '../src/utils/gcodeExporter';
import { clearGeomBBoxCache } from '../src/utils/geom';
import { planLivingHinge } from '../src/utils/livingHinge';
import { planPerforation, perforationField } from '../src/utils/perforation';
import { buildTestGrid, DEFAULT_TEST_GRID } from '../src/utils/testGrid';
import { encodeGray, rasterSampler } from '../src/utils/rasterImage';
import { cutTopologyProblems } from '../src/utils/cutTopology';
import { useStore } from '../src/store/useStore';
import { handleMCPCommand } from '../src/hooks/useMCPBridge';
import type { EtchDocument, EtchElement } from '../src/types/etch';

function makeDoc(over: Partial<EtchDocument> = {}): EtchDocument {
  return {
    id: 'doc_test',
    name: 'Test',
    width: 240,
    height: 160,
    gridSize: 10,
    snapToGrid: false,
    machine: 'cnc',
    material: 'hardwood',
    stockThickness: 18,
    origin: 'top-left',
    layers: [
      {
        id: 'cut',
        name: 'Cut',
        color: '#ef4444',
        operation: 'cut',
        visible: true,
        locked: false,
        speed: 1200,
        power: 100,
        passes: 1,
        zDepth: 18.5,
        cutSide: 'outside',
        tabs: true,
        tool: 1,
      },
      {
        id: 'pocket',
        name: 'Pocket',
        color: '#f59e0b',
        operation: 'fill',
        visible: true,
        locked: false,
        speed: 1200,
        power: 100,
        passes: 1,
        zDepth: 10,
        tool: 6,
      },
    ],
    elements: [],
    ...over,
  } as EtchDocument;
}

describe('Dogfooding P0/P1 regression fixes', () => {
  beforeEach(() => {
    clearGeomBBoxCache();
  });

  it('P0 #1: finishing pass lead-in never rapid-plunges (G0) below Z=0', () => {
    const doc = makeDoc({
      elements: [
        {
          id: 'outer',
          name: 'Outer',
          type: 'rect',
          layerId: 'cut',
          x: 20,
          y: 20,
          w: 180,
          h: 110,
          rx: 10,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#ef4444',
          fillColor: 'none',
          visible: true,
          locked: false,
        } as EtchElement,
      ],
    });
    const { segments } = planToolpath(doc);
    const finishIdx = segments.findIndex((s) => s.finishPass);
    expect(finishIdx).toBeGreaterThanOrEqual(0);
    const { moves } = planProgramMoves(doc);
    const rapidBelowZero = moves.filter(
      (m) => m.segIndex === finishIdx && m.kind === 'travel' && m.z2 < 0
    );
    expect(rapidBelowZero).toEqual([]);
  });

  it('P0 #2: pocket clearing schedules passes by Z-depth horizon so outer rings never cut deeper than the opening ring', () => {
    const doc = makeDoc({
      elements: [
        {
          id: 'p1',
          name: 'Pocket Rect',
          type: 'rect',
          layerId: 'pocket',
          x: 30,
          y: 30,
          w: 80,
          h: 80,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#f59e0b',
          fillColor: '#f59e0b',
          machining: 'filled',
          visible: true,
          locked: false,
        } as EtchElement,
      ],
    });
    const { segments } = planToolpath(doc);
    const { moves } = planProgramMoves(doc);
    const pocketSegIndices = segments
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s.layerId === 'pocket')
      .map(({ i }) => i);
    expect(pocketSegIndices.length).toBeGreaterThan(2);

    const openingIdx = pocketSegIndices[0];
    let openingDeepest = 0;
    for (const m of moves) {
      if (m.kind !== 'cut' && m.kind !== 'ramp') continue;
      if (m.segIndex === openingIdx) {
        openingDeepest = Math.min(openingDeepest, m.z1, m.z2);
      } else if (pocketSegIndices.includes(m.segIndex)) {
        // Outer stepover ring must never descend deeper than the opening ring has already cleared.
        expect(Math.min(m.z1, m.z2)).toBeGreaterThanOrEqual(openingDeepest - 1e-4);
      }
    }
  });

  it('P0 #3: deleteUserPreset preserves the active document on the canvas', async () => {
    const store = useStore.getState();
    const doc = makeDoc({ id: 'doc_custom', name: 'My Custom Faceplate', elements: [] });
    store.setDocument(doc);
    await handleMCPCommand('etch_save_preset', { name: 'Temp Dogfood Preset' });
    await handleMCPCommand('etch_load_preset', { preset: 'user:Temp Dogfood Preset' });
    expect(useStore.getState().document.name).toBe('Temp Dogfood Preset');

    await handleMCPCommand('etch_delete_preset', { name: 'Temp Dogfood Preset' });
    expect(useStore.getState().document.name).toBe('Temp Dogfood Preset');
    expect(useStore.getState().activePreset).toBe('');
  });

  it('P1 #4: holding tabs keep full cut depth along straight edges instead of ramping diagonally across 50+ mm', () => {
    const doc = makeDoc({
      stockThickness: 3,
      layers: [
        {
          id: 'cut',
          name: 'Cut',
          color: '#ef4444',
          operation: 'cut',
          visible: true,
          locked: false,
          speed: 600,
          power: 100,
          passes: 1,
          zDepth: 3.3,
          cutSide: 'outside',
          tabs: true,
          tool: 1,
        },
      ],
      elements: [
        {
          id: 'plate',
          name: 'Faceplate',
          type: 'rect',
          layerId: 'cut',
          x: 10,
          y: 10,
          w: 180,
          h: 100,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#ef4444',
          fillColor: 'none',
          visible: true,
          locked: false,
        } as EtchElement,
      ],
    });
    const { moves } = planProgramMoves(doc);
    // Any climbing move (rising onto a tab) must be short (~2 mm ramp), never a 20+ mm diagonal wedge.
    const longClimbs = moves.filter(
      (m) => m.kind === 'cut' && m.z2 > m.z1 + 0.05 && Math.hypot(m.x2 - m.x1, m.y2 - m.y1) > 5
    );
    expect(longClimbs).toEqual([]);
  });

  it('P1 #5 & #6: cross-layer innerContourFirst cuts living_hinge before outer cut, and bridges skip small enclosed holes', () => {
    const laserDoc = makeDoc({
      machine: 'laser',
      material: 'plywood',
      stockThickness: 3,
      width: 320,
      height: 220,
      layers: [
        {
          id: 'cut',
          name: 'Cut',
          color: '#ef4444',
          operation: 'cut',
          visible: true,
          locked: false,
          speed: 400,
          power: 90,
          passes: 1,
          zDepth: 3,
          bridges: true,
        },
      ],
      elements: [
        {
          id: 'cover',
          name: 'Cover Outer',
          type: 'rect',
          layerId: 'cut',
          x: 15,
          y: 15,
          w: 290,
          h: 190,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#ef4444',
          fillColor: 'none',
          visible: true,
          locked: false,
        } as EtchElement,
        {
          id: 'hole',
          name: 'Small Elastic Hole',
          type: 'circle',
          layerId: 'cut',
          x: 50,
          y: 50,
          r: 2.5,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#ef4444',
          fillColor: 'none',
          visible: true,
          locked: false,
        } as EtchElement,
      ],
    });
    const hinge = planLivingHinge(laserDoc, {
      x: 147.5,
      y: 15,
      width: 25,
      height: 190,
      axis: 'y',
      slitLengthMm: 22,
      bridgeMm: 2,
      pitchMm: 3.2,
    });
    // P1 #10: enclosing cover outline must not trigger "is inside the hinge" warning.
    expect(hinge.notes.some((n) => /Cover Outer.*inside the hinge/i.test(n))).toBe(false);

    laserDoc.layers.push(hinge.layer);
    laserDoc.elements.push(...hinge.elements);

    // P2 #15: living_hinge open slits must not trigger cutTopologyProblems warning.
    const topo = cutTopologyProblems(laserDoc.elements, laserDoc.layers);
    expect(topo.some((p) => p.elementId === hinge.elements[0].id)).toBe(false);

    const { segments } = planToolpath(laserDoc, { laserMode: true, innerContourFirst: true });
    const firstHingeIdx = segments.findIndex((s) => s.layerId === 'living_hinge');
    const lastOuterIdx = segments.reduce(
      (acc, s, i) => (s.layerId === 'cut' && s.bBoxArea > 10000 ? i : acc),
      -1
    );
    expect(firstHingeIdx).toBeGreaterThanOrEqual(0);
    expect(lastOuterIdx).toBeGreaterThan(firstHingeIdx);

    // P1 #6: small 5mm enclosed hole should remain a single closed contour (no bridges).
    const smallHoleSegs = segments.filter((s) => s.layerId === 'cut' && s.bBoxArea < 50);
    expect(smallHoleSegs).toHaveLength(1);
    expect(smallHoleSegs[0].isClosed).toBe(true);
  });

  it('P1 #7: CNC compound-path pocket does not duplicate its clearing rings', () => {
    const ringD =
      'M 20,20 L 120,20 L 120,100 L 20,100 Z M 30,30 L 30,90 L 110,90 L 110,30 Z';
    const doc = makeDoc({
      layers: [
        {
          id: 'pocket_step',
          name: 'Step',
          color: '#f59e0b',
          operation: 'fill',
          visible: true,
          locked: false,
          speed: 1200,
          power: 100,
          passes: 1,
          zDepth: 3,
          tool: 1,
        },
      ],
      elements: [
        {
          id: 'rim',
          name: 'Stepped Rim',
          type: 'path',
          layerId: 'pocket_step',
          x: 0,
          y: 0,
          d: ringD,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#f59e0b',
          fillColor: '#f59e0b',
          machining: 'filled',
          visible: true,
          locked: false,
        } as EtchElement,
      ],
    });
    const { segments } = planToolpath(doc);
    // Every pocket ring should have a distinct bounding area / path (no identical duplicate pair).
    const keys = segments.map(
      (s) => `${s.points.length}:${s.points[0].x.toFixed(2)},${s.points[0].y.toFixed(2)}`
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('P1 #11: buildTestGrid column header labels do not overlap Row 0 test cells', () => {
    const doc = makeDoc({ machine: 'laser', material: 'acrylic', stockThickness: 3 });
    const { document } = buildTestGrid(doc, { ...DEFAULT_TEST_GRID, cols: 4, rows: 3, labels: true });
    const cells = document.elements.filter((e) => e.id.startsWith('tg_cell_0_'));
    const colLabels = document.elements.filter((e) => e.id.startsWith('tg_lx_'));
    const topCellY = Math.min(...cells.map((c) => c.y));
    for (const lbl of colLabels) {
      const bottomOfLabel = lbl.y + (lbl.fontSize ?? 3.5);
      expect(bottomOfLabel).toBeLessThan(topCellY);
    }
  });

  it('P1 #13: rasterSampler preserves pure binary 0/1 values for dithered images', () => {
    const gray = new Uint8Array([0, 255, 255, 0, 0, 255, 255, 0, 0]);
    const el = {
      id: 'img',
      name: 'Dithered',
      type: 'image',
      layerId: 'shade',
      x: 0,
      y: 0,
      w: 30,
      h: 30,
      imgW: 3,
      imgH: 3,
      imageGray: encodeGray(gray),
    } as EtchElement;
    const sample = rasterSampler(el);
    for (let x = 0.3; x < 30; x += 2.7) {
      for (let y = 0.7; y < 30; y += 3.1) {
        const v = sample(x, y);
        expect(v === 0 || v === 1).toBe(true);
      }
    }
  });

  it('P2 #17: perforationField supports 1D vertical tear-off slot strips (axis: "y")', () => {
    const field = perforationField(4, 164, {
      lattice: 'grid',
      shape: 'slot',
      sizeMm: 1.5,
      slotLengthMm: 6,
      pitchMm: 10,
      ramp: 'none',
      axis: 'y',
    });
    expect(field.holes).toBe(16);
    expect(field.minWebMm).toBeCloseTo(4, 4);

    const doc = makeDoc({
      machine: 'laser',
      elements: [
        {
          id: 'outer',
          name: 'Insert Card Outer',
          type: 'rect',
          layerId: 'cut',
          x: 10,
          y: 10,
          w: 200,
          h: 170,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#ef4444',
          fillColor: 'none',
          visible: true,
          locked: false,
        } as EtchElement,
      ],
    });
    const plan = planPerforation(doc, {
      x: 80,
      y: 20,
      width: 4,
      height: 150,
      lattice: 'grid',
      shape: 'slot',
      sizeMm: 1.5,
      slotLengthMm: 6,
      pitchMm: 10,
      ramp: 'none',
      axis: 'y',
    });
    expect(plan.fits).toBe(true);
    expect(plan.notes.some((n) => /Insert Card Outer.*inside/i.test(n))).toBe(false);
  });

  it('P1 #9 & P2 #18: etch_add_element inherits layer color and defaults fill layers to machining: filled', async () => {
    useStore.getState().setDocument(makeDoc());
    const res = await handleMCPCommand('etch_add_element', {
      element: { type: 'circle', layerId: 'pocket', x: 60, y: 60, r: 15, name: 'Coin Dish' },
    });
    expect(res.ok).toBe(true);
    const added = useStore.getState().document.elements.find((e) => e.id === res.addedId);
    expect(added?.strokeColor).toBe('#f59e0b');
    expect(added?.machining).toBe('filled');

    const del = await handleMCPCommand('etch_delete_element', { id: res.addedId });
    expect(del.ok).toBe(true);
    expect(useStore.getState().document.elements).toHaveLength(0);
  });

  it('P3 #27: generateGCode suppresses 0 mm doubled-up line note', () => {
    const doc = makeDoc({
      machine: 'laser',
      stockThickness: 3,
      layers: [
        {
          id: 'cut',
          name: 'Cut',
          color: '#ef4444',
          operation: 'cut',
          visible: true,
          locked: false,
          speed: 400,
          power: 90,
          passes: 1,
          zDepth: 3,
        },
      ],
      elements: [
        {
          id: 'r1',
          name: 'Rect',
          type: 'rect',
          layerId: 'cut',
          x: 10,
          y: 10,
          w: 40,
          h: 40,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#ef4444',
          fillColor: 'none',
          visible: true,
          locked: false,
        } as EtchElement,
      ],
    });
    const gcode = generateGCode(doc, { laserMode: true });
    expect(gcode).not.toMatch(/0 mm of doubled-up line removed/);
  });
});
