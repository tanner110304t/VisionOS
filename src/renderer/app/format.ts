import type { LoadState } from '@shared/types/domain';

/** Pure presentation helpers. No rules live here — only formatting. */

export function formatDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return hours > 0
    ? `${String(hours)}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

export function formatClockTime(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return 'unknown time';
  }
  return parsed.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function formatDateTime(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return 'unknown time';
  }
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function loadStateLabel(state: LoadState): string {
  switch (state) {
    case 'unavailable':
      return 'Not available';
    case 'low':
      return 'Low';
    case 'moderate':
      return 'Moderate';
    case 'elevated':
      return 'Elevated';
  }
}

export function describeThresholdMinutes(seconds: number): string {
  if (seconds < 60) {
    return `${String(seconds)} seconds`;
  }
  const minutes = Math.round(seconds / 60);
  return `${String(minutes)} minute${minutes === 1 ? '' : 's'}`;
}
