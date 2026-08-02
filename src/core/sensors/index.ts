/**
 * Sensor contracts. The application depends only on these interfaces, never on a
 * camera or computer-vision library, so a future implementation can be swapped
 * in — or removed — without touching domain logic, IPC, or UI.
 *
 * Only `ActivityMonitor` has a real implementation today. Everything else is a
 * declared extension point; see `docs/development-roadmap.md`.
 */

export type SensorAvailability = 'available' | 'not-implemented' | 'permission-denied' | 'failed';

export interface SensorStatus {
  availability: SensorAvailability;
  /** Plain-language reason, shown to the user when a capability is missing. */
  detail: string;
}

/** A reading that carries how much the sensor trusts itself. */
export interface SensorReading<T> {
  value: T;
  /** 0–1. Null when the sensor cannot judge its own reliability. */
  confidence: number | null;
  observedAt: string;
}

/**
 * Reports how long the machine has been without user input. Implemented today
 * with operating-system idle time. It reads a *duration only* — never key
 * codes, window titles, URLs, or typed content.
 */
export interface ActivityMonitor {
  readonly status: SensorStatus;
  /** Seconds since the last keyboard or pointer input. */
  getSystemIdleSeconds(): number;
}

/* -------------------------------------------------------------------------- */
/* Camera-dependent sensors. None are implemented. All require explicit,        */
/* separate opt-in before any camera is opened, and none may retain frames.     */
/* -------------------------------------------------------------------------- */

export interface CameraDependentSensor {
  readonly status: SensorStatus;
  /** Starts sensing. Must only be called after explicit user consent. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Whether a face is present in front of the display. */
export interface PresenceSensor extends CameraDependentSensor {
  readPresence(): SensorReading<{ facePresent: boolean; screenFacing: boolean }> | null;
}

/** Blink events and a rolling blink rate derived from normalized eye openness. */
export interface BlinkSensor extends CameraDependentSensor {
  readBlinkRate(): SensorReading<{ blinksPerMinute: number; eyeOpenness: number }> | null;
}

/** Coarse distance bands only — never a precise measurement presented as one. */
export type ViewingDistanceBand = 'very-close' | 'close' | 'typical' | 'far';

export interface ViewingDistanceSensor extends CameraDependentSensor {
  readDistanceBand(): SensorReading<ViewingDistanceBand> | null;
}

export interface HeadPose {
  yawDegrees: number;
  pitchDegrees: number;
  rollDegrees: number;
}

export interface HeadPoseSensor extends CameraDependentSensor {
  readHeadPose(): SensorReading<HeadPose> | null;
}

/* -------------------------------------------------------------------------- */
/* Platform adapters                                                           */
/* -------------------------------------------------------------------------- */

export interface DisplayInfo {
  id: string;
  widthPixels: number;
  heightPixels: number;
  scaleFactor: number;
  isPrimary: boolean;
}

/** Reads display geometry where the operating system exposes it. */
export interface DisplaySettingsAdapter {
  readonly status: SensorStatus;
  listDisplays(): DisplayInfo[];
}

export interface NotificationRequest {
  title: string;
  body: string;
  /**
   * Set when the notification represents a suggestion, so clicking it can open
   * that suggestion rather than just raising the window.
   */
  interventionId?: string;
}

/**
 * What actually happened when delivery was attempted.
 *
 * Reported back rather than swallowed, because "we showed the user a desktop
 * notification" and "we tried to" are different facts, and the record must not
 * claim the first when only the second is true.
 */
export type NotificationDelivery = 'delivered' | 'unsupported' | 'failed';

/**
 * What became of a notification, in more detail than the persisted record keeps.
 *
 * The three `delivery` values are what a stored intervention carries and are
 * unchanged. `state` is the live answer, and it separates cases the persisted
 * form has to collapse — most importantly the difference between *refused* and
 * *no answer at all*, which look identical from the outside and need completely
 * different responses from the user.
 *
 * Every value here is something observed. There is deliberately no state
 * meaning "we think we know why it was silent": silence is silence, and the
 * candidate explanations belong in `reason` where they can be offered without
 * being asserted.
 */
export type NotificationState = 'delivered' | 'unsupported' | 'failed' | 'timed-out';

export interface NotificationOutcome {
  /** The value recorded against the intervention. */
  delivery: NotificationDelivery;
  /** The precise outcome, for the user and the log. */
  state: NotificationState;
  /** Human-readable explanation, or null when nothing went wrong. */
  reason: string | null;
}

/**
 * Delivers a system notification, subject to the user's notification setting.
 *
 * `notify` is asynchronous because delivery is: an operating system reports a
 * rejected notification after the call that created it returns. Resolving
 * before that answer arrives would mean the returned value described the call
 * rather than the outcome, and the application would report success for a
 * notification the user never saw.
 */
export interface NotificationAdapter {
  readonly status: SensorStatus;
  notify(request: NotificationRequest): Promise<NotificationOutcome>;
}
