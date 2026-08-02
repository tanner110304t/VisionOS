import type { ReactNode } from 'react';

interface EmptyStateProps {
  /**
   * Which kind of nothing this is. The three are genuinely different and are
   * never collapsed:
   *
   * `nothing-yet`   — no records exist; using the product will produce some.
   * `not-enough`    — records exist but too few to say anything honestly.
   * `unavailable`   — the input does not exist on this machine or in this
   *                   version, and no amount of use will change that.
   */
  kind: 'nothing-yet' | 'not-enough' | 'unavailable';
  title: string;
  children?: ReactNode;
}

export function EmptyState({ kind, title, children }: EmptyStateProps): React.JSX.Element {
  return (
    <div className="empty-state" data-kind={kind}>
      <span className="empty-state__title">{title}</span>
      {children === undefined ? null : <span>{children}</span>}
    </div>
  );
}
