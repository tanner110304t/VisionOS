export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string, cause?: unknown): void;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/**
 * Turns an unknown thrown value into something readable. A plain object would
 * stringify to "[object Object]", which hides the very detail worth logging.
 */
function describeCause(cause: unknown): string {
  if (cause === undefined || cause === null) {
    return '';
  }
  if (cause instanceof Error) {
    return `: ${cause.message}`;
  }
  if (typeof cause === 'string') {
    return `: ${cause}`;
  }
  try {
    return `: ${JSON.stringify(cause)}`;
  } catch {
    // Circular or otherwise unserialisable: the type name still helps.
    return `: <unserialisable ${typeof cause}>`;
  }
}

/**
 * Console-only logging. Nothing is written to a log file on purpose: a log file
 * is another place user data could accumulate outside the delete-all control.
 * Messages must describe events and counts, never user content.
 */
export function createLogger(scope: string, minimumLevel: LogLevel = 'info'): Logger {
  const enabled = (level: LogLevel): boolean => LEVEL_ORDER[level] >= LEVEL_ORDER[minimumLevel];
  const prefix = `[${scope}]`;

  return {
    debug(message) {
      if (enabled('debug')) console.warn(`${prefix} ${message}`);
    },
    info(message) {
      if (enabled('info')) console.warn(`${prefix} ${message}`);
    },
    warn(message) {
      if (enabled('warn')) console.warn(`${prefix} ${message}`);
    },
    error(message, cause) {
      if (!enabled('error')) return;
      console.error(`${prefix} ${message}${describeCause(cause)}`);
    },
  };
}
