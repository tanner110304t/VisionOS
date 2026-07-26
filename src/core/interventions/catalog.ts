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
    title: 'Stand up and move',
    instruction: 'Stand, stretch, and walk a few steps before returning to the screen.',
    defaultDurationSeconds: 120,
    // Deferred: no policy can currently decide when this is the right
    // suggestion, so claiming it is implemented would overstate the product.
    implemented: false,
  },
  'voluntary-blink-reset': {
    type: 'voluntary-blink-reset',
    title: 'Blink deliberately a few times',
    instruction: 'Close your eyes gently and blink a few full, unhurried blinks.',
    defaultDurationSeconds: 15,
    // Deferred: triggering this meaningfully needs blink sensing, which does not exist.
    implemented: false,
  },
  'viewing-distance-correction': {
    type: 'viewing-distance-correction',
    title: 'Check your distance from the screen',
    instruction: 'Sit back so the screen is roughly an arm’s length away.',
    defaultDurationSeconds: 30,
    // Deferred: needs a ViewingDistanceSensor.
    implemented: false,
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
