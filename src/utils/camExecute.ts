import {
  traceMarchingSquares,
  traceCutoutOutline,
  generateHalftoneCompoundPath,
  generateScanlinePaths,
  type ImageProcessOptions,
} from './imageProcessor';
import { hatchContours } from './hatchFill';
import { planToolpath, generateGCode, type GCodeOptions } from './gcodeExporter';
import { buildTimeline, type Timeline } from './toolpathTimeline';
import { fitArcsToPolyline, type PathCommand } from './arcFitting';
import type { Pt } from './pathFlatten';
import type { EtchDocument } from '../types/etch';
import { floodFillRegion, type FloodFillFailure, type FloodFillResult } from './floodFill';

export interface TraceImagePayload {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  options: ImageProcessOptions;
  scaleX: number;
  scaleY: number;
}

export interface TraceResult {
  mode: 'vector' | 'halftone' | 'scanline' | 'shade';
  paths?: string[];
  pathD?: string;
  lines?: string[];
  compoundD?: string;
  detailCount: number;
  /** The cut line around a cut-out subject; absent when cutout is off or found no edge. */
  outlineD?: string;
}

export type CamRequestPayload =
  | { type: 'TRACE_IMAGE'; payload: TraceImagePayload }
  | {
      type: 'HATCH_CONTOURS';
      payload: {
        contours: Pt[][];
        options: {
          spacing?: number;
          angle?: number;
        };
      };
    }
  | {
      type: 'PLAN_TOOLPATH';
      payload: { doc: EtchDocument; opts?: Partial<GCodeOptions> };
    }
  | {
      type: 'GENERATE_GCODE';
      payload: { doc: EtchDocument; opts?: Partial<GCodeOptions> };
    }
  | {
      type: 'PLAN_PROGRAM';
      payload: {
        doc: EtchDocument;
        opts?: Partial<GCodeOptions>;
        timeline: { travelSpeed: number; laserMode: boolean };
      };
    }
  | {
      type: 'FLOOD_FILL';
      payload: { doc: EtchDocument; seed: Pt };
    }
  | {
      type: 'FIT_ARCS';
      payload: { points: Pt[]; tolerance?: number };
    };

export interface CamResponseMap {
  TRACE_IMAGE: TraceResult;
  HATCH_CONTOURS: Pt[][];
  PLAN_TOOLPATH: ReturnType<typeof planToolpath>;
  GENERATE_GCODE: string;
  PLAN_PROGRAM: {
    plan: ReturnType<typeof planToolpath>;
    gcode: string;
    timeline: Timeline;
  };
  FLOOD_FILL: FloodFillResult | FloodFillFailure;
  FIT_ARCS: PathCommand[];
}

/**
 * Single source of truth for executing CAM requests, shared by both
 * `src/workers/cam.worker.ts` and the main-thread fallback in `camWorkerClient.ts`.
 */
export function executeCamRequest(req: CamRequestPayload): CamResponseMap[CamRequestPayload['type']] {
  switch (req.type) {
    case 'TRACE_IMAGE': {
      const { width, height, data, options, scaleX, scaleY } = req.payload;
      const fakeImageData = {
        width,
        height,
        data,
        colorSpace: 'srgb' as PredefinedColorSpace,
      } as ImageData;

      // The cut line around a cut-out subject, whatever mode the inside is
      // in. Empty when cutout is off, so it is simply absent from the reply.
      const outlineD = options.cutout
        ? traceCutoutOutline(fakeImageData, options, scaleX, scaleY).join(' ') || undefined
        : undefined;

      if (options.mode === 'vector') {
        const paths = traceMarchingSquares(fakeImageData, options, scaleX, scaleY);
        return {
          mode: 'vector',
          paths,
          detailCount: paths.length,
          compoundD: paths.join(' '),
          outlineD,
        };
      }
      if (options.mode === 'halftone') {
        const { pathD, dotCount } = generateHalftoneCompoundPath(fakeImageData, options, scaleX, scaleY);
        return {
          mode: 'halftone',
          pathD,
          detailCount: dotCount,
          outlineD,
        };
      }
      if (options.mode === 'scanline') {
        const lines = generateScanlinePaths(fakeImageData, options, scaleX, scaleY);
        return {
          mode: 'scanline',
          lines,
          detailCount: lines.length,
          compoundD: lines.join(' '),
          outlineD,
        };
      }
      return {
        mode: 'shade',
        detailCount: Math.max(1, Math.round(options.targetHeight / Math.max(0.05, options.shadePitch))),
        outlineD,
      };
    }
    case 'HATCH_CONTOURS': {
      const { contours, options } = req.payload;
      return hatchContours(contours, options.angle ?? 0, options.spacing ?? 1);
    }
    case 'PLAN_TOOLPATH': {
      const { doc, opts } = req.payload;
      return planToolpath(doc, opts);
    }
    case 'GENERATE_GCODE': {
      const { doc, opts } = req.payload;
      return generateGCode(doc, opts);
    }
    case 'PLAN_PROGRAM': {
      const { doc, opts, timeline } = req.payload;
      const plan = planToolpath(doc, opts);
      return {
        plan,
        gcode: generateGCode(doc, opts, plan),
        timeline: buildTimeline(plan.segments, {
          ...timeline,
          passOrder: opts?.passOrder,
          overscan: opts?.overscan,
          stock: { width: doc.width, height: doc.height },
          motion: opts?.motion,
        }),
      };
    }
    case 'FIT_ARCS': {
      const { points, tolerance } = req.payload;
      return fitArcsToPolyline(points, tolerance);
    }
    case 'FLOOD_FILL':
      return floodFillRegion(req.payload.doc, req.payload.seed);
    default: {
      const exhaustive: never = req;
      throw new Error(`Unknown worker request type: ${String((exhaustive as { type?: unknown }).type)}`);
    }
  }
}
