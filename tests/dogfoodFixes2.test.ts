import { describe, it, expect } from 'vitest';
import { fitCubics } from '../src/utils/curveFit';
import { planShadeRuns, encodeGray } from '../src/utils/rasterImage';
import { importSVG } from '../src/utils/svgImporter';
import { triangulatePoints } from '../src/utils/vCarve';
import { generateGCode } from '../src/utils/gcodeExporter';
import type { EtchDocument, EtchElement } from '../src/types/etch';

describe('Dogfooding round 2 fixes', () => {
  it('fitCubics does not slice a chord across a circular staircase when hitting split depth', () => {
    // Reproduces the 120x120 circle cutout staircase (r=44 px -> ~25.67 mm on 70 mm image)
    const cx = 35;
    const cy = 35;
    const r = 25.67;
    const n = 220;
    const pts = Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      // Quantize to ~0.583mm pixel lattice like marching squares
      const step = 70 / 120;
      const x = Math.round((cx + r * Math.cos(a)) / step) * step;
      const y = Math.round((cy + r * Math.sin(a)) / step) * step;
      return { x, y };
    });

    const segs = fitCubics([...pts, pts[0]], 0.45, true);
    expect(segs.length).toBeGreaterThan(4);

    // No line segment should slice a chord across the circle (radial error at midpoint stays within tolerance)
    let prev = pts[0];
    let maxRadialErr = 0;
    for (const s of segs) {
      if (s.kind === 'line') {
        const mx = (prev.x + s.end.x) / 2;
        const my = (prev.y + s.end.y) / 2;
        const err = Math.abs(Math.hypot(mx - cx, my - cy) - r);
        if (err > maxRadialErr) maxRadialErr = err;
      }
      prev = s.end;
    }
    expect(maxRadialErr).toBeLessThan(1.0);
  });

  it('planShadeRuns bridges short white gaps on dithered laser images while splitting for CNC', () => {
    // 40x4 alternating black/white dither pattern across 20mm (0.5mm per pixel)
    const imgW = 40;
    const imgH = 4;
    const gray = new Uint8Array(imgW * imgH);
    for (let y = 0; y < imgH; y++) {
      for (let x = 0; x < imgW; x++) {
        gray[y * imgW + x] = (x + y) % 2 === 0 ? 0 : 255;
      }
    }
    const el: EtchElement = {
      id: 'img_dither',
      name: 'Dither Test',
      type: 'image',
      layerId: 'shade',
      x: 0,
      y: 0,
      w: 20,
      h: 4,
      imgW,
      imgH,
      imageGray: encodeGray(gray),
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: 1,
      strokeWidth: 0.2,
      strokeColor: '#000000',
      fillColor: 'none',
      visible: true,
      locked: false,
    };

    const cncRuns = planShadeRuns(el, { pitch: 1, angle: 0, bridgeWhiteMm: 0 });
    const laserRuns = planShadeRuns(el, { pitch: 1, angle: 0, bridgeWhiteMm: 5 });

    // Without bridging, every single dot is a separate run (~20 per row)
    expect(cncRuns.length).toBeGreaterThan(30);
    // With 5mm bridging, each row collapses into 1 continuous modulated run
    expect(laserRuns.length).toBeLessThanOrEqual(imgH + 1);
    // Bridged runs include S0 (intensity 0) transitions across the white pixels
    expect(laserRuns.some((r) => r.intensities.includes(0))).toBe(true);
  });

  it('importSVG preserves parent group rotation on imported text elements', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="80mm" viewBox="0 0 120 80">
      <g data-operation="etch" stroke="#2563eb" transform="translate(60,36) rotate(10)">
        <text x="-18" y="4" font-family="Inter" font-size="7">ETCH SVG</text>
      </g>
    </svg>`;
    const res = importSVG(svg);
    const textEl = res.elements.find((e) => e.type === 'text');
    expect(textEl).toBeDefined();
    expect(textEl!.rotation).toBeCloseTo(10, 2);
  });

  it('triangulatePoints handles 400-point contours rapidly via sweep-line Bowyer-Watson', () => {
    const pts = Array.from({ length: 400 }, (_, i) => {
      const a = (i / 400) * Math.PI * 2;
      const r = 30 + (i % 2 === 0 ? 0 : 2);
      return { x: 50 + r * Math.cos(a), y: 50 + r * Math.sin(a) };
    });
    const t0 = performance.now();
    const tris = triangulatePoints(pts);
    const elapsed = performance.now() - t0;
    expect(tris.length).toBeGreaterThan(300);
    expect(elapsed).toBeLessThan(250);
  });

  it('emits CNC Tool Change block before the new segment header and accurate multi-pass finish note', () => {
    const doc: EtchDocument = {
      id: 'doc_cnc_test',
      name: 'CNC Tool Change Test',
      width: 120,
      height: 100,
      gridSize: 10,
      snapToGrid: true,
      units: 'mm',
      origin: 'bottom-left',
      machine: 'cnc',
      material: 'hardwood',
      stockThickness: 18,
      layers: [
        {
          id: 'etch',
          name: 'Engrave',
          color: '#16a34a',
          operation: 'etch',
          visible: true,
          locked: false,
          speed: 800,
          power: 100,
          passes: 1,
          zDepth: 1,
          tool: 3, // 60° V-bit
        },
        {
          id: 'cut',
          name: 'Profile',
          color: '#dc2626',
          operation: 'cut',
          visible: true,
          locked: false,
          speed: 800,
          power: 100,
          passes: 1,
          zDepth: 18,
          tabs: true,
          tool: 1, // 1/8" flat end mill
        },
      ],
      selectedIds: [],
      elements: [
        {
          id: 'e1',
          name: 'Groove',
          type: 'rect',
          layerId: 'etch',
          x: 20,
          y: 20,
          w: 60,
          h: 40,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#16a34a',
          fillColor: 'none',
          visible: true,
          locked: false,
        },
        {
          id: 'e2',
          name: 'Outer',
          type: 'rect',
          layerId: 'cut',
          x: 10,
          y: 10,
          w: 80,
          h: 60,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          strokeWidth: 0.5,
          strokeColor: '#dc2626',
          fillColor: 'none',
          visible: true,
          locked: false,
        },
      ],
    };

    const gcode = generateGCode(doc, { laserMode: false });

    // Tool change must appear BEFORE the first CUT segment header
    const tcIdx = gcode.indexOf('; --- Tool change:');
    const cutSegIdx = gcode.indexOf('(CUT) --- Layer: cut ---');
    expect(tcIdx).toBeGreaterThan(-1);
    expect(cutSegIdx).toBeGreaterThan(-1);
    expect(tcIdx).toBeLessThan(cutSegIdx);

    // 18mm hardwood through-cut uses multi-pass axial finishing, not "one light lap"
    expect(gcode).toMatch(/finished with up to \d+ light axial laps at the line/);
    expect(gcode).not.toContain('finished with one light lap at the line');
  });
});
