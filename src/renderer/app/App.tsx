import type { Route } from '@renderer/app/AppStateProvider';
import { CheckInScreen } from '@renderer/features/check-in/CheckInScreen';
import { DashboardScreen } from '@renderer/features/dashboard/DashboardScreen';
import { OnboardingScreen } from '@renderer/features/onboarding/OnboardingScreen';
import { SettingsScreen } from '@renderer/features/settings/SettingsScreen';
import { useAppContext } from '@renderer/hooks/useAppContext';

const NAV_ITEMS: { route: Route; label: string }[] = [
  { route: 'dashboard', label: 'Dashboard' },
  { route: 'check-in', label: 'Check-in' },
  { route: 'settings', label: 'Settings' },
];

export function App(): React.JSX.Element {
  const { status, snapshot, route, actionError, navigate, clearError } = useAppContext();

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
        {snapshot.storageError === null ? null : (
          <div className="content-column">
            <div className="notice notice--error" role="alert">
              <strong>Your saved data could not be read, so nothing new is being saved.</strong>
              <p>
                The file has been left exactly as it is rather than overwritten. You can open
                Settings and use Delete all local data to start fresh — that is the only action
                available until this is resolved.
              </p>
              <p className="panel-note">Details: {snapshot.storageError}</p>
            </div>
          </div>
        )}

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

        {route === 'dashboard' ? <DashboardScreen /> : null}
        {route === 'check-in' ? <CheckInScreen /> : null}
        {route === 'settings' ? <SettingsScreen /> : null}
      </main>
    </div>
  );
}
