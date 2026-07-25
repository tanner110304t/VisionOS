import { z } from 'zod';
import { err, ok, type Result } from '@shared/types/result';

/**
 * Validates untrusted input at a boundary and converts a schema failure into a
 * readable message instead of a thrown ZodError. Used by every IPC handler and
 * by the repository when reading files that a user could have edited.
 */
export function parseWith<S extends z.ZodType>(schema: S, value: unknown): Result<z.infer<S>> {
  const outcome = schema.safeParse(value);
  if (outcome.success) {
    return ok(outcome.data);
  }
  return err(z.prettifyError(outcome.error));
}
