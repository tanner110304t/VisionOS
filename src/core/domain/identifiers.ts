import { randomUUID } from 'node:crypto';

export type IdFactory = () => string;

export const randomIdFactory: IdFactory = () => randomUUID();

/** Deterministic identifiers for tests and reproducible fixtures. */
export function createSequentialIdFactory(prefix: string): IdFactory {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  };
}
