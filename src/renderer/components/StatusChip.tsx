import type { LoadState } from '@shared/types/domain';
import { loadStateLabel } from '@renderer/app/format';

export type ChipTone = LoadState | 'accent' | 'neutral';

interface StatusChipProps {
  tone: ChipTone;
  children: React.ReactNode;
  /** Slowly pulses the marker. Only for state that is changing right now. */
  live?: boolean;
}

/**
 * A short status, carried by a word, a marker shape, and a colour together.
 *
 * The marker differs in form between tones — filled, hollow, dashed — so the
 * states remain distinguishable without colour vision. Colour alone would make
 * "elevated" and "moderate" the same chip for a meaningful share of users.
 */
export function StatusChip({ tone, children, live = false }: StatusChipProps): React.JSX.Element {
  return <span className={`chip chip--${tone}${live ? ' chip--live' : ''}`}>{children}</span>;
}

/** The common case: a load category's state, labelled from the same source. */
export function LoadChip({ state }: { state: LoadState }): React.JSX.Element {
  return <StatusChip tone={state}>{loadStateLabel(state)}</StatusChip>;
}
