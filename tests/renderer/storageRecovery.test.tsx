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

afterEach(() => {
  cleanup();
  delete window.visionWorkload;
});

const blocked = makeSnapshot({
  storageError: 'state.json is not valid JSON: Unexpected token n',
  // Onboarding is also outstanding, which is exactly the case that used to
  // route the user into a screen whose actions could not work.
  settings: makeSettings({ onboardingCompletedAt: null }),
});

describe('an unreadable store takes over the whole window', () => {
  it('shows recovery instead of onboarding, even when onboarding is outstanding', async () => {
    mount(createFakeApi(blocked));

    await screen.findByRole('heading', { name: /could not be read/i });
    expect(screen.queryByText(/Welcome to Visual Recovery/i)).toBeNull();
  });

  it('says the file was preserved and that saving has stopped', async () => {
    mount(createFakeApi(blocked));

    await screen.findByText(/has not been changed/i);
    expect(screen.getByText(/stopped\s+saving anything new/i)).not.toBeNull();
  });

  it('shows the exact stored error so the problem is diagnosable', async () => {
    mount(createFakeApi(blocked));
    await screen.findByText(/state\.json is not valid JSON/i);
  });

  it('offers no other mutating action while writes are blocked', async () => {
    mount(createFakeApi(blocked));
    await screen.findByRole('heading', { name: /could not be read/i });

    expect(screen.queryByRole('button', { name: /start a session/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /record a check-in/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^settings$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /go to the dashboard/i })).toBeNull();
  });
});

describe('deleting the unreadable data', () => {
  it('requires confirmation before anything is deleted', async () => {
    const api = createFakeApi(blocked);
    mount(api);

    (await screen.findByRole('button', { name: /^delete all local data$/i })).click();

    await screen.findByRole('button', { name: /yes, delete everything permanently/i });
    expect(api.calls).not.toContain('deleteAllData');
  });

  it('moves on to onboarding once deletion succeeds', async () => {
    const api = createFakeApi(blocked);
    // A successful delete returns a fresh, unblocked, un-onboarded snapshot.
    api.setDeleteResult({
      ok: true,
      value: makeSnapshot({
        storageError: null,
        settings: makeSettings({ onboardingCompletedAt: null }),
      }),
    });
    mount(api);

    (await screen.findByRole('button', { name: /^delete all local data$/i })).click();
    (await screen.findByRole('button', { name: /yes, delete everything/i })).click();

    await screen.findByText(/Welcome to Visual Recovery/i);
    expect(screen.queryByRole('heading', { name: /could not be read/i })).toBeNull();
    expect(api.calls.filter((call) => call === 'deleteAllData')).toHaveLength(1);
  });

  it('stays open and retryable when deletion fails', async () => {
    const api = createFakeApi(blocked);
    api.setDeleteResult({ ok: false, error: 'permission denied' });
    mount(api);

    (await screen.findByRole('button', { name: /^delete all local data$/i })).click();
    (await screen.findByRole('button', { name: /yes, delete everything/i })).click();

    // The exact typed error is shown, and nothing claims success.
    await screen.findByText(/permission denied/i);
    expect(screen.getByText(/Nothing was deleted/i)).not.toBeNull();
    expect(screen.getByRole('heading', { name: /could not be read/i })).not.toBeNull();
    expect(screen.queryByText(/Welcome to Visual Recovery/i)).toBeNull();

    // Retry is possible, and a second attempt really is a second call.
    const retry = screen.getByRole('button', { name: /yes, delete everything/i });
    expect(retry.hasAttribute('disabled')).toBe(false);
    retry.click();

    await waitFor(() => {
      expect(api.calls.filter((call) => call === 'deleteAllData')).toHaveLength(2);
    });
  });

  it('cannot be double-fired while the deletion is in flight', async () => {
    const api = createFakeApi(blocked);
    const release = api.holdMutations();
    mount(api);

    (await screen.findByRole('button', { name: /^delete all local data$/i })).click();
    const confirm = await screen.findByRole('button', { name: /yes, delete everything/i });
    confirm.click();

    const deleting = await screen.findByRole('button', { name: /deleting/i });
    expect(deleting.hasAttribute('disabled')).toBe(true);
    deleting.click();
    deleting.click();

    release();
    await waitFor(() => {
      expect(api.calls.filter((call) => call === 'deleteAllData')).toHaveLength(1);
    });
  });
});

describe('a readable store is unaffected', () => {
  it('routes to onboarding when there is no storage error', async () => {
    mount(createFakeApi(makeSnapshot({ settings: makeSettings({ onboardingCompletedAt: null }) })));

    await screen.findByText(/Welcome to Visual Recovery/i);
    expect(screen.queryByRole('heading', { name: /could not be read/i })).toBeNull();
  });

  it('routes to the dashboard when onboarding is already done', async () => {
    mount(createFakeApi(makeSnapshot()));

    await screen.findByRole('button', { name: /start a session/i });
    expect(screen.queryByRole('heading', { name: /could not be read/i })).toBeNull();
  });
});
