import { trackByRule, type TrackRow } from './track-rule';
import { isU21 } from './u21';

/**
 * The academy's numbers by track (`academy_track_from_form`): counts, no names. Under 21 has no track, so they are in the
 * totals and in none of these. Only for whoever reads the whole academy: with one trainee, a count says their track.
 */
export interface TrackSplit<T = number> { teams: T; online: T; unknown: T }
export type TrackKey = keyof TrackSplit;
/** One track's part of the weekly report. */
export interface TrackWeek { trainees: number; planned: number; done: number }

export function trackKeyOf(r: TrackRow): TrackKey | null {
  if (isU21(r)) return null;
  const track = trackByRule(r);
  return track === 'online' ? 'online' : track === 'frontal' ? 'teams' : 'unknown';
}

export function countByTrack(rows: TrackRow[]): TrackSplit {
  const out: TrackSplit = { teams: 0, online: 0, unknown: 0 };
  for (const r of rows) { const k = trackKeyOf(r); if (k) out[k] += 1; }
  return out;
}
