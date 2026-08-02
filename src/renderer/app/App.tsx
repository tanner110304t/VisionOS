import type { Route } from '@renderer/app/AppStateProvider';
import { StatusChip } from '@renderer/components/StatusChip';
import {
  CheckInIcon,
  InsightsIcon,
  RescueIcon,
  SettingsIcon,
  TodayIcon,
} from '@renderer/components/icons';
import { describeCameraState } from '@renderer/features/camera/CameraStatusPanel';
import { CheckInScreen } from '@renderer/features/check-in/CheckInScreen';
import { InsightsScreen } from '@renderer/features/insights/InsightsScreen';
import { OnboardingScreen } from '@renderer/features/onboarding/OnboardingScreen';
import { StorageRecoveryScreen } from '@renderer/features/recovery/StorageRecoveryScreen';
import { RescueScreen } from '@renderer/features/rescue/RescueScreen';
import { SettingsScreen } from '@renderer/features/settings/SettingsScreen';
import { TodayScreen } from '@renderer/features/today/TodayScreen';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useBlinkPipeline } from '@renderer/hooks/useBlinkPipeline';
import type { AppSnapshot } from '@shared/contracts/ipc';

const NAV_ITEMS: {
  route: Route;
  label: string;
  Icon: (props: { className?: string }) => React.JSX.Element;
}[] = [
  { route: 'today', label: 'Today', Icon: TodayIcon },
  { route: 'rescue', label: 'Rescue', Icon: RescueIcon },
  { route: 'insights', label: 'Insights', Icon: InsightsIcon },
  { route: 'check-in', label: 'Check-in', Icon: CheckInIcon },
  { route: 'settings', label: 'Settings', Icon: SettingsIcon },
];

export function App(): React.JSX.Element {
  const { status, snapshot, route, actionError, navigate, clearError } = useAppContext();

  // Owns the camera for exactly as long as a session is active and the user has
  // opted in. Declared before any early return so the hook order is stable.
  const diagnostics = useBlinkPipeline(snapshot);

  if (status === 'unavailable') {
    return (
      <div className="centered-screen">
        <div className="stack">
          <h1>The application core is not available</h1>
          <p>{actionError ?? 'The window could not reach the main process.'}</p>
        </div>
      </div>
    );
  }

  if (status === 'loading' || snapshot === null) {
    return (
      <div className="centered-screen">
        <p>Starting…</p>
      </div>
    );
  }

  // Checked before onboarding: while writes are blocked, completing onboarding
  // would fail too, so recovery has to come first.
  if (snapshot.storageError !== null) {
    return <StorageRecoveryScreen detail={snapshot.storageError} />;
  }

  if (route === 'onboarding') {
    return (
      <div className="app-shell app-shell--bare">
        <DevelopmentBanner snapshot={snapshot} />
        <div className="takeover">
          <div className="takeover__column">
            <OnboardingScreen />
          </div>
        </div>
      </div>
    );
  }

  // A suggestion the user has not answered yet. The Rescue destination is where
  // it is acted on, so the count is carried on that item rather than announced
  // separately — an unanswered suggestion has a place to go, not just a badge.
  const pendingCount = snapshot.pendingIntervention === null ? 0 : 1;

  return (
    <div className="app-shell">
      <DevelopmentBanner snapshot={snapshot} />

      <nav className="sidebar" aria-label="Sections">
        <div className="sidebar__brand">
          <span className="sidebar__mark">Visual Recovery</span>
          <span className="sidebar__disclaimer">wellness tool · not a medical device</span>
        </div>

        <div className="sidebar__nav">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.route}
              type="button"
              className="nav-item"
              aria-current={route === item.route ? 'page' : undefined}
              onClick={() => {
                navigate(item.route);
              }}
            >
              <item.Icon className="nav-item__icon" />
              {item.label}
              {item.route === 'rescue' && pendingCount > 0 ? (
                <span className="nav-item__badge">{pendingCount}</span>
              ) : null}
            </button>
          ))}
        </div>

        <SidebarStatus snapshot={snapshot} />
      </nav>

      <main className="app-content">
        {snapshot.storageWarning === null ? null : (
          <div className="content-column">
            <div className="notice notice--error" role="alert">
              {snapshot.storageWarning}
            </div>
          </div>
        )}

        {actionError === null ? null : (
          <div className="content-column">
            <div className="notice notice--error" role="alert">
              <div className="row-between">
                <span>{actionError}</span>
                <button type="button" className="button--link" onClick={clearError}>
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}

        {route === 'today' ? <TodayScreen diagnostics={diagnostics} /> : null}
        {route === 'rescue' ? <RescueScreen /> : null}
        {route === 'insights' ? <InsightsScreen /> : null}
        {route === 'check-in' ? <CheckInScreen /> : null}
        {route === 'settings' ? <SettingsScreen /> : null}
      </main>
    </div>
  );
}

function DevelopmentBanner({ snapshot }: { snapshot: AppSnapshot }): React.JSX.Element | null {
  if (!snapshot.isDevelopment) {
    return null;
  }
  return (
    <div className="dev-banner">
      Development build — shortened thresholds
      {snapshot.mockSensorsEnabled ? ' · mock sensors enabled (simulated values shown)' : ''}
    </div>
  );
}

/**
 * The state that must be reachable from every screen without scrolling: is
 * anything being observed, and is the camera open.
 *
 * It is a summary, not a control. Everything here is also stated in full on
 * Today, with the reason and the way to change it — this exists so that a user
 * three screens deep never has to wonder whether the camera is on.
 */
function SidebarStatus({ snapshot }: { snapshot: AppSnapshot }): React.JSX.Element {
  const active = snapshot.session?.status === 'active';
  const paused = snapshot.session?.status === 'paused';
  const camera = describeCameraState(snapshot.cameraState);

  return (
    <div className="sidebar__status">
      {active ? (
        <StatusChip tone="low" live>
          Monitoring
        </StatusChip>
      ) : paused ? (
        <StatusChip tone="moderate">Paused</StatusChip>
      ) : (
        <StatusChip tone="unavailable">Not monitoring</StatusChip>
      )}
      <span className="sidebar__status-line">
        {active
          ? 'A session is running.'
          : paused
            ? 'Nothing is being observed.'
            : 'Nothing is being observed.'}
      </span>
      <span className="sidebar__status-line">
        {snapshot.settings.cameraFeaturesEnabled ? camera.label : 'Camera off'}
      </span>
    </div>
  );
}
