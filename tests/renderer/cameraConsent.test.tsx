// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { App } from '@renderer/app/App';
import { AppStateProvider } from '@renderer/app/AppStateProvider';
import { createFakeApi, makeSettings, makeSnapshot, type FakeApi } from './support/fakeApi';

/**
 * Records every `getUserMedia` call so a test can prove none happened.
 *
 * This is the check that matters most for consent: the camera must not be
 * requested because a screen rendered, only because the user asked for it.
 */
function stubMediaDevices(): { calls: number } {
  const state = { calls: 0 };
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(() => {
        state.calls += 1;
        return Promise.reject(new Error('camera must not be requested in tests'));
      }),
    },
  });
  return state;
}

function mount(api: FakeApi): void {
  window.visionWorkload = api;
  render(
    <AppStateProvider>
      <App />
    </AppStateProvider>,
  );
}

afterEach(() => {
  cleanup();
  delete window.visionWorkload;
});

const onboarding = makeSnapshot({
  cameraFeaturesAvailable: true,
  settings: makeSettings({ onboardingCompletedAt: null, cameraFeaturesEnabled: false }),
});

describe('no camera is requested before explicit opt-in', () => {
  it('requests nothing while onboarding is on screen', async () => {
    const media = stubMediaDevices();
    mount(createFakeApi(onboarding));

    await screen.findByText(/Welcome to Visual Recovery/i);
    expect(media.calls).toBe(0);
  });

  it('requests nothing on the dashboard while the camera setting is off', async () => {
    const media = stubMediaDevices();
    mount(
      createFakeApi(
        makeSnapshot({
          cameraFeaturesAvailable: true,
          settings: makeSettings({ cameraFeaturesEnabled: false }),
        }),
      ),
    );

    await screen.findByRole('button', { name: /start a session/i });
    await waitFor(() => {
      expect(media.calls).toBe(0);
    });
  });

  it('requests nothing when the setting is on but no session is running', async () => {
    const media = stubMediaDevices();
    mount(
      createFakeApi(
        makeSnapshot({
          cameraFeaturesAvailable: true,
          settings: makeSettings({ cameraFeaturesEnabled: true }),
          session: null,
        }),
      ),
    );

    await screen.findByRole('button', { name: /start a session/i });
    await waitFor(() => {
      expect(media.calls).toBe(0);
    });
  });
});

describe('onboarding tells the truth about the camera', () => {
  async function reachCameraStep(api: FakeApi): Promise<void> {
    mount(api);
    await screen.findByText(/Welcome to Visual Recovery/i);
    for (let step = 0; step < 3; step += 1) {
      (await screen.findByRole('button', { name: /^continue$/i })).click();
    }
    await screen.findByRole('heading', { name: /blink monitoring with your camera/i });
  }

  it('no longer claims camera features are absent', async () => {
    mount(createFakeApi(onboarding));
    await screen.findByText(/Welcome to Visual Recovery/i);

    // The old copy said camera features were "not part of this version".
    expect(screen.queryByText(/not part of this version/i)).toBeNull();
    expect(screen.queryByText(/no camera code exists/i)).toBeNull();
  });

  it('states what is kept and what is never kept', async () => {
    await reachCameraStep(createFakeApi(onboarding));

    expect(screen.getByText(/on this computer/i)).not.toBeNull();
    expect(screen.getByText(/Never saved and never sent anywhere/i)).not.toBeNull();
    expect(screen.getByText(/blink total for the session/i)).not.toBeNull();
  });

  it('states that it does not assess eye health', async () => {
    await reachCameraStep(createFakeApi(onboarding));
    expect(screen.getByText(/does not assess your eye health/i)).not.toBeNull();
  });

  it('offers both an opt-in and a continue-without path', async () => {
    await reachCameraStep(createFakeApi(onboarding));

    expect(screen.getByRole('button', { name: /enable camera monitoring/i })).not.toBeNull();
    expect(screen.getByRole('button', { name: /continue without camera/i })).not.toBeNull();
  });

  it('gives the two choices identical visual weight', async () => {
    await reachCameraStep(createFakeApi(onboarding));

    const enable = screen.getByRole('button', { name: /enable camera monitoring/i });
    const decline = screen.getByRole('button', { name: /continue without camera/i });

    // Checked as a class comparison rather than a markup snapshot: the point is
    // that neither choice is styled to be more inviting than the other, and
    // consent that was nudged is not freely given.
    expect(enable.className).toBe(decline.className);
    expect(enable.className).not.toContain('button--primary');
  });

  it('states the stored figure as usable signal, not time a face was visible', async () => {
    await reachCameraStep(createFakeApi(onboarding));

    // The detector rejects readings from a visible face when the eyes disagree
    // or the signal is unsteady, so "seconds your face was visible" would
    // overstate what is actually recorded.
    expect(screen.getByText(/usable eye signal/i)).not.toBeNull();
    expect(screen.queryByText(/face was actually visible/i)).toBeNull();
  });
});

describe('the onboarding choice is recorded', () => {
  async function reachCameraStep(api: FakeApi): Promise<void> {
    mount(api);
    await screen.findByText(/Welcome to Visual Recovery/i);
    for (let step = 0; step < 3; step += 1) {
      (await screen.findByRole('button', { name: /^continue$/i })).click();
    }
    await screen.findByRole('heading', { name: /blink monitoring with your camera/i });
  }

  it('enabling turns the setting on and still opens no camera', async () => {
    const media = stubMediaDevices();
    const api = createFakeApi(onboarding);
    await reachCameraStep(api);

    (await screen.findByRole('button', { name: /enable camera monitoring/i })).click();

    await waitFor(() => {
      expect(api.calls).toContain('updateSettings');
      expect(api.calls).toContain('completeOnboarding');
    });
    // Turning the preference on is not the same as opening the camera.
    expect(media.calls).toBe(0);
  });

  it('continuing without the camera never touches the setting', async () => {
    const api = createFakeApi(onboarding);
    await reachCameraStep(api);

    (await screen.findByRole('button', { name: /continue without camera/i })).click();

    await waitFor(() => {
      expect(api.calls).toContain('completeOnboarding');
    });
    expect(api.calls).not.toContain('updateSettings');
  });

  it('disables opting in when the detection files are missing', async () => {
    const api = createFakeApi(
      makeSnapshot({
        cameraFeaturesAvailable: false,
        settings: makeSettings({ onboardingCompletedAt: null }),
      }),
    );
    await reachCameraStep(api);

    expect(
      screen.getByRole('button', { name: /enable camera monitoring/i }).hasAttribute('disabled'),
    ).toBe(true);
    // The time-only path must remain fully available.
    expect(
      screen.getByRole('button', { name: /continue without camera/i }).hasAttribute('disabled'),
    ).toBe(false);
  });
});

describe('detector diagnostics are development-only', () => {
  it('does not render in a production build', async () => {
    mount(createFakeApi(makeSnapshot({ isDevelopment: false })));

    await screen.findByRole('button', { name: /start a session/i });
    expect(screen.queryByText(/Detector diagnostics/i)).toBeNull();
  });

  it('renders in a development build', async () => {
    mount(createFakeApi(makeSnapshot({ isDevelopment: true })));

    await screen.findByRole('button', { name: /start a session/i });
    expect(screen.getByText(/Detector diagnostics/i)).not.toBeNull();
  });
});
