import { describe, expect, it } from 'vitest';
import {
  collectedData,
  neverCollectedData,
  processedButNotStoredData,
} from '@core/privacy/dataInventory';

/**
 * The inventory is rendered verbatim in Settings, so these assertions are
 * about what the application tells the user, not about internal wording.
 *
 * The regression they guard against is specific and already happened once: the
 * inventory claimed no camera was ever opened, which was true when written and
 * false once monitoring shipped. A claim that silently becomes a lie is worse
 * than no claim.
 */

const allItems = [...collectedData, ...processedButNotStoredData, ...neverCollectedData];
const allText = allItems
  .map((item) => `${item.label} ${item.detail}`)
  .join(' ')
  .toLowerCase();

describe('the obsolete camera claim is gone', () => {
  it('never claims that no camera is opened', () => {
    expect(allText).not.toContain('no camera is opened');
  });

  it('never claims camera features are absent or unavailable', () => {
    expect(allText).not.toContain('not part of this version');
    expect(allText).not.toContain('no camera code');
  });
});

describe('camera processing is disclosed accurately', () => {
  it('says frames are examined on this device', () => {
    const frames = processedButNotStoredData.find((item) => /camera frames/i.test(item.label));
    expect(frames).toBeDefined();
    expect(frames?.detail.toLowerCase()).toContain('this computer');
  });

  it('says processing is bounded to an active session with monitoring on', () => {
    const frames = processedButNotStoredData.find((item) => /camera frames/i.test(item.label));
    // Both conditions matter: neither installing the app nor merely starting a
    // session opens the camera.
    expect(frames?.detail.toLowerCase()).toContain('blink monitoring is on');
    expect(frames?.detail.toLowerCase()).toContain('session is running');
  });

  it('says frames are discarded, not merely unsent', () => {
    const frames = processedButNotStoredData.find((item) => /camera frames/i.test(item.label));
    expect(frames?.detail.toLowerCase()).toContain('discarded');
    expect(frames?.detail.toLowerCase()).toContain('never written');
  });

  it('keeps processed-but-not-stored separate from never-collected', () => {
    // Collapsing these two is how the original false claim arose.
    expect(processedButNotStoredData.length).toBeGreaterThan(0);
    expect(neverCollectedData.length).toBeGreaterThan(0);
    const processedLabels = processedButNotStoredData.map((item) => item.label);
    const neverLabels = neverCollectedData.map((item) => item.label);
    expect(processedLabels.some((label) => neverLabels.includes(label))).toBe(false);
  });
});

describe('the persisted aggregates are declared', () => {
  it('declares the session blink total and usable-signal duration', () => {
    const blink = collectedData.find((item) => /blink/i.test(item.label));
    expect(blink).toBeDefined();
    expect(blink?.detail.toLowerCase()).toContain('usable eye signal');
  });

  it('declares the camera-monitoring preference as stored', () => {
    const settings = collectedData.find((item) => /settings/i.test(item.label));
    expect(settings?.detail.toLowerCase()).toContain('blink monitoring');
  });

  it('still declares the pre-existing record types', () => {
    const labels = collectedData.map((item) => item.label.toLowerCase()).join(' ');
    expect(labels).toContain('session');
    expect(labels).toContain('suggestion');
    expect(labels).toContain('check-in');
  });
});

describe('prohibited visual data is named explicitly', () => {
  it('states that no image or video is saved or sent', () => {
    const images = neverCollectedData.find((item) => /camera images/i.test(item.label));
    expect(images?.detail.toLowerCase()).toMatch(/saved|written/);
    expect(images?.detail.toLowerCase()).toContain('sent');
  });

  it('states that facial geometry is never saved', () => {
    const geometry = neverCollectedData.find((item) => /face measurements/i.test(item.label));
    expect(geometry).toBeDefined();
    expect(geometry?.detail.toLowerCase()).toMatch(/landmark|geometry/);
  });
});
