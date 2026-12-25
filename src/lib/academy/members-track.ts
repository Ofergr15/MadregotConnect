import { trackOf, type AcademyTrack } from './online';

/**
 * The academy track (פרונטלית · אונליין) per trainee on GET /api/academy/members — native
 * screen 7's track pills and online pane (MgmtModule.onlineTrack). The column is
 * `athletes.academy_track` (migration 411), set by the manager (PUT /api/academy/online/track)
 * or the sign-up questionnaire. NULL = frontal, as everywhere (`trackOf`).
 *
 * Pure. The read lives in ./members-track-server.ts, behind `academy_members_track` (off).
 */

export const MEMBERS_TRACK_FEATURE = 'academy_members_track' as const;

export interface TrackRow { id: string | null; academy_track?: unknown }

/** athleteId → track, for the rows read. A row without an id is skipped. */
export function tracksById(rows: TrackRow[]): Map<string, AcademyTrack> {
  const out = new Map<string, AcademyTrack>();
  for (const r of rows) if (r.id) out.set(r.id, trackOf(r.academy_track));
  return out;
}

/** The pill counts over the members sent (the caller's own scope). */
export function trackCounts(members: Array<{ academyTrack?: AcademyTrack }>): Record<AcademyTrack, number> {
  const out: Record<AcademyTrack, number> = { frontal: 0, online: 0 };
  for (const m of members) if (m.academyTrack) out[m.academyTrack] += 1;
  return out;
}
