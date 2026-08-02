/**
 * The two chart shapes this product needs, and no more.
 *
 * Both are plain elements sized with inline percentages. There is no charting
 * dependency and no canvas: a bar series and a single proportion are two
 * shapes, and shipping a library to a user's machine to draw them would cost
 * far more than it saves.
 *
 * Both are labelled for assistive technology, because a chart that only exists
 * visually is a chart half the point of which is missing. The underlying
 * figures are always also stated in text nearby — the chart shows the shape,
 * the text carries the fact.
 */

export interface BarDatum {
  /** The axis label, e.g. a weekday or a date. */
  label: string;
  /** Null where nothing was recorded for this slot — drawn as an empty track. */
  value: number | null;
  /** What this bar means, read out on focus and shown as a tooltip. */
  description: string;
}

interface BarSeriesProps {
  data: BarDatum[];
  /** Accessible name for the series as a whole. */
  caption: string;
  /** Units for the axis labels, e.g. "minutes". */
  unit: string;
}

export function BarSeries({ data, caption, unit }: BarSeriesProps): React.JSX.Element {
  const values = data.map((item) => item.value ?? 0);
  // A flat series against its own maximum would draw every bar full height and
  // imply variation that is not there, so the floor is 1.
  const peak = Math.max(1, ...values);

  return (
    <figure className="chart" style={{ margin: 0 }}>
      <div className="chart__bars" role="img" aria-label={caption}>
        {data.map((item) => (
          <div
            key={item.label}
            className={`chart__bar${item.value === null ? ' chart__bar--empty' : ''}`}
            style={{ height: `${String(Math.max(2, ((item.value ?? 0) / peak) * 100))}%` }}
            title={item.description}
          />
        ))}
      </div>
      <div className="chart__axis">
        <span>{data[0]?.label ?? ''}</span>
        <span>
          peak {peak} {unit}
        </span>
        <span>{data.at(-1)?.label ?? ''}</span>
      </div>
      <figcaption className="visually-hidden">
        <ul>
          {data.map((item) => (
            <li key={item.label}>{item.description}</li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}

interface ProportionProps {
  /** 0 to 1. */
  fraction: number;
  label: string;
  /** The same fact in words, e.g. "7 of 11". Always shown. */
  detail: string;
}

export function Proportion({ fraction, label, detail }: ProportionProps): React.JSX.Element {
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div className="proportion">
      <div className="row-between">
        <span className="metric__label">{label}</span>
        <span className="field__value">{percent}%</span>
      </div>
      <div
        className="proportion__track"
        role="img"
        aria-label={`${label}: ${String(percent)} percent — ${detail}`}
      >
        <div className="proportion__fill" style={{ width: `${String(percent)}%` }} />
      </div>
      <span className="metric__context">{detail}</span>
    </div>
  );
}
