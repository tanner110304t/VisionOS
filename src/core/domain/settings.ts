import type { UserSettings } from '@shared/types/domain';

/**
 * Nothing is enabled that could observe the user before they ask for it:
 * monitoring is on as a preference but no session runs until it is started,
 * camera features are off and unavailable, and startup launch is off.
 */
export const defaultUserSettings: UserSettings = {
  monitoringEnabled: true,
  cameraFeaturesEnabled: false,
  launchAtStartup: false,
  notificationsEnabled: true,
  interventionMode: 'passive',
  interventionIntensity: 'standard',
  preferredWorkingDistance: 'typical',
  dataRetentionPreference: 'keep-until-deleted',
  onboardingCompletedAt: null,
  closeToTrayNoticeShown: false,
  // Off by default. A quiet-hours window nobody asked for is a product that
  // silently stops working at a time the user cannot predict.
  quietHoursEnabled: false,
  quietHoursStartMinute: 21 * 60,
  quietHoursEndMinute: 8 * 60,
  // Two an hour. Low enough that the product stays something people leave
  // running, and the ceiling matters far more than the floor: an assistant that
  // is ignored delivers nothing however good its timing is.
  maximumInterventionsPerHour: 2,
};

/** Multiplies the intervention cooldown so intensity is a real, inspectable rule. */
export function cooldownMultiplierFor(settings: UserSettings): number {
  switch (settings.interventionIntensity) {
    case 'minimal':
      return 2;
    case 'standard':
      return 1;
    case 'frequent':
      return 0.5;
  }
}
