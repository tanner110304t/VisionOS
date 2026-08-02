// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { App } from '@renderer/app/App';
import { AppStateProvider } from '@renderer/app/AppStateProvider';
import { createFakeApi, makeSettings, makeSnapshot, type FakeApi } from './support/fakeApi';

function mount(api: FakeApi): void {
  window.visionWorkload = api;
  render(
    <AppStateProvider>
      <App />
    </AppStateProvider>,
  );
}

/** Opens Settings from the dashboard the way a user would. */
async function openSettings(api: FakeApi): Promise<void> {
  mount(api);
  (await screen.findByRole('button', { name: /^settings$/i })).click();
  await screen.findByRole('heading', { name: /^monitoring and camera$/i });
}

function control(name: RegExp): HTMLElement {
  return screen.getByLabelText(name);
}

afterEach(() => {
  cleanup();
  delete window.visionWorkload;
});

describe('mutating controls are disabled while an action is pending', () => {
  it('disables every toggle and select, and the delete button', async () => {
    const api = createFakeApi(makeSnapshot());
    const release = api.holdMutations();
    await openSettings(api);

    control(/enable monitoring/i).click();

    await waitFor(() => {
      expect(control(/enable monitoring/i).hasAttribute('disabled')).toBe(true);
    });

    expect(control(/launch at startup/i).hasAttribute('disabled')).toBe(true);
    expect(control(/system notifications/i).hasAttribute('disabled')).toBe(true);
    expect(control(/how suggestions reach you/i).hasAttribute('disabled')).toBe(true);
    expect(control(/how often/i).hasAttribute('disabled')).toBe(true);
    expect(control(/preferred working distance/i).hasAttribute('disabled')).toBe(true);
    expect(control(/keep my records/i).hasAttribute('disabled')).toBe(true);
    expect(
      screen.getByRole('button', { name: /^delete all local data$/i }).hasAttribute('disabled'),
    ).toBe(true);

    release();
    await waitFor(() => {
      expect(control(/enable monitoring/i).hasAttribute('disabled')).toBe(false);
    });
  });

  it('cannot be double-fired while pending', async () => {
    const api = createFakeApi(makeSnapshot());
    const release = api.holdMutations();
    await openSettings(api);

    const toggle = control(/enable monitoring/i);
    toggle.click();
    await waitFor(() => {
      expect(toggle.hasAttribute('disabled')).toBe(true);
    });

    // Further clicks land on a disabled control and must not reach the bridge.
    toggle.click();
    toggle.click();
    control(/system notifications/i).click();

    release();
    await waitFor(() => {
      expect(api.calls.filter((call) => call === 'updateSettings')).toHaveLength(1);
    });
  });

  it('re-enables every control after the action succeeds', async () => {
    const api = createFakeApi(makeSnapshot());
    const release = api.holdMutations();
    await openSettings(api);

    control(/system notifications/i).click();
    await waitFor(() => {
      expect(control(/system notifications/i).hasAttribute('disabled')).toBe(true);
    });

    release();

    await waitFor(() => {
      expect(control(/system notifications/i).hasAttribute('disabled')).toBe(false);
    });
    expect(control(/how suggestions reach you/i).hasAttribute('disabled')).toBe(false);
    expect(
      screen.getByRole('button', { name: /^delete all local data$/i }).hasAttribute('disabled'),
    ).toBe(false);
  });

  it('re-enables every control after the action fails, and shows why', async () => {
    const api = createFakeApi(makeSnapshot());
    api.setUpdateSettingsResult({ ok: false, error: 'disk full' });
    const release = api.holdMutations();
    await openSettings(api);

    control(/enable monitoring/i).click();
    await waitFor(() => {
      expect(control(/enable monitoring/i).hasAttribute('disabled')).toBe(true);
    });

    release();

    await screen.findByText(/disk full/i);
    await waitFor(() => {
      expect(control(/enable monitoring/i).hasAttribute('disabled')).toBe(false);
    });
    expect(control(/keep my records/i).hasAttribute('disabled')).toBe(false);

    // A retry after the failure really does reach the bridge again.
    control(/enable monitoring/i).click();
    await waitFor(() => {
      expect(api.calls.filter((call) => call === 'updateSettings')).toHaveLength(2);
    });
  });

  it('leaves the displayed value matching what was actually persisted', async () => {
    const api = createFakeApi(
      makeSnapshot({ settings: makeSettings({ monitoringEnabled: true }) }),
    );
    api.setUpdateSettingsResult({ ok: false, error: 'disk full' });
    await openSettings(api);

    const before = control(/enable monitoring/i);
    expect(before instanceof HTMLInputElement && before.checked).toBe(true);
    before.click();

    await screen.findByText(/disk full/i);

    // The write was refused, so the control must still show the stored value
    // rather than the value the user optimistically clicked to.
    const after = control(/enable monitoring/i);
    expect(after instanceof HTMLInputElement && after.checked).toBe(true);
  });

  it('keeps blink monitoring unavailable when the detection files are missing', async () => {
    const api = createFakeApi(makeSnapshot({ cameraFeaturesAvailable: false }));
    await openSettings(api);

    // The toggle exists but cannot be turned on, because the capability is
    // genuinely absent rather than merely switched off.
    expect(control(/blink monitoring/i).hasAttribute('disabled')).toBe(true);
  });

  it('allows blink monitoring to be turned on when the files are installed', async () => {
    const api = createFakeApi(makeSnapshot({ cameraFeaturesAvailable: true }));
    await openSettings(api);

    const toggle = control(/blink monitoring/i);
    expect(toggle.hasAttribute('disabled')).toBe(false);
    toggle.click();

    await waitFor(() => {
      expect(api.calls).toContain('updateSettings');
    });
  });
});
