import type { ReactNode } from 'react';

interface MetricProps {
  label: string;
  /**
   * The figure, or null when the application does not have one.
   *
   * Null is rendered as the reason rather than as a zero. A blink rate the
   * detector could not establish and a blink rate of zero are different facts,
   * and showing "0" for the first is the single most misleading thing this
   * interface could do.
   */
  value: string | null;
  /** Why there is no value. Required whenever `value` is null. */
  absentReason?: string;
  /** What the figure means, in plain words. */
  context?: ReactNode;
  size?: 'normal' | 'hero';
}

export function Metric({
  label,
  value,
  absentReason,
  context,
  size = 'normal',
}: MetricProps): React.JSX.Element {
  return (
    <div className="metric">
      <span className="metric__label">{label}</span>
      {value === null ? (
        <span className="metric__value metric__value--absent">
          {absentReason ?? 'Not available'}
        </span>
      ) : (
        <span className={`metric__value${size === 'hero' ? ' metric__value--hero' : ''}`}>
          {value}
        </span>
      )}
      {context === undefined ? null : <span className="metric__context">{context}</span>}
    </div>
  );
}
