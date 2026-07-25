import type { LoadState } from '@shared/types/domain';
import { loadStateLabel } from '@renderer/app/format';

export function StatePill({ state }: { state: LoadState }): React.JSX.Element {
  return <span className={`pill pill--${state}`}>{loadStateLabel(state)}</span>;
}
