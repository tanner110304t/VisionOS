import type { InterventionType } from '@shared/types/domain';

export interface InterventionDefinition {
  type: InterventionType;
  title: string;
  /** Plain-language instruction. Comfort guidance only — never a treatment. */
  instruction: string;
  defaultDurationSeconds: number;
  /** False until the signals it depends on can actually be observed. */
  implemented: boolean;
}

export const interventionCatalog: Record<InterventionType, InterventionDefinition> = {
  'distance-viewing-reset': {
    type: 'distance-viewing-reset',
    title: 'Look at something far away',
    instruction:
      'Rest your eyes on something across the room or out of a window for a short moment, ' +
      'then return to what you were doing.',
    defaultDurationSeconds: 20,
    implemented: true,
  },
  'short-movement-break': {
    type: 'short-movement-break',
    title: 'Take a short break from the screen',
    instruction: 'Stand, stretch, and look away from the screen for a couple of minutes.',
    defaultDurationSeconds: 120,
    implemented: true,
  },
  'voluntary-blink-reset': {
    type: 'voluntary-blink-reset',
    title: 'Blink deliberately a few times',
    instruction: 'Close your eyes gently and blink a few full, unhurried blinks.',
    defaultDurationSeconds: 15,
    // Now deliverable: blink activity is observed locally by the camera
    // pipeline, so a rule can decide when this is the right suggestion.
    implemented: true,
  },
  'viewing-distance-correction': {
    type: 'viewing-distance-correction',
    title: 'Check how your screen is set up',
    // Educational only. The application does not measure physical distance and
    // must not imply that it has.
    instruction:
      'If you can, sit back so the screen is roughly an arm’s length away, with the top of ' +
      'it near eye level. Nothing here measures your actual distance.',
    defaultDurationSeconds: 30,
    implemented: true,
  },
  'posture-reset': {
    type: 'posture-reset',
    title: 'Reset your posture',
    instruction: 'Bring your shoulders back and let the top of the screen sit near eye level.',
    defaultDurationSeconds: 30,
    // Deferred: needs a HeadPoseSensor.
    implemented: false,
  },
  'display-legibility-suggestion': {
    type: 'display-legibility-suggestion',
    title: 'Consider making text easier to read',
    instruction: 'If you are leaning in to read, increase text size or contrast.',
    defaultDurationSeconds: 60,
    // Deferred: needs a DisplaySettingsAdapter to know current scaling.
    implemented: false,
  },
};

export function definitionFor(type: InterventionType): InterventionDefinition {
  return interventionCatalog[type];
}

/** Types that can actually fire today, given the sensors that exist. */
export function implementedInterventionTypes(): InterventionType[] {
  return Object.values(interventionCatalog)
    .filter((definition) => definition.implemented)
    .map((definition) => definition.type);
}
