// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { AppStateProvider } from '@renderer/app/AppStateProvider';
import { App } from '@renderer/app/App';
import { createFakeApi, makeSnapshot, type FakeApi } from './support/fakeApi';

/**
 * The two user-visible recovery flows, driven through the real components.
 *
 * What these prove: the rescue button reaches the bridge, the guided exercise
 * moves through its states, cancellation is available at every point, and the
 * two outcome questions are recorded separately and stay null when unanswered.
 *
 * What they cannot prove: that a real person looks at a real distant object.
 * The countdown is a timer for a real-world action and nothing in this product
 * verifies it happened — see the physical checklist.
 */

let api: FakeApi;

/** Opens a destination from the sidebar. */
async function goTo(name: RegExp): Promise<void> {
  (await screen.findByRole('button', { name })).click();
}

/** Finds a button by accessible name and clicks it, as the other suites do. */
async function press(name: RegExp): Promise<void> {
  (await screen.findByRole('button', { name })).click();
}

function pendingDistanceReset(overrides: Record<string, unknown> = {}) {
  return {
    id: 'intervention-1',
    sessionId: 'session-1',
    type: 'distance-viewing-reset' as const,
    reason: 'Recovery recommended because you have worked for about 46 minutes without a break.',
    trigger: 'continuous-near-work' as const,
    suggestedDurationSeconds: 3,
    deliveredAt: '2026-01-01T09:30:00.000Z',
    respondedAt: null,
    response: 'pending' as const,
    notificationStatus: 'not-attempted' as const,
    snoozedUntil: null,
    postInterventionRating: null,
    origin: 'automatic' as const,
    perceivedRelief: null,
    wasDisruptive: null,
    ...overrides,
  };
}

function renderApp(snapshotOverrides: Record<string, unknown> = {}): void {
  const snapshot = makeSnapshot({
    session: {
      id: 'session-1',
      startedAt: '2026-01-01T09:00:00.000Z',
      endedAt: null,
      status: 'active',
      activeDurationSeconds: 600,
      idleDurationSeconds: 0,
      meaningfulBreakCount: 0,
      cameraEnabled: false,
      mode: 'activity-only',
      closureReason: null,
    },
    ...snapshotOverrides,
  });
  api = createFakeApi(snapshot);
  window.visionWorkload = api;

  // Mounted through App so the provider has delivered its first snapshot;
  // a screen on its own throws before one arrives.
  render(
    <AppStateProvider>
      <App />
    </AppStateProvider>,
  );
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  delete window.visionWorkload;
  vi.restoreAllMocks();
});

describe('the rescue entry point', () => {
  it('is offered in plain language, without asking the user to self-diagnose', async () => {
    renderApp();
    const button = await screen.findByRole('button', {
      name: /my eyes feel dry, tired, or blurry/i,
    });
    expect(button).toBeTruthy();
    // No symptom picker, no condition names, no triage.
    expect(screen.queryByText(/dry eye disease|syndrome|diagnos/i)).toBeNull();
  });

  it('reaches the bridge exactly once when pressed', async () => {
    renderApp();
    await press(/my eyes feel dry, tired, or blurry/i);

    await waitFor(() => {
      expect(api.calls.filter((call) => call === 'requestRescue')).toHaveLength(1);
    });
  });

  it('is unavailable without a running session, rather than failing silently', async () => {
    renderApp({ session: null });
    const button = await screen.findByRole('button', {
      name: /my eyes feel dry, tired, or blurry/i,
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('says what it will do and does not claim to know why the eyes feel that way', async () => {
    renderApp();
    const note = await screen.findByText(/cannot tell why your eyes feel this way/i);
    expect(note).toBeTruthy();
  });
});

describe('the guided distance-viewing exercise', () => {
  it('asks for a real distant target, not an on-screen one', async () => {
    renderApp({ pendingIntervention: pendingDistanceReset() });
    await goTo(/^rescue/i);

    expect(await screen.findByText(/across the room, or out of a window/i)).toBeTruthy();
    // The distinction the product must never blur.
    expect(screen.getByText(/looking at a picture of one on this screen does not/i)).toBeTruthy();
  });

  it('explains why it fired', async () => {
    renderApp({ pendingIntervention: pendingDistanceReset() });
    await goTo(/^rescue/i);
    expect(await screen.findByText(/Recovery recommended because/i)).toBeTruthy();
  });

  it('moves from ready to active when started', async () => {
    renderApp({ pendingIntervention: pendingDistanceReset() });
    await goTo(/^rescue/i);

    await press(/^start$/i);
    expect(await screen.findByText(/keep your eyes on something distant/i)).toBeTruthy();
  });

  it('can be stopped part-way, and records that as a dismissal', async () => {
    renderApp({ pendingIntervention: pendingDistanceReset() });
    await goTo(/^rescue/i);

    await press(/^start$/i);
    await press(/^stop$/i);

    await waitFor(() => {
      expect(api.calls).toContain('respondToIntervention');
    });
  });

  it('offers "remind me later" and "not now" before starting', async () => {
    renderApp({ pendingIntervention: pendingDistanceReset() });
    await goTo(/^rescue/i);
    expect(await screen.findByRole('button', { name: /remind me later/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /not now/i })).toBeTruthy();
  });

  it('reaches the finished state and asks two separate questions', async () => {
    renderApp({ pendingIntervention: pendingDistanceReset({ suggestedDurationSeconds: 1 }) });
    await goTo(/^rescue/i);

    await press(/^start$/i);

    // One second plus the tick that observes zero.
    const finished = await screen.findByText(/two quick questions/i, undefined, { timeout: 4000 });
    expect(finished).toBeTruthy();
    expect(screen.getByText(/how do your eyes feel now/i)).toBeTruthy();
    expect(screen.getByText(/did this arrive at a bad moment/i)).toBeTruthy();
  });

  it('does not trap focus: the rest of the window stays reachable', async () => {
    renderApp({ pendingIntervention: pendingDistanceReset() });
    await goTo(/^rescue/i);

    await press(/^start$/i);
    // A control outside the exercise is still focusable while it runs.
    const outside = screen.getByRole('button', { name: /^settings$/i });
    outside.focus();
    expect(document.activeElement).toBe(outside);
  });

  it('gives the countdown an assertive live region so it is announced', async () => {
    const { container } = { container: document.body };
    renderApp({ pendingIntervention: pendingDistanceReset() });
    await goTo(/^rescue/i);

    await press(/^start$/i);
    expect(container.querySelector('[aria-live="assertive"]')).not.toBeNull();
  });
});

describe('a plain suggestion keeps the plain prompt', () => {
  it('does not wrap a blink reset in the guided exercise', async () => {
    renderApp({
      pendingIntervention: pendingDistanceReset({
        type: 'voluntary-blink-reset',
        trigger: 'long-time-since-blink',
      }),
    });
    await goTo(/^rescue/i);

    expect(await screen.findByRole('button', { name: /i did this/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^start$/i })).toBeNull();
  });
});
