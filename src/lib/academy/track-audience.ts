import type { AcademyTrack } from './online';

/**
 * What staff send to the academy, for one track alone (switch `academy_track_audience`, whole club, off by default). An
 * audience of its own in the same text column, so whatever does not know it reaches nobody, never the whole academy.
 */
export const ACADEMY_TRACK_AUDIENCE_FEATURE = 'academy_track_audience' as const;
export type TrackAudience = 'academy_teams' | 'academy_online';
/** What the sender picks; 'all' = the academy, as before. */
export type TrackChoice = 'all' | 'teams' | 'online';

/** The track an audience asks for; null = it is not about a track. */
export const audienceTrack = (type: string | null | undefined): AcademyTrack | null =>
  (type === 'academy_teams' ? 'frontal' : type === 'academy_online' ? 'online' : null);
export const isTrackAudience = (type: unknown): type is TrackAudience => type === 'academy_teams' || type === 'academy_online';
export const audienceOf = (choice: TrackChoice): 'academy' | TrackAudience => (choice === 'all' ? 'academy' : `academy_${choice}`);

/** GET /api/academy/track-audience: how many each choice reaches, and how many are in neither track (under 21 not counted). */
export interface TrackAudienceCounts { teams: number; online: number; unmarked: number }
