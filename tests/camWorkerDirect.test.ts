import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WorkerCamRequest, WorkerCamResponse } from '../src/workers/cam.worker';
import type { EtchDocument, EtchElement, EtchLayer } from '../src/types/etch';
import { DEFAULT_IMAGE_OPTIONS } from '../src/utils/imageProcessor';

// Importing the worker module registers `self.onmessage`.
import '../src/workers/cam.worker';

function makeDoc(): EtchDocument {
  const layer: EtchLayer = {
    id: 'l-cut',
    name: 'Cut',
    color: '#ef4444',
    operation: 'cut',
    visible: true,
    locked: false,
    speed: 1000,
    power: 80,
    passes: 1,
    zDepth: 2,
  };
  const rect: EtchElement = {
    id: 'r1',
    name: 'Box',
    type: 'rect',
    layerId: 'l-cut',
    x: 20,
    y: 20,
    w: 40,
    h: 30,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    opacity: 1,
    strokeWidth: 1,
    visible: true,
    locked: false,
  };
  return {
    id: 'doc-worker',
    name: 'Worker Test',
    width: 200,
    height: 150,
    gridSize: 10,
    snapToGrid: false,
    units: 'mm',
    origin: 'top-left',
    machine: 'laser',
    layers: [layer],
    elements: [rect],
    selectedIds: [],
  };
}

describe('cam.worker self.onmessage router', () => {
  let posted: WorkerCamResponse[];
  let postSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    posted = [];
    postSpy = vi.spyOn(self, 'postMessage').mockImplementation((msg: unknown) => {
      posted.push(msg as WorkerCamResponse);
    });
  });

  afterEach(() => {
    postSpy.mockRestore();
  });

  function send(req: WorkerCamRequest): WorkerCamResponse {
    expect(self.onmessage).toBeTypeOf('function');
    posted.length = 0;
    self.onmessage!({ data: req } as MessageEvent<WorkerCamRequest>);
    expect(posted).toHaveLength(1);
    return posted[0];
  }

  it('handles PLAN_TOOLPATH', () => {
    const res = send({ id: 1, type: 'PLAN_TOOLPATH', payload: { doc: makeDoc() } });
    expect(res.id).toBe(1);
    expect(res.success).toBe(true);
    if (res.success) {
      const plan = res.result as { segments: unknown[] };
      expect(plan.segments.length).toBeGreaterThan(0);
    }
  });

  it('handles GENERATE_GCODE', () => {
    const res = send({ id: 2, type: 'GENERATE_GCODE', payload: { doc: makeDoc() } });
    expect(res.id).toBe(2);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(typeof res.result).toBe('string');
      expect(res.result as string).toContain('G21');
      expect(res.result as string).toContain('G90');
      expect(res.result as string).toContain('G1');
    }
  });

  it('handles PLAN_PROGRAM with plan, gcode, and timeline', () => {
    const res = send({
      id: 3,
      type: 'PLAN_PROGRAM',
      payload: {
        doc: makeDoc(),
        opts: { laserMode: true },
        timeline: { travelSpeed: 3000, laserMode: true },
      },
    });
    expect(res.id).toBe(3);
    expect(res.success).toBe(true);
    if (res.success) {
      const out = res.result as {
        plan: { segments: unknown[] };
        gcode: string;
        timeline: { minutes: number; moves: unknown[] };
      };
      expect(out.plan.segments.length).toBeGreaterThan(0);
      expect(out.gcode).toContain('G1');
      expect(out.timeline.minutes).toBeGreaterThan(0);
      expect(out.timeline.moves.length).toBeGreaterThan(0);
    }
  });

  it('handles HATCH_CONTOURS', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 20 },
      { x: 0, y: 20 },
      { x: 0, y: 0 },
    ];
    const res = send({
      id: 4,
      type: 'HATCH_CONTOURS',
      payload: { contours: [square], options: { spacing: 2, angle: 0 } },
    });
    expect(res.id).toBe(4);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(Array.isArray(res.result)).toBe(true);
      expect((res.result as unknown[]).length).toBeGreaterThan(5);
    }
  });

  it('handles FIT_ARCS', () => {
    const arcPoints = Array.from({ length: 32 }, (_, i) => {
      const a = (i / 31) * Math.PI;
      return { x: 50 + 20 * Math.cos(a), y: 50 + 20 * Math.sin(a) };
    });
    const res = send({
      id: 5,
      type: 'FIT_ARCS',
      payload: { points: arcPoints, tolerance: 0.05 },
    });
    expect(res.id).toBe(5);
    expect(res.success).toBe(true);
    if (res.success) {
      const cmds = res.result as { type: string }[];
      expect(cmds.some((c) => c.type === 'arc')).toBe(true);
    }
  });

  it('handles FLOOD_FILL inside an enclosed rectangle', () => {
    const res = send({
      id: 6,
      type: 'FLOOD_FILL',
      payload: { doc: makeDoc(), seed: { x: 40, y: 35 } },
    });
    expect(res.id).toBe(6);
    expect(res.success).toBe(true);
    if (res.success) {
      const fill = res.result as { d?: string; areaMm2?: number; error?: string };
      expect(fill.error).toBeUndefined();
      expect(fill.d).toBeTruthy();
      expect(fill.areaMm2).toBeGreaterThan(100);
    }
  });

  it('handles TRACE_IMAGE in vector mode', () => {
    const width = 10;
    const height = 10;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const val = x >= 3 && x <= 6 && y >= 3 && y <= 6 ? 0 : 255;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
        data[idx + 3] = 255;
      }
    }
    const res = send({
      id: 7,
      type: 'TRACE_IMAGE',
      payload: {
        width,
        height,
        data,
        options: { ...DEFAULT_IMAGE_OPTIONS, mode: 'vector', threshold: 128 },
        scaleX: 1,
        scaleY: 1,
      },
    });
    expect(res.id).toBe(7);
    expect(res.success).toBe(true);
    if (res.success) {
      const traced = res.result as { mode: string; detailCount: number };
      expect(traced.mode).toBe('vector');
      expect(traced.detailCount).toBeGreaterThan(0);
    }
  });

  it('responds with success: false on unknown request types', () => {
    const res = send({
      id: 99,
      type: 'UNKNOWN_OPERATION',
      payload: {},
    } as unknown as WorkerCamRequest);
    expect(res.id).toBe(99);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error).toContain('Unknown worker request type');
      expect(res.error).toContain('UNKNOWN_OPERATION');
    }
  });

  it('catches runtime exceptions and posts a structured error response', () => {
    const res = send({
      id: 100,
      type: 'PLAN_TOOLPATH',
      payload: { doc: null as unknown as EtchDocument },
    });
    expect(res.id).toBe(100);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.length).toBeGreaterThan(0);
    }
  });
});
