/**
 * A first-in, first-out queue that runs one task at a time.
 *
 * Every state-changing operation goes through this, whichever entry point it
 * came from — the interval tick, an IPC command, or a tray menu item. Without
 * it, a tick landing between a command's validation and its write can produce a
 * lost update or a snapshot that reflects a half-finished change.
 */
export class SerialQueue {
  /**
   * Always resolves, never rejects. A failing task must not stop the tasks
   * behind it from running, so the chain deliberately absorbs the outcome
   * while the original promise is handed back to the caller intact.
   */
  private tail: Promise<void> = Promise.resolve();

  private tickPending = false;
  private activeCount = 0;

  /** True while a task is running or waiting to run. */
  get busy(): boolean {
    return this.activeCount > 0;
  }

  /** Queues a task and resolves with its result, preserving submission order. */
  run<T>(task: () => Promise<T>): Promise<T> {
    this.activeCount += 1;

    const started = this.tail.then(task, task);

    this.tail = started.then(
      () => undefined,
      () => undefined,
    );

    return started.finally(() => {
      this.activeCount -= 1;
    });
  }

  /**
   * Queues a periodic tick, coalescing redundant ones.
   *
   * At most one tick may wait behind the task currently running. A slow write
   * therefore cannot build an unbounded backlog of ticks that would all replay
   * against stale timing once it clears. User commands are never coalesced.
   */
  runCoalescedTick<T>(task: () => Promise<T>, whenSkipped: () => T): Promise<T> {
    if (this.tickPending) {
      return Promise.resolve(whenSkipped());
    }
    this.tickPending = true;

    return this.run(() => {
      // Cleared as this tick begins, so the next one may queue behind it.
      this.tickPending = false;
      return task();
    });
  }

  /** Resolves once everything queued so far has finished. */
  async drain(): Promise<void> {
    await this.tail;
  }
}
