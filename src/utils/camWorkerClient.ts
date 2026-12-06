import type {
  WorkerCamRequest,
  WorkerCamResponse,
  TraceImagePayload,
} from '../workers/cam.worker';
import {
  executeCamRequest,
  type CamRequestPayload,
  type TraceResult,
} from './camExecute';
import {
  readLaserKerf,
  readLaserSource,
  readMotionProfile,
  readSpindleRange,
} from './machineSettings';
import { readCncTools } from './tooling';
import type { ImageProcessOptions } from './imageProcessor';
import type { planToolpath, GCodeOptions } from './gcodeExporter';
import type { Timeline } from './toolpathTimeline';
import type { PathCommand } from './arcFitting';
import type { Pt } from './pathFlatten';
import type { EtchDocument } from '../types/etch';
import type { FloodFillFailure, FloodFillResult } from './floodFill';

export type { TraceResult, CamRequestPayload };

/** The plan, the file and the animation, from one traversal of the document. */
export interface ProgramResult {
  plan: ReturnType<typeof planToolpath>;
  gcode: string;
  timeline: Timeline;
}

/**
 * Options without the keys a caller set to `undefined`.
 *
 * `{ customCncTools: undefined }` is how a component says "I have no rack to
 * hand you", and spread over the stamped defaults it would erase the real one
 * and put the worker back on its own defaults — the bug the stamping exists for.
 */
