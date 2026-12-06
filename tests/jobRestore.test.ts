import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  restoreInterruptedJob,
  watchForInterruptedJob,
  subscribeRemoteJob,
  recheckInterruptedJob,
} from '../src/utils/jobRestore';
import { webSerialManager } from '../src/utils/webSerialManager';
import { useStore } from '../src/store/useStore';

type Restorable = Awaited<ReturnType<typeof webSerialManager.restoreInterruptedJob>>;

const FAKE_CHECKPOINT = { id: 'cp-1' } as unknown as NonNullable<Restorable>;

describe('jobRestore', () => {
  beforeEach(() => {
    useStore.setState({ isGCodeModalOpen: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens the Make/G-code modal when an interrupted job is found', async () => {
    const spy = vi
      .spyOn(webSerialManager, 'restoreInterruptedJob')
      .mockResolvedValue(FAKE_CHECKPOINT);
    await restoreInterruptedJob();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(useStore.getState().isGCodeModalOpen).toBe(true);
  });

  it('leaves the modal closed when no interrupted job exists', async () => {
    vi.spyOn(webSerialManager, 'restoreInterruptedJob').mockResolvedValue(null);
    await restoreInterruptedJob();
    expect(useStore.getState().isGCodeModalOpen).toBe(false);
  });

  it('deduplicates concurrent restore calls and allows a fresh call after settling', async () => {
    let resolveFirst!: (found: Restorable) => void;
    const firstPromise = new Promise<Restorable>((resolve) => {
      resolveFirst = resolve;
    });
    const spy = vi
      .spyOn(webSerialManager, 'restoreInterruptedJob')
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce(null);

    const p1 = restoreInterruptedJob();
    const p2 = restoreInterruptedJob();
    expect(spy).toHaveBeenCalledTimes(1);

    resolveFirst(FAKE_CHECKPOINT);
    await Promise.all([p1, p2]);
    expect(useStore.getState().isGCodeModalOpen).toBe(true);

    // Once settled, a new call runs again.
    await restoreInterruptedJob();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('swallows offline/checkpoint errors and resets in-flight state', async () => {
    const spy = vi
      .spyOn(webSerialManager, 'restoreInterruptedJob')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(FAKE_CHECKPOINT);

    await expect(restoreInterruptedJob()).resolves.toBeUndefined();
    expect(useStore.getState().isGCodeModalOpen).toBe(false);

    // Subsequent call succeeds after failure cleared `restoring`.
    await restoreInterruptedJob();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(useStore.getState().isGCodeModalOpen).toBe(true);
  });

  it('watches visibilitychange and focus, ignores hidden tab, and cleans up listeners', async () => {
    const spy = vi.spyOn(webSerialManager, 'restoreInterruptedJob').mockResolvedValue(null);

    const stop = watchForInterruptedJob();
    // Initial check on mount.
    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(1);

    // Focus while visible triggers a re-check.
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(2);

    // Visibility change while hidden is ignored.
    const visSpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(2);

    // Visibility change back to visible triggers a re-check.
    visSpy.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(3);

    // Cleanup removes both listeners.
    stop();
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('delegates subscribeRemoteJob to the checkpoint or returns a safe no-op', () => {
    const unsub = vi.fn();
    const sub = vi.fn(() => unsub);
    vi.spyOn(webSerialManager, 'getCheckpoint').mockReturnValue({
      subscribeRemoteJob: sub,
    } as unknown as ReturnType<typeof webSerialManager.getCheckpoint>);

    const listener = vi.fn();
    const ret = subscribeRemoteJob(listener);
    expect(sub).toHaveBeenCalledWith(listener);
    expect(ret).toBe(unsub);

    vi.spyOn(webSerialManager, 'getCheckpoint').mockReturnValue(null);
    const noop = subscribeRemoteJob(listener);
    expect(() => noop()).not.toThrow();
  });

  it('exposes recheckInterruptedJob as a fire-and-forget trigger', async () => {
    const spy = vi
      .spyOn(webSerialManager, 'restoreInterruptedJob')
      .mockResolvedValue(FAKE_CHECKPOINT);
    recheckInterruptedJob();
    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
