import type { ReactNode } from 'react';

interface CardProps {
  title?: string;
  /** A short line under the title. Context, not a second heading. */
  subtitle?: string;
  /** A control belonging to this card, placed opposite the title. */
  action?: ReactNode;
  /** Raises the card and tints it. For the one card a screen is currently about. */
  emphasis?: 'normal' | 'focus';
  children: ReactNode;
}

/**
 * The standard content container.
 *
 * Titles render as `h2` because every screen has exactly one `h1` in its
 * header, so cards are the second level throughout and the heading order stays
 * walkable by a screen reader without visual inspection.
 */
export function Card({
  title,
  subtitle,
  action,
  emphasis = 'normal',
  children,
}: CardProps): React.JSX.Element {
  const hasHead = title !== undefined || action !== undefined;
  return (
    <section className={`card${emphasis === 'focus' ? ' card--focus' : ''}`}>
      {hasHead ? (
        <div className="card__head">
          <div className="card__title-group">
            {title === undefined ? null : <h2>{title}</h2>}
            {subtitle === undefined ? null : <p className="card__note">{subtitle}</p>}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}
