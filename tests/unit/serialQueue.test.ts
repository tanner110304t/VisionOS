import { describe, expect, it } from 'vitest';
import { SerialQueue } from '@core/concurrency/serialQueue';
import { createDeferred } from '../support/fixtures';

describe('serial queue ordering', () => {
  it('runs tasks one at a time in submission order', async () => {
    const queue = new SerialQueue();
    const order: string[] = [];
    const gate = createDeferred();

    const first = queue.run(async () => {
      order.push('first:start');
      await gate.promise;
      order.push('first:end');
    });
    const second = queue.run(() => {
      order.push('second');
      return Promise.resolve();
    });
    const third = queue.run(() => {
      order.push('third');
      return Promise.resolve();
    });

    // Tasks start on the microtask queue, so let the first one begin.
    await Promise.resolve();
    await Promise.resolve();

    // Nothing after the blocked task may have run yet.
    expect(order).toEqual(['first:start']);

    gate.resolve();
    await Promise.all([first, second, third]);

    expect(order).toEqual(['first:start', 'first:end', 'second', 'third']);
  });

  it('never overlaps two tasks', async () => {
    const queue = new SerialQueue();
    let active = 0;
    let maxActive = 0;

    const task = async (): Promise<void> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      await Promise.resolve();
      active -= 1;
    };

    await Promise.all(Array.from({ length: 10 }, () => queue.run(task)));
    expect(maxActive).toBe(1);
  });

  it('returns each task its own result', async () => {
    const queue = new SerialQueue();
    const results = await Promise.all([
      queue.run(() => Promise.resolve('a')),
      queue.run(() => Promise.resolve('b')),
    ]);
    expect(results).toEqual(['a', 'b']);
  });
});

describe('serial queue failure isolation', () => {
  it('lets a later task run after an earlier one rejects', async () => {
    const queue = new SerialQueue();
    const failing = queue.run(() => Promise.reject(new Error('boom')));

    await expect(failing).rejects.toThrow('boom');
    await expect(queue.run(() => Promise.resolve('still works'))).resolves.toBe('still works');
  });

  it('keeps order when a middle task rejects', async () => {
    const queue = new SerialQueue();
    const order: string[] = [];

    const first = queue.run(() => {
      order.push('first');
      return Promise.resolve();
    });
    const failing = queue.run(() => {
      order.push('failing');
      return Promise.reject(new Error('boom'));
    });
    const third = queue.run(() => {
      order.push('third');
      return Promise.resolve();
    });

    await first;
    await expect(failing).rejects.toThrow('boom');
    await third;

    expect(order).toEqual(['first', 'failing', 'third']);
  });

  it('does not leave the queue busy after a rejection', async () => {
    const queue = new SerialQueue();
    await expect(queue.run(() => Promise.reject(new Error('boom')))).rejects.toThrow();
    await queue.drain();
    expect(queue.busy).toBe(false);
  });
});

describe('tick coalescing', () => {
  it('keeps at most one tick waiting behind a running task', async () => {
    const queue = new SerialQueue();
    const gate = createDeferred();
    let ticksRun = 0;
    let ticksSkipped = 0;

    const blocker = queue.run(() => gate.promise);

    const ticks = Array.from({ length: 5 }, () =>
      queue.runCoalescedTick(
        () => {
          ticksRun += 1;
          return Promise.resolve('ran');
        },
        () => {
          ticksSkipped += 1;
          return 'skipped';
        },
      ),
    );

    gate.resolve();
    await blocker;
    await Promise.all(ticks);

    // One tick queues; the other four are redundant and are dropped rather
    // than piling up to replay against stale timing later.
    expect(ticksRun).toBe(1);
    expect(ticksSkipped).toBe(4);
  });

  it('allows a new tick once the queued one has started', async () => {
    const queue = new SerialQueue();
    let ticksRun = 0;

    const runTick = (): Promise<string> =>
      queue.runCoalescedTick(
        () => {
          ticksRun += 1;
          return Promise.resolve('ran');
        },
        () => 'skipped',
      );

    await runTick();
    await runTick();
    await runTick();

    expect(ticksRun).toBe(3);
  });

  it('never coalesces user commands', async () => {
    const queue = new SerialQueue();
    const gate = createDeferred();
    let commandsRun = 0;

    const blocker = queue.run(() => gate.promise);
    const commands = Array.from({ length: 4 }, () =>
      queue.run(() => {
        commandsRun += 1;
        return Promise.resolve();
      }),
    );

    gate.resolve();
    await blocker;
    await Promise.all(commands);

    expect(commandsRun).toBe(4);
  });

  it('reports busy while work is outstanding and idle once drained', async () => {
    const queue = new SerialQueue();
    const gate = createDeferred();
    const running = queue.run(() => gate.promise);

    expect(queue.busy).toBe(true);
    gate.resolve();
    await running;
    await queue.drain();
    expect(queue.busy).toBe(false);
  });
});
