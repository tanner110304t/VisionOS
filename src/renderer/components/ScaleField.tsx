import { useId } from 'react';

interface ScaleFieldProps {
  label: string;
  hint: string;
  value: number;
  onChange: (value: number) => void;
}

/**
 * A 0–10 self-report control. The scale is labelled at both ends so the number
 * has a stated meaning rather than an implied clinical one.
 */
export function ScaleField({ label, hint, value, onChange }: ScaleFieldProps): React.JSX.Element {
  const id = useId();
  return (
    <div className="field">
      <div className="field__label-row">
        <label htmlFor={id}>{label}</label>
        <span className="field__value">{value}</span>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={10}
        step={1}
        value={value}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      />
      <div className="field__hint">{hint}</div>
    </div>
  );
}
