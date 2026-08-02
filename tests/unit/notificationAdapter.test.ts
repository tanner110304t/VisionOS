import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The notification adapter against a fake Electron `Notification`.
 *
 * What this can prove: that each outcome the shell can produce — shown,
 * refused, or silence — is reported as itself; that a result is resolved
 * exactly once; that listeners and timers are cleaned up; and that the guidance
 * text a user sees names something they can actually change.
 *
 * What it cannot prove: that Windows shows a toast. That is a physical test, and
 * the reason this subsystem failed unnoticed for so long is precisely that
 * everything short of it passed.
 */

class FakeNotification extends EventEmitter {
  static instances: FakeNotification[] = [];
  static throwOnShow = false;
  shown = false;

  constructor(readonly options: { title: string; body: string; silent?: boolean }) {
    super();
    FakeNotification.instances.push(this);
  }

  show(): void {
    if (FakeNotification.throwOnShow) {
      throw new Error('shell unavailable');
    }
    this.shown = true;
  }
}

const appUserModelIds: string[] = [];
let isSupported = true;
let isPackaged = false;

vi.mock('electron', () => ({
  app: {
    get isPackaged(): boolean {
      return isPackaged;
    },
    setAppUserModelId: (id: string): void => {
      appUserModelIds.push(id);
    },
  },
  Notification: Object.assign(class extends FakeNotification {}, {
    isSupported: (): boolean => isSupported,
  }),
}));

const {
  applyWindowsApplicationIdentity,
  ElectronNotificationAdapter,
  resetWindowsApplicationIdentityForTests,
  WINDOWS_APP_ID,
} = await import('@infrastructure/platform/electronNotificationAdapter');

const logger = {
  debug: (): void => undefined,
  info: (): void => undefined,
  warn: (): void => undefined,
  error: (): void => undefined,
};

/** A logger that keeps what it was told, for the ordering tests below. */
function makeLogger(): {
  errors: string[];
  debug: () => void;
  info: () => void;
  warn: () => void;
  error: (message: string) => void;
} {
  const errors: string[] = [];
  return {
    errors,
    debug: (): void => undefined,
    info: (): void => undefined,
    warn: (): void => undefined,
    error: (message: string): void => {
      errors.push(message);
    },
  };
}

function makeAdapter(onActivated: (id: string | null) => void = () => undefined): {
  adapter: InstanceType<typeof ElectronNotificationAdapter>;
} {
  return { adapter: new ElectronNotificationAdapter({ logger, onActivated }) };
}

/** The notification created by the most recent `notify` call. */
function latest(): FakeNotification {
  const instance = FakeNotification.instances.at(-1);
  if (instance === undefined) {
    throw new Error('No notification was created');
  }
  return instance;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeNotification.instances = [];
  FakeNotification.throwOnShow = false;
  isSupported = true;
  isPackaged = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reporting what the shell actually did', () => {
  it('reports delivered when the shell says it showed it', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    latest().emit('show');
    await expect(pending).resolves.toMatchObject({ delivery: 'delivered', state: 'delivered' });
  });

  it('reports the refusal, with the shell’s own reason', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    latest().emit('failed', {}, 'Focus assist is enabled');

    const outcome = await pending;
    expect(outcome).toMatchObject({ delivery: 'failed', state: 'failed' });
    expect(outcome.reason).toBe('Focus assist is enabled');
  });

  it('does not report delivered when the shell says nothing', async () => {
    /**
     * The defect this pins down. `show()` returning without throwing was being
     * treated as delivery, so the application told users "Sent" about a toast
     * Windows had silently discarded — which is exactly what happened in the
     * field. Silence is now its own answer.
     */
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    await vi.advanceTimersByTimeAsync(5_000);

    const outcome = await pending;
    expect(outcome.delivery).not.toBe('delivered');
    expect(outcome.state).toBe('timed-out');
    expect(outcome.reason).not.toBeNull();
  });

  it('reports unsupported without creating a notification at all', async () => {
    isSupported = false;
    const { adapter } = makeAdapter();
    const outcome = await adapter.notify({ title: 'a', body: 'b' });

    expect(outcome).toMatchObject({ delivery: 'unsupported', state: 'unsupported' });
    expect(FakeNotification.instances).toHaveLength(0);
  });

  it('reports a throwing shell as a failure rather than propagating', async () => {
    FakeNotification.throwOnShow = true;
    const { adapter } = makeAdapter();
    const outcome = await adapter.notify({ title: 'a', body: 'b' });
    expect(outcome.delivery).toBe('failed');
    expect(outcome.reason).toContain('shell unavailable');
  });
});

