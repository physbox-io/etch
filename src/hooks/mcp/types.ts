import type { useStore } from '../../store/useStore';

/**
 * One command off the bridge, as it arrives.
 *
 * A JSON object from an agent: every handler reads the fields it expects
 * through the small typed readers below and validates them with clear
 * agent-facing error messages.
 */
export type MCPMessage = Record<string, unknown>;

/** Whatever a command chooses to answer with. Always carries `ok`. */
export type MCPResult = Record<string, unknown> & { ok: boolean };

export type MCPStore = ReturnType<typeof useStore.getState>;

export type MCPHandler = (msg: MCPMessage, store: MCPStore) => MCPResult | Promise<MCPResult>;

/** Millimetres, to the micron — past that it is float noise, not a dimension. */
export const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * Read a number an agent sent, falling back when it sent nothing.
 *
 * Accepts the string form as well as the number. An agent sends `"0.1"` about
 * half the time — it is JSON on the wire and the model on the other end is not
 * consistent about quoting — and refusing that is being strict rather than
 * being careful: the value is a perfectly good tenth of a millimetre. What is
 * NOT accepted is a string that is not a number, which comes back as NaN and is
 * caught by the caller's own check.
 */
export const num = (v: unknown, fallback: number): number => {
  if (v === undefined || v === null || v === '') return fallback;
  return typeof v === 'number' ? v : Number(v);
};

export const asString = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined;

export const asNonEmptyString = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 ? v : undefined;

export const asNumber = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

export const asRecord = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

export const asStringArray = (v: unknown): string[] | undefined =>
  Array.isArray(v)
    ? v.filter((item): item is string => typeof item === 'string')
    : undefined;

/** Registers each `[aliases, handler]` pair into a flat command map. */
export function registerAliases(
  entries: ReadonlyArray<readonly [readonly string[], MCPHandler]>
): Record<string, MCPHandler> {
  const map: Record<string, MCPHandler> = {};
  for (const [names, handler] of entries) {
    for (const name of names) {
      map[name] = handler;
    }
  }
  return map;
}
