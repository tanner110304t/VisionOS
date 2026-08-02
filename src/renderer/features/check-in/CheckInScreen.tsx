import { useState } from 'react';
import type { CheckInKind, SymptomCheckInInput } from '@shared/types/domain';
import { formatDateTime } from '@renderer/app/format';
import { Card } from '@renderer/components/Card';
import { ChoiceGroup } from '@renderer/components/ChoiceGroup';
import { EmptyState } from '@renderer/components/EmptyState';
import { ScaleField } from '@renderer/components/ScaleField';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

const EMPTY_CHECK_IN: Omit<SymptomCheckInInput, 'kind'> = {
  overallDiscomfort: 0,
  dryness: 0,
  temporaryBlur: 0,
  focusingDifficulty: 0,
  headache: 0,
  optionalNotes: null,
};

const SCALES: {
  field: keyof Omit<SymptomCheckInInput, 'optionalNotes' | 'kind'>;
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

function describeKind(kind: CheckInKind): string {
  switch (kind) {
    case 'baseline':
      return 'starting point';
    case 'end-of-day':
      return 'end of day';
    case 'ad-hoc':
      return 'right now';
  }
}

/**
 * Self-reported only. Nothing here is measured, and the values are never
 * combined into a score or compared against any clinical reference.
 *
 * ## Why all five questions, for every kind
 *
 * A shorter end-of-day form was considered and rejected. The only two ways to
 * ask fewer questions are to store values the user did not give — which would
 * make every later comparison quietly wrong — or to make those fields nullable,
 * which spreads "this might be missing" through every consumer for the sake of
 * two slider drags. Five sliders that all start at zero is a smaller cost than
 * either. What the kinds change is what a record *means*, which is the part an
 * analysis actually needs to be able to tell apart.
 */
export function CheckInScreen(): React.JSX.Element {
  const snapshot = useSnapshot();
  const { actions, navigate } = useAppContext();
  const [values, setValues] = useState(EMPTY_CHECK_IN);
  const [notes, setNotes] = useState('');
  const [kind, setKind] = useState<CheckInKind>('ad-hoc');
  const [submitting, setSubmitting] = useState(false);

  const hasBaseline = snapshot.recentCheckIns.some((item) => item.kind === 'baseline');

  const submit = async (): Promise<void> => {
    setSubmitting(true);
    try {
      const trimmed = notes.trim();
      const outcome = await actions.submitCheckIn({
        ...values,
        optionalNotes: trimmed === '' ? null : trimmed,
        kind,
      });
      // Only clear the form and leave the screen once the write is confirmed.
      // Resetting on failure would silently discard what the user just entered.
      if (outcome.ok) {
        setValues(EMPTY_CHECK_IN);
        setNotes('');
        setKind('ad-hoc');
        navigate('today');
      }
    } finally {
      // Re-enable the button whether the write succeeded or was refused, so a
      // rejected submission never leaves the form permanently stuck.
      setSubmitting(false);
    }
  };

  return (
    <div className="content-column">
      <header className="screen-head">
        <div className="screen-head__text">
          <h1>Check-in</h1>
          <p>Your own account of how your eyes feel. Nothing here is measured.</p>
        </div>
      </header>

      <Card title="How are your eyes right now?">
        <p>
          These answers are yours alone. They are stored on this computer, are never sent anywhere,
          and are not used to assess your eye health. If something feels wrong, please talk to an
          eye care professional.
        </p>

        <ChoiceGroup<CheckInKind>
          legend="What is this check-in?"
          choices={[
            { value: 'ad-hoc', label: 'Right now' },
            { value: 'end-of-day', label: 'End of day' },
            { value: 'baseline', label: 'A starting point' },
          ]}
          value={kind}
          onChange={setKind}
          hint={
            hasBaseline
              ? 'Only changes how this record is labelled. The questions are the same.'
              : 'Recording a starting point once makes later check-ins easier to compare against.'
          }
        />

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
          <div className="field__hint">
            {notes.length}/500 characters. Stays on this computer, and is never included in an
            export — only the fact that a note exists is.
          </div>
        </div>

        <div className="button-row">
          <button
            type="button"
            className="button button--primary"
            disabled={submitting}
            aria-busy={submitting}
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
              navigate('today');
            }}
          >
            Cancel
          </button>
        </div>
      </Card>

      <Card title="Previous check-ins">
        {snapshot.recentCheckIns.length === 0 ? (
          <EmptyState kind="nothing-yet" title="Nothing recorded yet" />
        ) : (
          <ul className="record-list">
            {snapshot.recentCheckIns.slice(0, 8).map((checkIn) => (
              <li key={checkIn.id}>
                <span>
                  Overall {checkIn.overallDiscomfort}/10 · dryness {checkIn.dryness}/10 · blur{' '}
                  {checkIn.temporaryBlur}/10
                </span>
                <span className="record-list__meta">
                  {describeKind(checkIn.kind)} · {formatDateTime(checkIn.recordedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
