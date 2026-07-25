/**
 * A tagged result used everywhere an operation can fail for an expected reason
 * (invalid input, corrupt stored data, illegal state transition). Exceptions are
 * reserved for genuine programming errors, so expected failures are never
 * swallowed silently and never cross the IPC boundary as rejections.
 */
export type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
