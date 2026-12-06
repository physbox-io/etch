/**
 * Puts back a job the last page left unfinished, and brings up Make to offer it.
 *
 * The machine writes every job down as it runs (`attachCheckpoint` in
 * `webSerialManager`). A reload, a sleep or a closed laptop used to lose the
 * program, and with it the Run From that picks a half-cut piece back up. Asked
 * on load and whenever the tab comes back to the front — the laptop on the bench
 * with twenty tabs open is the ordinary way back to a stopped job. Cheap when
 * there is nothing to find, and a no-op once a job is restored.
 */

import type { RemoteJobChipProps } from '@physbox-io/ui';
import { useStore } from '../store/useStore';
import { webSerialManager } from './webSerialManager';

let restoring: Promise<void> | null = null;

export async function restoreInterruptedJob(): Promise<void> {
  if (restoring) return restoring;
  restoring = (async () => {
    try {
      const found = await webSerialManager.restoreInterruptedJob();
      // Make holds the Run From panel that offers it.
      if (found) useStore.setState({ isGCodeModalOpen: true });
    } catch {
      // Non-fatal: cloud checkpoint lookup can fail offline.
    } finally {
      restoring = null;
    }
  })();
  return restoring;
}

/** Looks now, and again each time the tab is brought back. Returns a cleanup function. */
export function watchForInterruptedJob(): () => void {
  void restoreInterruptedJob();
  const onBack = () => {
    if (document.visibilityState === 'visible') void restoreInterruptedJob();
  };
  document.addEventListener('visibilitychange', onBack);
  window.addEventListener('focus', onBack);
  return () => {
    document.removeEventListener('visibilitychange', onBack);
    window.removeEventListener('focus', onBack);
  };
}

/**
 * A job another tab or computer is cutting, for `RemoteJobChip`. Stable
 * functions, so the chip subscribes once.
 */
export const subscribeRemoteJob: RemoteJobChipProps['subscribe'] = (fn) =>
  webSerialManager.getCheckpoint()?.subscribeRemoteJob(fn) ?? (() => {});
export const recheckInterruptedJob = (): void => void restoreInterruptedJob();
