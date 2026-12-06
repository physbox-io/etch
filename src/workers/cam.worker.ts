import {
  executeCamRequest,
  type CamRequestPayload,
  type TraceImagePayload,
} from '../utils/camExecute';

export type { TraceImagePayload };

export type WorkerCamRequest = CamRequestPayload & { id: number };

export type WorkerCamResponse =
  | { id: number; success: true; result: unknown }
  | { id: number; success: false; error: string };

self.onmessage = (e: MessageEvent<WorkerCamRequest>) => {
  const req = e.data;
  try {
    const result = executeCamRequest(req);
    respondSuccess(req.id, result);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    respondError(req.id, errorMsg);
  }
};

function respondSuccess(id: number, result: unknown) {
  self.postMessage({ id, success: true, result } as WorkerCamResponse);
}

function respondError(id: number, error: string) {
  self.postMessage({ id, success: false, error } as WorkerCamResponse);
}
