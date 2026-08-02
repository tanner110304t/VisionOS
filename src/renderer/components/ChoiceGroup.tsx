interface Choice<T> {
  value: T;
  label: string;
}

interface ChoiceGroupProps<T> {
  legend: string;
  choices: Choice<T>[];
  /** Null means unanswered, and stays null unless the user picks something. */
  value: T | null;
  onChange: (value: T) => void;
  hint?: string;
  disabled?: boolean;
}

/**
 * A small set of mutually exclusive answers.
 *
 * Buttons with `aria-pressed` rather than radios, because these questions are
 * always optional and a radio group has no way back to "unanswered" once a
 * user has touched it. The selected style is driven off `aria-pressed`, so what
 * is announced and what is drawn cannot disagree.
 *
 * Nothing is preselected. A default here would be the product answering a
 * question about the user's own experience on their behalf, and every later
 * comparison would inherit that answer.
 */
export function ChoiceGroup<T extends string | boolean>({
  legend,
  choices,
  value,
  onChange,
  hint,
  disabled = false,
}: ChoiceGroupProps<T>): React.JSX.Element {
  return (
    <fieldset className="field">
      <legend className="field__label-row">{legend}</legend>
      <div className="button-row">
        {choices.map((choice) => (
          <button
            key={String(choice.value)}
            type="button"
            className="button button--choice"
            aria-pressed={value === choice.value}
            disabled={disabled}
            onClick={() => {
              onChange(choice.value);
            }}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {hint === undefined ? null : <div className="field__hint">{hint}</div>}
    </fieldset>
  );
}
