import type { Route } from '@renderer/app/AppStateProvider';
import { CheckInScreen } from '@renderer/features/check-in/CheckInScreen';
import { DashboardScreen } from '@renderer/features/dashboard/DashboardScreen';
import { OnboardingScreen } from '@renderer/features/onboarding/OnboardingScreen';
import { StorageRecoveryScreen } from '@renderer/features/recovery/StorageRecoveryScreen';
import { SettingsScreen } from '@renderer/features/settings/SettingsScreen';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useBlinkPipeline } from '@renderer/hooks/useBlinkPipeline';

const NAV_ITEMS: { route: Route; label: string }[] = [
  { route: 'dashboard', label: 'Dashboard' },
  { route: 'check-in', label: 'Check-in' },
  { route: 'settings', label: 'Settings' },
];

export function App(): React.JSX.Element {
  const { status, snapshot, route, actionError, navigate, clearError } = useAppContext();

  // Owns the camera for exactly as long as a session is active and the user has
  // opted in. Declared before any early return so the hook order is stable.
  const diagnostics = useBlinkPipeline(snapshot);

  if (status === 'unavailable') {
    return (
      <div className="centered-screen">
        <div>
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
      <div className="app-shell">
        <main className="app-main">
          <OnboardingScreen />
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      {snapshot.isDevelopment ? (
        <div className="dev-banner">
          Development build — shortened thresholds
          {snapshot.mockSensorsEnabled ? ' · mock sensors enabled (simulated values shown)' : ''}
        </div>
      ) : null}

      <header className="app-header">
        <div className="app-brand">
          <strong>Vision Workload</strong>
          <span className="panel-note">wellness tool · not a medical device</span>
        </div>
        <nav className="app-nav">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.route}
              type="button"
              className="button button--nav"
              aria-current={route === item.route ? 'page' : undefined}
              onClick={() => {
                navigate(item.route);
              }}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="app-main">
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

        {route === 'dashboard' ? <DashboardScreen diagnostics={diagnostics} /> : null}
        {route === 'check-in' ? <CheckInScreen /> : null}
        {route === 'settings' ? <SettingsScreen /> : null}
      </main>
    </div>
  );
}
