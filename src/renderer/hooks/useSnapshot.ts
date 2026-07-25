import type { AppSnapshot } from '@shared/contracts/ipc';
import { useAppContext } from '@renderer/hooks/useAppContext';

/**
 * Returns the current snapshot for screens that only render once state exists.
 * Screens are mounted by the router after `status === 'ready'`, so a missing
 * snapshot here is a programming error rather than a state to render around.
 */
export function useSnapshot(): AppSnapshot {
  const { snapshot } = useAppContext();
  if (snapshot === null) {
    throw new Error('A screen rendered before the first snapshot arrived.');
  }
  return snapshot;
}
