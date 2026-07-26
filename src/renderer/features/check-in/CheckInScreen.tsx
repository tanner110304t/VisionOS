import { useState } from 'react';
import type { SymptomCheckInInput } from '@shared/types/domain';
import { formatDateTime } from '@renderer/app/format';
import { Panel } from '@renderer/components/Panel';
import { ScaleField } from '@renderer/components/ScaleField';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

const EMPTY_CHECK_IN: SymptomCheckInInput = {
  overallDiscomfort: 0,
  dryness: 0,
  temporaryBlur: 0,
  focusingDifficulty: 0,
  headache: 0,
  optionalNotes: null,
};

const SCALES: {
  field: keyof Omit<SymptomCheckInInput, 'optionalNotes'>;
  label: string;
  hint: string;
}[] = [
  {
    field: 'overallDiscomfort',
    label: 'Overall eye discomfort',
    hint: '0 = completely comfortable, 10 = very uncomfortable',
  },
  { field: 'dryness', label: 'Dryness or grittiness', hint: '0 = none, 10 = a great deal' },
  {
    field: 'temporaryBlur',
    label: 'Temporary blur',
    hint: 'Blur that clears when you look away. 0 = none, 10 = a great deal',
  },
  {
    field: 'focusingDifficulty',
    label: 'Difficulty changing focus',
    hint: 'Switching between near and far. 0 = none, 10 = a great deal',
  },
  { field: 'headache', label: 'Headache', hint: '0 = none, 10 = severe' },
];

/**
 * Self-reported only. Nothing here is measured, and the values are never
 * combined into a score or compared against any clinical reference.
 */
export function CheckInScreen(): React.JSX.Element {
  const snapshot = useSnapshot();
  const { actions, navigate } = useAppContext();
  const [values, setValues] = useState<SymptomCheckInInput>(EMPTY_CHECK_IN);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async (): Promise<void> => {
    setSubmitting(true);
    try {
      const trimmed = notes.trim();
      const outcome = await actions.submitCheckIn({
        ...values,
        optionalNotes: trimmed === '' ? null : trimmed,
      });
      // Only clear the form and leave the screen once the write is confirmed.
      // Resetting on failure would silently discard what the user just entered.
      if (outcome.ok) {
        setValues(EMPTY_CHECK_IN);
        setNotes('');
        navigate('dashboard');
      }
    } finally {
      // Re-enable the button whether the write succeeded or was refused, so a
      // rejected submission never leaves the form permanently stuck.
      setSubmitting(false);
    }
  };

  return (
    <div className="content-column">
      <Panel title="How are your eyes right now?">
        <p>
          These answers are yours alone. They are stored on this computer, are never sent anywhere,
          and are not used to assess your eye health. If something feels wrong, please talk to an
          eye care professional.
        </p>

        {SCALES.map((scale) => (
          <ScaleField
            key={scale.field}
            label={scale.label}
            hint={scale.hint}
            value={values[scale.field]}
            onChange={(next) => {
              setValues((current) => ({ ...current, [scale.field]: next }));
            }}
          />
        ))}

        <div className="field">
          <label htmlFor="check-in-notes">Anything you want to note (optional)</label>
          <textarea
            id="check-in-notes"
            maxLength={500}
            value={notes}
            onChange={(event) => {
              setNotes(event.target.value);
            }}
          />
          <div className="field__hint">{notes.length}/500 characters</div>
        </div>

        <div className="button-row">
          <button
            type="button"
            className="button button--primary"
            disabled={submitting}
            onClick={() => {
              void submit();
            }}
          >
            Save check-in
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              navigate('dashboard');
            }}
          >
            Cancel
          </button>
        </div>
      </Panel>

      <Panel title="Previous check-ins">
        {snapshot.recentCheckIns.length === 0 ? (
          <p className="panel-note">Nothing recorded yet.</p>
        ) : (
          <ul className="record-list">
            {snapshot.recentCheckIns.slice(0, 8).map((checkIn) => (
              <li key={checkIn.id}>
                <span>
                  Overall {checkIn.overallDiscomfort}/10 · dryness {checkIn.dryness}/10 · blur{' '}
                  {checkIn.temporaryBlur}/10
                </span>
                <span className="record-list__meta">{formatDateTime(checkIn.recordedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
