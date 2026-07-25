import { createContext, useCallback, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import type { AppSnapshot, IpcResult, NavigationTarget } from '@shared/contracts/ipc';
import type {
  InterventionResponseInput,
  SymptomCheckInInput,
  UserSettingsUpdate,
} from '@shared/types/domain';

export type Route = 'onboarding' | 'dashboard' | 'check-in' | 'settings';

interface AppState {
  status: 'loading' | 'ready' | 'unavailable';
  snapshot: AppSnapshot | null;
  route: Route;
  /** The most recent refused action, shown inline and cleared on the next one. */
  actionError: string | null;
}

type AppAction =
  | { type: 'snapshot-received'; snapshot: AppSnapshot }
  | { type: 'core-unavailable'; reason: string }
  | { type: 'navigate'; route: Route }
  | { type: 'action-failed'; error: string }
  | { type: 'clear-error' };

const initialState: AppState = {
  status: 'loading',
  snapshot: null,
  route: 'dashboard',
  actionError: null,
};

function reducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'snapshot-received': {
      // Onboarding is not a route the user can leave until it is completed.
      const mustOnboard = action.snapshot.settings.onboardingCompletedAt === null;
      return {
        ...state,
        status: 'ready',
        snapshot: action.snapshot,
        route: mustOnboard
          ? 'onboarding'
          : state.route === 'onboarding'
            ? 'dashboard'
            : state.route,
      };
    }
    case 'core-unavailable':
      return { ...state, status: 'unavailable', actionError: action.reason };
    case 'navigate':
      return { ...state, route: action.route, actionError: null };
    case 'action-failed':
      return { ...state, actionError: action.error };
    case 'clear-error':
      return { ...state, actionError: null };
  }
}

export interface AppActions {
  completeOnboarding: () => Promise<void>;
  startSession: () => Promise<void>;
  pauseSession: () => Promise<void>;
  resumeSession: () => Promise<void>;
  endSession: () => Promise<void>;
  updateSettings: (update: UserSettingsUpdate) => Promise<void>;
  submitCheckIn: (input: SymptomCheckInInput) => Promise<void>;
  respondToIntervention: (input: InterventionResponseInput) => Promise<void>;
  deleteAllData: () => Promise<void>;
}

export interface AppContextValue extends AppState {
  navigate: (route: Route) => void;
  clearError: () => void;
  actions: AppActions;
}

export const AppContext = createContext<AppContextValue | null>(null);

/**
 * The renderer holds no derived state of its own: the main process owns the
 * truth and pushes a whole snapshot on every change. That is why this needs a
 * reducer and a context rather than a state-management library.
 */
export function AppStateProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [state, dispatch] = useReducer(reducer, initialState);
  const api = window.visionWorkload;

  const applyResult = useCallback((result: IpcResult<AppSnapshot>): void => {
    if (result.ok) {
      dispatch({ type: 'snapshot-received', snapshot: result.value });
    } else {
      dispatch({ type: 'action-failed', error: result.error });
    }
  }, []);

  useEffect(() => {
    if (api === undefined) {
      dispatch({
        type: 'core-unavailable',
        reason:
          'The application core could not be reached. Restart the application; if this keeps ' +
          'happening the installation may be damaged.',
      });
      return;
    }

    void api.getSnapshot().then(applyResult);

    const unsubscribeSnapshot = api.onSnapshotChanged((snapshot) => {
      dispatch({ type: 'snapshot-received', snapshot });
    });
    const unsubscribeNavigation = api.onNavigateRequested((target: NavigationTarget) => {
      dispatch({ type: 'navigate', route: target });
    });

    return () => {
      unsubscribeSnapshot();
      unsubscribeNavigation();
    };
  }, [api, applyResult]);

  const actions = useMemo<AppActions>(() => {
    const unavailable = (): Promise<void> => {
      dispatch({ type: 'action-failed', error: 'The application core is not available.' });
      return Promise.resolve();
    };

    if (api === undefined) {
      return {
        completeOnboarding: unavailable,
        startSession: unavailable,
        pauseSession: unavailable,
        resumeSession: unavailable,
        endSession: unavailable,
        updateSettings: unavailable,
        submitCheckIn: unavailable,
        respondToIntervention: unavailable,
        deleteAllData: unavailable,
      };
    }

    const run = async (call: () => Promise<IpcResult<AppSnapshot>>): Promise<void> => {
      dispatch({ type: 'clear-error' });
      applyResult(await call());
    };

    return {
      completeOnboarding: () => run(() => api.completeOnboarding()),
      startSession: () => run(() => api.startSession()),
      pauseSession: () => run(() => api.pauseSession()),
      resumeSession: () => run(() => api.resumeSession()),
      endSession: () => run(() => api.endSession()),
      updateSettings: (update) => run(() => api.updateSettings(update)),
      submitCheckIn: (input) => run(() => api.submitCheckIn(input)),
      respondToIntervention: (input) => run(() => api.respondToIntervention(input)),
      deleteAllData: () => run(() => api.deleteAllData()),
    };
  }, [api, applyResult]);

  const value = useMemo<AppContextValue>(
    () => ({
      ...state,
      navigate: (route: Route) => {
        dispatch({ type: 'navigate', route });
      },
      clearError: () => {
        dispatch({ type: 'clear-error' });
      },
      actions,
    }),
    [state, actions],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
