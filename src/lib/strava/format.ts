/**
 * Strava display formatters — pure, no server imports, safe in client components
 * (components/run-chat/LapsTable.tsx). Moved unchanged from ./client.ts, which re-exports them.
 */
import { formatPace as formatMmSs } from '@/lib/pace/format';

export function formatPace(metersPerSecond: number): string {
  if (!metersPerSecond) return '—';
  return formatMmSs(1000 / metersPerSecond);
}

export function formatDistance(meters: number): string {
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

export function formatDuration(seconds: number): string {
  // null when the runner hid pace (GET /api/run-chat/laps): a dash, not "0:00".
  if (!Number.isFinite(seconds)) return '—';
  // Round once, up front: rounding only the seconds part turned 59.6 s into "0:60".
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  return `${minutes}:${secs.toString().padStart(2, '0')}`;
}