describe('silence is reported as silence, not diagnosed', () => {
  /**
   * An earlier version answered `setup-required` for any unpackaged Windows
   * build, which stated a cause instead of an observation. Focus assist
   * produces byte-identical silence, and so does a notification the user has
   * switched off for this app — so naming one of them as *the* reason would
   * have sent someone to fix the wrong thing with full confidence.
   */
  it('reports timed-out on an unpackaged Windows build', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    isPackaged = false;

    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await pending;

    expect(outcome.state).toBe('timed-out');
    platform.mockRestore();
  });

  it('reports timed-out on a packaged Windows build too', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    isPackaged = true;

    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await pending;

    expect(outcome.state).toBe('timed-out');
    platform.mockRestore();
  });

  it('says plainly that the outcome is unknown', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await pending;

    expect(outcome.reason?.toLowerCase()).toContain('unknown');
  });
});

describe('the guidance offers causes without asserting one', () => {
  it('names the missing Start Menu entry as the likeliest, on an unpackaged build', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    isPackaged = false;

    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await pending;

    // The exact command, because "configure Windows" is not an instruction.
    expect(outcome.reason).toContain('setup:notifications');
    // Offered as a candidate, not a verdict.
    expect(outcome.reason?.toLowerCase()).toContain('likeliest');
    // The other candidates are still named.
    expect(outcome.reason?.toLowerCase()).toContain('focus assist');
    // And it must not imply suggestions have stopped working.
    expect(outcome.reason?.toLowerCase()).toContain('window');
    platform.mockRestore();
  });

  it('names the two settings that usually cause silence in a packaged build', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    isPackaged = true;

    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await pending;

    expect(outcome.reason?.toLowerCase()).toContain('notifications');
    expect(outcome.reason?.toLowerCase()).toContain('focus assist');
    // A packaged build has a shortcut, so the setup command is irrelevant noise.
    expect(outcome.reason).not.toContain('setup:notifications');
    platform.mockRestore();
  });
});

describe('resolving exactly once, and cleaning up', () => {
  it('ignores a refusal that arrives after the shell already confirmed', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    const notification = latest();

    notification.emit('show');
    notification.emit('failed', {}, 'too late');

    await expect(pending).resolves.toMatchObject({ state: 'delivered' });
  });

  it('ignores a confirmation that arrives after the timeout', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    await vi.advanceTimersByTimeAsync(5_000);
    latest().emit('show');

    const outcome = await pending;
    expect(outcome.state).not.toBe('delivered');
  });

  it('removes its delivery listeners once settled', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    const notification = latest();
    notification.emit('show');
    await pending;

    expect(notification.listenerCount('show')).toBe(0);
    expect(notification.listenerCount('failed')).toBe(0);
  });

  it('keeps the click listener, because the click comes later', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    const notification = latest();
    notification.emit('show');
    await pending;

    expect(notification.listenerCount('click')).toBe(1);
  });
});

describe('a delivered notification stays reachable until it is answered', () => {
  /**
   * The defect this exists for could not be caught by the tests above, and that
   * is the interesting part: they hold every notification alive through
   * `FakeNotification.instances`, so a garbage-collectable object looks
   * identical to a retained one.
   *
   * In production nothing held it. Once `notify` resolved, the only reference
   * left was notification → listener — never the reverse — so the whole cycle
   * was collectable, and a collected notification cannot deliver the click.
   * A toast nobody can act on is decoration.
   *
   * These assert the retention directly rather than trying to observe the
   * collector, which is not deterministic and never will be.
   */
  function liveCount(adapter: InstanceType<typeof ElectronNotificationAdapter>): number {
    return (adapter as unknown as { live: Set<unknown> }).live.size;
  }

  it('retains the notification after delivery is settled', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    latest().emit('show');
    await pending;

    expect(liveCount(adapter)).toBe(1);
  });

  it('retains it through a timeout, because it may still be on screen', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    await vi.advanceTimersByTimeAsync(5_000);
    await pending;

    expect(liveCount(adapter)).toBe(1);
  });

  it('releases it once clicked', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    const notification = latest();
    notification.emit('show');
    await pending;

    notification.emit('click');
    expect(liveCount(adapter)).toBe(0);
  });

  it('releases it once dismissed', async () => {
    const { adapter } = makeAdapter();
    const pending = adapter.notify({ title: 'a', body: 'b' });
    const notification = latest();
    notification.emit('show');
    await pending;

    notification.emit('close');
    expect(liveCount(adapter)).toBe(0);
  });

  it('retains nothing for a notification that could not be shown', async () => {
    FakeNotification.throwOnShow = true;
    const { adapter } = makeAdapter();
    await adapter.notify({ title: 'a', body: 'b' });

    expect(liveCount(adapter)).toBe(0);
  });

  it('does not accumulate across many answered notifications', async () => {
    const { adapter } = makeAdapter();
    for (let index = 0; index < 25; index += 1) {
      const pending = adapter.notify({ title: 'a', body: 'b' });
      const notification = latest();
      notification.emit('show');
      await pending;
      notification.emit('close');
    }

    expect(liveCount(adapter)).toBe(0);
  });
});