function stripUndefined<T extends object>(opts: T | undefined): Partial<T> {
  if (!opts) return {};
  return Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function makeAbortError(message = 'CAM request aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

interface PendingEntry {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  cleanup?: () => void;
}

interface QueuedPlanProgram {
  req: Extract<CamRequestPayload, { type: 'PLAN_PROGRAM' }>;
  resolve: (val: ProgramResult) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  cleanup?: () => void;
}

class CamWorkerClient {
  private worker: Worker | null = null;
  private reqId = 1;
  /*
   * One entry per request in flight. The result type is `unknown` because this
   * map holds every kind of reply the worker can send at once; each public
   * method casts its own back, which is where the shape is actually known.
   */
  private pending = new Map<number, PendingEntry>();
  /** At most one PLAN_PROGRAM runs in the worker at a time; newer ones coalesce here. */
  private activePlanProgramId: number | null = null;
  private queuedPlanProgram: QueuedPlanProgram | null = null;

  constructor() {
    this.initWorker();
  }

  private handleWorkerCrash(reason: string) {
    this.failPending(new Error(reason));
    this.worker?.terminate();
    this.worker = null;
  }

  private initWorker() {
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(
          new URL('../workers/cam.worker.ts', import.meta.url),
          { type: 'module' }
        );
        this.worker.onmessage = (e: MessageEvent<WorkerCamResponse>) => {
          const res = e.data;
          const wasActivePlan = res.id === this.activePlanProgramId;
          if (wasActivePlan) this.activePlanProgramId = null;

          const handler = this.pending.get(res.id);
          if (handler) {
            this.pending.delete(res.id);
            handler.cleanup?.();
            if (res.success) {
              handler.resolve(res.result);
            } else {
              handler.reject(new Error(res.error));
            }
          }

          if (wasActivePlan) this.flushQueuedPlanProgram();
        };
        this.worker.onerror = (err) => {
          console.warn('CAM Worker error, falling back to main thread:', err);
          // A worker that died this way will never post a reply, so anything
          // already awaiting one has to be settled here — left pending, the
          // caller hangs forever (and the MCP bridge's "MCP Active" pill, which
          // is lowered in that caller's `finally`, stays up for the rest of the
          // session). Dropping the worker also sends the next request down the
          // main-thread path rather than into a corpse.
          this.handleWorkerCrash(`CAM worker failed: ${err.message || 'unknown error'}`);
        };
        this.worker.onmessageerror = () => {
          console.warn('CAM Worker message error, falling back to main thread');
          this.handleWorkerCrash('CAM worker failed: message serialization error');
        };
      } catch (err) {
        console.warn('Failed to initialize CAM Worker, using main thread:', err);
        this.worker = null;
      }
    }
  }

  private failPending(err: Error) {
    this.activePlanProgramId = null;
    const queued = this.queuedPlanProgram;
    this.queuedPlanProgram = null;
    if (queued) {
      queued.cleanup?.();
      queued.reject(err);
    }
    for (const handler of this.pending.values()) {
      handler.cleanup?.();
      handler.reject(err);
    }
    this.pending.clear();
  }

  private flushQueuedPlanProgram() {
    if (!this.queuedPlanProgram || this.activePlanProgramId !== null) return;
    const next = this.queuedPlanProgram;
    this.queuedPlanProgram = null;
    next.cleanup?.();
    if (next.signal?.aborted) {
      next.reject(makeAbortError());
      return;
    }
    this.dispatchToWorker<ProgramResult>(next.req, next.signal)
      .then(next.resolve, next.reject);
  }

  private dispatchToWorker<T>(req: CamRequestPayload, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(makeAbortError());

    if (!this.worker) {
      return this.runOnMainThread<T>(req);
    }

    const id = this.reqId++;
    const isPlanProgram = req.type === 'PLAN_PROGRAM';

    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        entry.cleanup?.();
        reject(makeAbortError());
      };

      const cleanup = signal
        ? () => signal.removeEventListener('abort', onAbort)
        : undefined;

      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      this.pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
        cleanup,
      });
      if (isPlanProgram) this.activePlanProgramId = id;

      try {
        this.worker!.postMessage({ ...req, id } as WorkerCamRequest);
      } catch (err) {
        this.pending.delete(id);
        cleanup?.();
        if (isPlanProgram && this.activePlanProgramId === id) {
          this.activePlanProgramId = null;
          this.flushQueuedPlanProgram();
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private sendRequest<T>(req: CamRequestPayload, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(makeAbortError());

    if (this.worker) {
      return this.dispatchToWorker<T>(req, signal);
    }

    return this.runOnMainThread<T>(req);
  }

  private runOnMainThread<T>(req: CamRequestPayload): Promise<T> {
    // Main thread fallback (for Node, Vitest, or fallback)
    try {
      return Promise.resolve(executeCamRequest(req) as T);
    } catch (err) {
      return Promise.reject(err);
    }
  }

  public traceImage(
    imageData: ImageData,
    options: ImageProcessOptions,
    scaleX: number,
    scaleY: number
  ): Promise<TraceResult> {
    const payload: TraceImagePayload = {
      width: imageData.width,
      height: imageData.height,
      data: imageData.data,
      options,
      scaleX,
      scaleY,
    };
    return this.sendRequest<TraceResult>({
      type: 'TRACE_IMAGE',
      payload,
    });
  }

  public floodFill(doc: EtchDocument, seed: Pt): Promise<FloodFillResult | FloodFillFailure> {
    return this.sendRequest({ type: 'FLOOD_FILL', payload: { doc, seed } });
  }

  public hatch(
    contours: Pt[][],
    options: {
      spacing?: number;
      angle?: number;
    }
  ): Promise<Pt[][]> {
    return this.sendRequest({
      type: 'HATCH_CONTOURS',
      payload: { contours, options },
    });
  }

  /**
   * The caller's options with every shop setting stamped in.
   *
   * A worker has no `localStorage`, so each of the exporter's storage reads in
   * `resolveOptions` comes back with its default on that side of the boundary
   * and the real figure on this one. The motion profile was stamped first —
   * a file written against one acceleration and previewed against another —
   * but it was not the only one: the spindle range, the laser source and the
   * kerf were all defaulted too, and the preview modal sends the worker's
   * program to the machine on Run. So a router with a VFD reaching 6,000 RPM
   * was cut at the trim-router 10,000 floor, a 40 W tube at a 10 W diode's
   * speeds, and every laser part offset by the default kerf instead of the
   * measured one. Read here, where the storage is, and sent with the request;
   * anything the caller passed still wins.
   *
   * The motion profile carries the controller's `$30` too, which is both the
   * laser's power full scale and the router's RPM ceiling — so it is the one
   * field that must never be left to the worker.
   */
  private withMotion(opts?: Partial<GCodeOptions>): Partial<GCodeOptions> {
    return {
      motion: readMotionProfile(),
      spindle: readSpindleRange(),
      laser: readLaserSource(),
      laserKerfMm: readLaserKerf(),
      ...stripUndefined(opts),
      // An empty rack means "use the stored one", which in a worker is the
      // default rack — not the cutters this operator actually owns. Placed
      // after stripUndefined(opts) so an explicit `customCncTools: []` cannot
      // overwrite the stored rack.
      customCncTools: opts?.customCncTools?.length ? opts.customCncTools : readCncTools(),
    };
  }

  public planToolpath(
    doc: EtchDocument,
    opts?: Partial<GCodeOptions>
  ): Promise<ReturnType<typeof planToolpath>> {
    return this.sendRequest({
      type: 'PLAN_TOOLPATH',
      payload: { doc, opts: this.withMotion(opts) },
    });
  }

  public generateGCode(
    doc: EtchDocument,
    opts?: Partial<GCodeOptions>
  ): Promise<string> {
    return this.sendRequest({
      type: 'GENERATE_GCODE',
      payload: { doc, opts: this.withMotion(opts) },
    });
  }

  /**
   * The whole program for a document: plan, G-code and preview timeline.
   *
   * One request rather than three, because each of the three is a full
   * traversal of the geometry and the exporter and the timeline would otherwise
   * re-plan the document the caller has just planned. Prefer this over calling
   * `planToolpath` and `generateGCode` separately from a component.
   */
  public planProgram(
    doc: EtchDocument,
    opts: Partial<GCodeOptions>,
    timeline: { travelSpeed: number; laserMode: boolean },
    signal?: AbortSignal
  ): Promise<ProgramResult> {
    if (signal?.aborted) return Promise.reject(makeAbortError());

    const req: Extract<CamRequestPayload, { type: 'PLAN_PROGRAM' }> = {
      type: 'PLAN_PROGRAM',
      payload: { doc, opts: this.withMotion(opts), timeline },
    };

    if (this.worker && this.activePlanProgramId !== null) {
      // Coalesce rapid option/document edits so the worker never burns seconds
      // planning superseded snapshots queued behind an active job.
      if (this.queuedPlanProgram) {
        const prev = this.queuedPlanProgram;
        this.queuedPlanProgram = null;
        prev.cleanup?.();
        prev.reject(makeAbortError('Superseded by newer plan request'));
      }

      return new Promise<ProgramResult>((resolve, reject) => {
        const entry: QueuedPlanProgram = { req, resolve, reject, signal };
        if (signal) {
          const onAbort = () => {
            if (this.queuedPlanProgram === entry) {
              this.queuedPlanProgram = null;
              entry.cleanup?.();
              reject(makeAbortError());
            }
          };
          entry.cleanup = () => signal.removeEventListener('abort', onAbort);
          signal.addEventListener('abort', onAbort, { once: true });
        }
        this.queuedPlanProgram = entry;
      });
    }

    return this.sendRequest<ProgramResult>(req, signal);
  }

  public fitArcs(
    points: Pt[],
    tolerance?: number
  ): Promise<PathCommand[]> {
    return this.sendRequest({
      type: 'FIT_ARCS',
      payload: { points, tolerance },
    });
  }
}

export const camWorker = new CamWorkerClient();
