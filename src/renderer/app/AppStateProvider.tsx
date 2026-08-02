import { createContext, useCallback, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import type {
  AppSnapshot,
  IpcResult,
  NavigationTarget,
  PilotExportOutcome,
} from '@shared/contracts/ipc';
import type {
  InterventionResponseInput,
  SymptomCheckInInput,
  UserSettingsUpdate,
} from '@shared/types/domain';

/**
 * The destinations.
 *
 * `today` was called `dashboard`. The word described the layout rather than the
 * question the screen answers, and a screen named after its own widgets tends
 * to accumulate more of them.
 */
export type Route = 'onboarding' | 'today' | 'rescue' | 'insights' | 'check-in' | 'settings';

/**
 * What every action reports back. Screens must branch on this before resetting
 * a form or navigating: a refused write that looked successful is worse than
 * one that visibly failed.
 */
export type ActionOutcome = { ok: true } | { ok: false; error: string };

interface AppState {
  status: 'loading' | 'ready' | 'unavailable';
  snapshot: AppSnapshot | null;
  route: Route;
  /** The most recent refused action, shown inline and cleared on the next one. */
  actionError: string | null;
  /** True while an action is in flight, so a control cannot be double-fired. */
  pending: boolean;
}

type AppAction =
  | { type: 'snapshot-received'; snapshot: AppSnapshot }
  | { type: 'core-unavailable'; reason: string }
  | { type: 'navigate'; route: Route }
  | { type: 'action-started' }
  | { type: 'action-failed'; error: string }
  | { type: 'action-succeeded' }
  | { type: 'clear-error' };

const initialState: AppState = {
  status: 'loading',
  snapshot: null,
  route: 'today',
  actionError: null,
  pending: false,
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
        route: mustOnboard ? 'onboarding' : state.route === 'onboarding' ? 'today' : state.route,
      };
    }
    case 'core-unavailable':
      return { ...state, status: 'unavailable', actionError: action.reason, pending: false };
    case 'navigate':
      return { ...state, route: action.route, actionError: null };
    case 'action-started':
      return { ...state, pending: true, actionError: null };
    case 'action-failed':
      return { ...state, pending: false, actionError: action.error };
    case 'action-succeeded':
      return { ...state, pending: false };
    case 'clear-error':
      return { ...state, actionError: null };
  }
}

export interface AppActions {
  completeOnboarding: () => Promise<ActionOutcome>;
  startSession: () => Promise<ActionOutcome>;
  pauseSession: () => Promise<ActionOutcome>;
  resumeSession: () => Promise<ActionOutcome>;
  endSession: () => Promise<ActionOutcome>;
  updateSettings: (update: UserSettingsUpdate) => Promise<ActionOutcome>;
  submitCheckIn: (input: SymptomCheckInInput) => Promise<ActionOutcome>;
  respondToIntervention: (input: InterventionResponseInput) => Promise<ActionOutcome>;
  deleteAllData: () => Promise<ActionOutcome>;
  sendTestNotification: () => Promise<ActionOutcome>;
  /** The user asked for a recovery break themselves. */
  requestRescue: () => Promise<ActionOutcome>;
  /**
   * Writes the pilot export to a folder the user picks.
   *
   * The only action that does not resolve to a snapshot, so it does not use
   * `run`: the caller needs to know where the files went, or that the user
   * cancelled, and neither of those is application state.
   */
  exportPilotData: () => Promise<
    { ok: true; outcome: PilotExportOutcome } | { ok: false; error: string }
  >;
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

  const applyResult = useCallback((result: IpcResult<AppSnapshot>): ActionOutcome => {
    if (result.ok) {
      dispatch({ type: 'snapshot-received', snapshot: result.value });
      dispatch({ type: 'action-succeeded' });
      return { ok: true };
    }
    dispatch({ type: 'action-failed', error: result.error });
    return { ok: false, error: result.error };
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

    void api.getSnapshot().then((result) => applyResult(result));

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
    const unavailable = (): Promise<ActionOutcome> => {
      const error = 'The application core is not available.';
      dispatch({ type: 'action-failed', error });
      return Promise.resolve({ ok: false, error });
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
        sendTestNotification: unavailable,
        requestRescue: unavailable,
        exportPilotData: () => {
          const error = 'The application core is not available.';
          dispatch({ type: 'action-failed', error });
          return Promise.resolve({ ok: false, error });
        },
      };
    }

    const run = async (call: () => Promise<IpcResult<AppSnapshot>>): Promise<ActionOutcome> => {
      dispatch({ type: 'action-started' });
      try {
        return applyResult(await call());
      } catch (error) {
        // The preload already converts channel failures into results, so this
        // is a defect rather than an expected refusal. It must still reach the
        // user instead of leaving a control stuck in its pending state.
        const message = error instanceof Error ? error.message : String(error);
        dispatch({ type: 'action-failed', error: `Something went wrong: ${message}` });
        return { ok: false, error: message };
      }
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
      sendTestNotification: () => run(() => api.sendTestNotification()),
      requestRescue: () => run(() => api.requestRescue()),
      exportPilotData: async () => {
        dispatch({ type: 'action-started' });
        try {
          const result = await api.exportPilotData();
          if (!result.ok) {
            dispatch({ type: 'action-failed', error: result.error });
            return { ok: false, error: result.error };
          }
          dispatch({ type: 'action-succeeded' });
          return { ok: true, outcome: result.value };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          dispatch({ type: 'action-failed', error: `Something went wrong: ${message}` });
          return { ok: false, error: message };
        }
      },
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