describe('click routing', () => {
  it('passes the intervention through so the app can open it', async () => {
    const seen: (string | null)[] = [];
    const { adapter } = makeAdapter((id) => seen.push(id));

    const pending = adapter.notify({ title: 'a', body: 'b', interventionId: 'intervention-7' });
    const notification = latest();
    notification.emit('show');
    await pending;

    notification.emit('click');
    expect(seen).toEqual(['intervention-7']);
  });

  it('passes null when the notification refers to nothing in particular', async () => {
    const seen: (string | null)[] = [];
    const { adapter } = makeAdapter((id) => seen.push(id));

    const pending = adapter.notify({ title: 'a', body: 'b' });
    const notification = latest();
    notification.emit('show');
    await pending;

    notification.emit('click');
    expect(seen).toEqual([null]);
  });

  it('routes a click that arrives long after delivery settled', async () => {
    const seen: (string | null)[] = [];
    const { adapter } = makeAdapter((id) => seen.push(id));

    const pending = adapter.notify({ title: 'a', body: 'b', interventionId: 'later' });
    const notification = latest();
    notification.emit('show');
    await pending;

    await vi.advanceTimersByTimeAsync(60_000);
    notification.emit('click');
    expect(seen).toEqual(['later']);
  });
});

describe('the Windows application identity is applied before anything else', () => {
  /**
   * The defect these exist for, stated exactly.
   *
   * Electron creates its Windows toast presenter on first contact with the
   * Notification API — including a bare `Notification.isSupported()` — and it
   * keeps whatever AppUserModelID the process held at that moment. The adapter
   * calls `isSupported()` in its constructor, and the application used to apply
   * the identity later, inside `bootstrap()`.
   *
   * The result was invisible in every way software can be: `show` fired,
   * `failed` never did, and Windows logged each toast as *delivered* — to
   * `electron.app.Electron`, an identity with no Start Menu entry, so the shell
   * accepted each one and displayed nothing.
   *
   * These tests cannot show a toast. What they can do is fail if the ordering
   * that caused it is ever reintroduced.
   */
  const originalPlatform = process.platform;

  function pretendWindows(): void {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  }

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    resetWindowsApplicationIdentityForTests();
    appUserModelIds.length = 0;
  });

  it('sets the configured identity on Windows', () => {
    pretendWindows();
    applyWindowsApplicationIdentity();
    expect(appUserModelIds).toEqual([WINDOWS_APP_ID]);
  });

  it('sets no identity off Windows, where the concept does not exist', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    applyWindowsApplicationIdentity();
    expect(appUserModelIds).toEqual([]);
  });

  it('complains loudly when the adapter is built before the identity is applied', () => {
    pretendWindows();
    const logger = makeLogger();
    new ElectronNotificationAdapter({ logger, onActivated: () => undefined });

    const errors = logger.errors.join(' ');
    expect(errors).toContain('before the Windows application identity');
    // Names the identity toasts would actually be filed under, so the person
    // reading the log can match it against the Windows event log directly.
    expect(errors).toContain('electron.app.Electron');
  });

  it('stays quiet when the identity was applied first', () => {
    pretendWindows();
    applyWindowsApplicationIdentity();
    const logger = makeLogger();
    new ElectronNotificationAdapter({ logger, onActivated: () => undefined });

    expect(logger.errors.join(' ')).not.toContain('before the Windows application identity');
  });

  it('does not complain off Windows, where the ordering is irrelevant', () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    const logger = makeLogger();
    new ElectronNotificationAdapter({ logger, onActivated: () => undefined });

    expect(logger.errors.join(' ')).not.toContain('before the Windows application identity');
  });
});
