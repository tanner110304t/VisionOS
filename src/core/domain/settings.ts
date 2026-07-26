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
