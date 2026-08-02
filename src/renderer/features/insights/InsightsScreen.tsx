import type { InsightsSummary, OutcomeTally } from '@shared/contracts/ipc';
import { interventionCatalog } from '@core/interventions/catalog';
import { formatDateTime } from '@renderer/app/format';
import { BarSeries, Proportion, type BarDatum } from '@renderer/components/Chart';
import { Card } from '@renderer/components/Card';
import { EmptyState } from '@renderer/components/EmptyState';
import { Metric } from '@renderer/components/Metric';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

/**
 * What has actually happened, over the last two weeks.
 *
 * Every number here is counted from records the application wrote. Nothing is
 * modelled, projected, or smoothed, and where there is not enough to say
 * anything the screen says that instead of drawing a chart of noise.
 *
 * The two origins are never pooled. A recovery the user asked for says nothing
 * about whether the timing rules work, and averaging it in would let a product
 * that interrupts badly look well-timed because people keep asking for help.
 */
export function InsightsScreen(): React.JSX.Element {
  const snapshot = useSnapshot();
  const insights = snapshot.insights;

  return (
    <div className="content-column">
      <header className="screen-head">
        <div className="screen-head__text">
          <h1>Insights</h1>
          <p>The last {insights.windowDays} days, from records kept on this computer.</p>
        </div>
      </header>

      {insights.hasAnyRecords ? null : (
        <Card>
          <EmptyState kind="nothing-yet" title="Nothing recorded yet">
            Start a session on Today. Sessions, suggestions and check-ins from the last{' '}
            {insights.windowDays} days appear here.
          </EmptyState>
        </Card>
      )}

      <YieldCard insights={insights} />

      <Card
        title="Working time"
        subtitle="From keyboard and mouse idle time. A coarse proxy — it cannot tell reading from being away."
      >
        {insights.totalWorkingMinutes === 0 ? (
          <EmptyState kind="nothing-yet" title="No sessions recorded in this window" />
        ) : (
          <div className="stack">
            <BarSeries
              caption={`Working minutes per day over the last ${String(insights.windowDays)} days`}
              unit="min"
              data={insights.days.map((day): BarDatum => {
                const label = formatDayLabel(day.date);
                return {
                  label,
                  value: day.workingMinutes === 0 ? null : day.workingMinutes,
                  description:
                    day.workingMinutes === 0
                      ? `${label}: nothing recorded`
                      : `${label}: ${String(day.workingMinutes)} minutes working, ` +
                        `longest stretch ${String(day.longestStretchMinutes)} minutes`,
                };
              })}
            />
            <div className="metric-grid">
              <Metric
                label="Total"
                value={formatMinutes(insights.totalWorkingMinutes)}
                context="Active time across every session in the window."
              />
              <Metric
                label="Longest unbroken stretch"
                value={formatMinutes(insights.longestStretchMinutes)}
                context="The longest run without a gap long enough to count as a break."
              />
            </div>
          </div>
        )}
      </Card>

      <Card
        title="Suggestions the product made"
        subtitle="Automatic only. Breaks you asked for are counted separately below."
      >
        <TallyView
          tally={insights.automatic}
          emptyLabel="No automatic suggestions in this window"
        />
      </Card>

      <Card
        title="Breaks you asked for"
        subtitle="Kept apart on purpose: a rescue says nothing about whether the timing rules work."
      >
        <TallyView tally={insights.rescue} emptyLabel="You have not asked for a break yet" />
      </Card>

      <Card title="How you have been feeling" subtitle="Self-reported. Never a measurement.">
        {insights.checkInCount === 0 ? (
          <EmptyState kind="nothing-yet" title="No check-ins recorded">
            A check-in is entirely your own account of your own experience.
          </EmptyState>
        ) : (
          <div className="metric-grid">
            <Metric
              label="Check-ins"
              value={String(insights.checkInCount)}
              context={`Over ${String(insights.windowDays)} days.`}
            />
            <Metric
              label="Average overall discomfort"
              value={
                insights.averageOverallDiscomfort === null
                  ? null
                  : `${String(insights.averageOverallDiscomfort)} / 10`
              }
              absentReason="Not recorded"
              context="Your own 0–10 answers, averaged. Not comparable to anyone else's."
            />
          </div>
        )}
      </Card>

      <Card title="Recent suggestions">
        {snapshot.recentInterventions.length === 0 ? (
          <EmptyState kind="nothing-yet" title="Nothing yet" />
        ) : (
          <ul className="record-list">
            {snapshot.recentInterventions.slice(0, 10).map((item) => (
              <li key={item.id}>
                <span>
                  {interventionCatalog[item.type].title}
                  {item.origin === 'user-requested' ? ' · you asked' : ''}
                </span>
                <span className="record-list__meta">
                  {formatDateTime(item.deliveredAt)} · {describeResponse(item.response)}
                  {item.perceivedRelief === null ? '' : ` · felt ${item.perceivedRelief}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/**
 * The headline validation measure, or an honest account of why it is missing.
 *
 * Two different absences are distinguished, because they call for different
 * things: too few suggestions means keep using it, while none rated means the
 * answers are what is missing. Collapsing them into "not enough data" would
 * leave a user with no idea which.
 */
function YieldCard({ insights }: { insights: InsightsSummary }): React.JSX.Element {
  const { automatic } = insights;

  return (
    <Card
      title="Helpful recovery yield"
      subtitle="Automatic suggestions you completed and said felt better, out of all that were offered."
      emphasis="focus"
    >
      {insights.helpfulRecoveryYield === null ? (
        <EmptyState
          kind={insights.yieldUnavailableReason === 'no-answers' ? 'not-enough' : 'not-enough'}
          title={
            insights.yieldUnavailableReason === 'no-answers'
              ? 'Not enough answers to say'
              : 'Not enough suggestions yet to say'
          }
        >
          {insights.yieldUnavailableReason === 'no-answers'
            ? `${String(automatic.delivered)} suggestions were offered, but none of the completed ` +
              'ones was rated. A figure computed from that would say "nothing helped" when what ' +
              'it actually means is that nobody answered.'
            : `${String(automatic.delivered)} of the 10 needed. Below ten, one answer moves the ` +
              'figure by ten points or more, which would be noise presented as a finding.'}
        </EmptyState>
      ) : (
        <div className="stack">
          <Proportion
            fraction={insights.helpfulRecoveryYield}
            label="Helpful recovery yield"
            detail={`${String(automatic.helpful)} felt better out of ${String(
              automatic.delivered,
            )} offered · ${String(automatic.rated)} of ${String(automatic.completed)} completed were rated`}
          />
          <p className="card__note">
            Read it alongside the number rated. A yield computed over suggestions that were mostly
            never rated is a statement about how often people answer, not about relief.
          </p>
        </div>
      )}
    </Card>
  );
}

function TallyView({
  tally,
  emptyLabel,
}: {
  tally: OutcomeTally;
  emptyLabel: string;
}): React.JSX.Element {
  if (tally.delivered === 0) {
    return <EmptyState kind="nothing-yet" title={emptyLabel} />;
  }

  return (
    <div className="metric-grid">
      <Metric label="Offered" value={String(tally.delivered)} />
      <Metric
        label="Completed"
        value={String(tally.completed)}
        context={`${String(tally.dismissed)} dismissed`}
      />
      <Metric
        label="Felt better"
        value={tally.rated === 0 ? null : String(tally.helpful)}
        absentReason="None rated"
        context={
          tally.rated === 0
            ? 'Nobody was asked, or nobody answered.'
            : `Out of ${String(tally.rated)} that were rated.`
        }
      />
      <Metric
        label="Arrived at a bad moment"
        value={tally.timingRated === 0 ? null : String(tally.badlyTimed)}
        absentReason="Not answered"
        context={
          tally.timingRated === 0
            ? 'A separate question from whether it helped.'
            : `Out of ${String(tally.timingRated)} that were asked.`
        }
      />
    </div>
  );
}

function describeResponse(response: string): string {
  switch (response) {
    case 'completed':
      return 'done';
    case 'dismissed':
      return 'dismissed';
    case 'snoozed':
      return 'snoozed';
    case 'expired':
      return 'no answer';
    default:
      return 'waiting';
  }
}

/**
 * A short axis label for a `YYYY-MM-DD` day.
 *
 * Formatted here rather than in the main process so it follows the window's
 * locale, and so no `Intl` call sits on the snapshot path.
 */
function formatDayLabel(date: string): string {
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
}

function formatMinutes(minutes: number): string {
  if (minutes < 60) {
    return `${String(minutes)} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}
