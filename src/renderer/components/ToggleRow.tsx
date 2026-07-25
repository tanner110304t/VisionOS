import { useId } from 'react';

interface ToggleRowProps {
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

export function ToggleRow({
  title,
  description,
  checked,
  disabled = false,
  onChange,
}: ToggleRowProps): React.JSX.Element {
  const id = useId();
  return (
    <div className="toggle-row">
      <div className="toggle-row__text">
        <label className="toggle-row__title" htmlFor={id}>
          {title}
        </label>
        <div className="toggle-row__description">{description}</div>
      </div>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
    </div>
  );
}
