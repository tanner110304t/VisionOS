import type {
  ActivityMonitor,
  BlinkSensor,
  HeadPoseSensor,
  PresenceSensor,
  SensorStatus,
  ViewingDistanceSensor,
} from '@core/sensors';

/**
 * Blink detection is implemented as its own renderer pipeline rather than
 * through these interfaces. These stand-ins cover the camera-derived signals
 * that genuinely do not exist — presence, viewing distance, and head pose.
 */
const notImplemented: SensorStatus = {
  availability: 'not-implemented',
  detail: 'This camera-derived signal is not implemented. Blink detection is handled separately.',
};

/**
 * Explicit "not implemented" stand-ins. They intentionally return `null` rather
 * than fabricated readings, and `start()` rejects, so no calling code can quietly
 * behave as if camera sensing worked. They exist to prove the interfaces compose
 * and to give tests a substitutable double.
 */
export class UnavailablePresenceSensor implements PresenceSensor {
  readonly status = notImplemented;
  start(): Promise<void> {
    return Promise.reject(new Error('Presence sensing is not implemented.'));
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
  readPresence(): null {
    return null;
  }
}

export class UnavailableBlinkSensor implements BlinkSensor {
  readonly status = notImplemented;
  start(): Promise<void> {
    return Promise.reject(new Error('Blink sensing is not implemented.'));
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
  readBlinkRate(): null {
    return null;
  }
}

export class UnavailableViewingDistanceSensor implements ViewingDistanceSensor {
  readonly status = notImplemented;
  start(): Promise<void> {
    return Promise.reject(new Error('Viewing-distance sensing is not implemented.'));
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
  readDistanceBand(): null {
    return null;
  }
}

export class UnavailableHeadPoseSensor implements HeadPoseSensor {
  readonly status = notImplemented;
  start(): Promise<void> {
    return Promise.reject(new Error('Head-pose sensing is not implemented.'));
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
  readHeadPose(): null {
    return null;
  }
}

/** Test double: idle time is whatever the test sets. */
export class ScriptedActivityMonitor implements ActivityMonitor {
  readonly status: SensorStatus = {
    availability: 'available',
    detail: 'Scripted idle time for tests.',
  };

  constructor(private idleSeconds = 0) {}

  setIdleSeconds(seconds: number): void {
    this.idleSeconds = seconds;
  }

  getSystemIdleSeconds(): number {
    return this.idleSeconds;
  }
}
