// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { AppStateProvider } from '@renderer/app/AppStateProvider';
import { App } from '@renderer/app/App';
import type { InterventionResponseInput } from '@shared/types/domain';
import { createFakeApi, makeSettings, makeSnapshot, type FakeApi } from './support/fakeApi';

/**
 * The two outcome questions, on a suggestion that is not the guided distance
 * break.
 *
 * This is the gap these tests exist to close. Before this, only the guided
 * exercise asked whether a break helped and whether it arrived badly; every
 * other kind of suggestion recorded a completion with no outcome attached,
 * which is a completion that tells nobody anything — including the validation
 * measure the whole pilot rests on.
 */

let api: FakeApi;

async function press(name: RegExp): Promise<void> {
  (await screen.findByRole('button', { name })).click();
}

function blinkReset() {
  return {
    id: 'intervention-1',
    sessionId: 'session-1',
    type: 'voluntary-blink-reset' as const,
    reason: 'Your blinking has dropped off during this stretch.',
    trigger: 'low-blink-activity' as const,
    suggestedDurationSeconds: 15,
    deliveredAt: '2026-01-01T09:30:00.000Z',
    respondedAt: null,
    response: 'pending' as const,
    notificationStatus: 'not-attempted' as const,
    snoozedUntil: null,
    postInterventionRating: null,
    origin: 'automatic' as const,
    perceivedRelief: null,
    wasDisruptive: null,
  };
}

async function renderRescue(outcomePromptsEnabled = true): Promise<void> {
  api = createFakeApi(
    makeSnapshot({
      settings: makeSettings({ outcomePromptsEnabled }),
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
      pendingIntervention: blinkReset(),
    }),
  );
  window.visionWorkload = api;

  render(
    <AppStateProvider>
      <App />
    </AppStateProvider>,
  );
  await press(/^rescue/i);
}

/** The payload of the single `respondToIntervention` call that was made. */
function respondPayload(): InterventionResponseInput {
  const payload = api.respondPayloads[0];
  if (payload === undefined) {
    throw new Error('No response was sent to the bridge.');
  }
  return payload;
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  delete window.visionWorkload;
  vi.restoreAllMocks();
});

describe('a plain suggestion asks the two outcome questions', () => {
  it('asks them after the user says they did it, not before', async () => {
    await renderRescue();

    // Nothing about outcomes on the suggestion itself: it is a suggestion, not
    // a form.
    expect(screen.queryByText(/how do your eyes feel now/i)).toBeNull();

    await press(/i did this/i);

    expect(await screen.findByText(/how do your eyes feel now/i)).toBeTruthy();
    expect(screen.getByText(/did this arrive at a bad moment/i)).toBeTruthy();
  });

  it('records both answers on separate axes', async () => {
    await renderRescue();

    await press(/i did this/i);
    await press(/^better$/i);
    await press(/yes, bad timing/i);
    await press(/^save$/i);

    await waitFor(() => {
      expect(api.respondPayloads).toHaveLength(1);
    });

    const payload = respondPayload();
    expect(payload.response).toBe('completed');
    // Completed, helpful, and badly timed at the same time — the combination a
    // single "did it work" field could not express.
    expect(payload.perceivedRelief).toBe('better');
    expect(payload.wasDisruptive).toBe(true);
  });

  it('leaves an unanswered question null rather than defaulting it', async () => {
    await renderRescue();

    await press(/i did this/i);
    await press(/^worse$/i);
    // The timing question is deliberately left alone.
    await press(/^save$/i);

    await waitFor(() => {
      expect(api.respondPayloads).toHaveLength(1);
    });

    const payload = respondPayload();
    expect(payload.perceivedRelief).toBe('worse');
    expect(payload.wasDisruptive).toBeNull();
  });

  it('still completes when both questions are skipped', async () => {
    await renderRescue();

    await press(/i did this/i);
    await press(/skip these/i);

    await waitFor(() => {
      expect(api.respondPayloads).toHaveLength(1);
    });

    const payload = respondPayload();
    expect(payload.response).toBe('completed');
    expect(payload.perceivedRelief).toBeNull();
    expect(payload.wasDisruptive).toBeNull();
  });

  it('marks the chosen answer with aria-pressed, so what is drawn is what is announced', async () => {
    await renderRescue();
    await press(/i did this/i);
    await press(/about the same/i);

    const chosen = await screen.findByRole('button', { name: /about the same/i });
    expect(chosen.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^better$/i }).getAttribute('aria-pressed')).toBe(
      'false',
    );
  });
});

describe('a dismissal is never asked how it felt', () => {
  it('records the dismissal without offering the questions', async () => {
    await renderRescue();

    await press(/not now/i);

    await waitFor(() => {
      expect(api.respondPayloads).toHaveLength(1);
    });
    // Nothing happened to feel anything about, so asking would manufacture an
    // outcome for a break that was not taken.
    expect(respondPayload().response).toBe('dismissed');
    expect(screen.queryByText(/how do your eyes feel now/i)).toBeNull();
  });
});

describe('the questions can be turned off', () => {
  it('completes straight away when outcome prompts are disabled', async () => {
    await renderRescue(false);

    await press(/i did this/i);

    await waitFor(() => {
      expect(api.respondPayloads).toHaveLength(1);
    });
    expect(screen.queryByText(/how do your eyes feel now/i)).toBeNull();
    expect(respondPayload().response).toBe('completed');
  });
});
