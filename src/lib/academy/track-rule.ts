import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { chosenTrack, isOnlineTrainee, trackFromForm, type AcademyTrack } from './online';
import { isU21 } from './u21';

/**
 * Which of the academy's two tracks somebody is in, one rule (switch `academy_track_from_form`, whole club, off by default):
 * what the staff chose, else what the person asked for in the form, else not known (null). It is used by the label on
 * one's own profile (auth/me), the words of "the plan is ready", the question after a run and the staff's summary.
 *
 * Nothing is written, and nobody new gets a message: "not known" is asked and counted as before, so the form can only take
 * an online trainee OUT of the question and the count. Under 21 has no track, so their form is not read.
 */
export const ACADEMY_TRACK_FROM_FORM_FEATURE = 'academy_track_from_form' as const;

export const trackFromFormOn = (db: ReturnType<typeof createServerClient>) => clubSwitchOn(ACADEMY_TRACK_FROM_FORM_FEATURE, db);

/** What `trackByRule` reads beyond `is_academy, academy_track`. Added to a select only while the switch is on. */
export const TRACK_RULE_COLS = 'academy_intake, is_youth, role, extra_roles';

export interface TrackRow {
  is_academy?: boolean | null; academy_track?: string | null; academy_intake?: unknown;
  is_youth?: boolean | null; role?: string | null; extra_roles?: unknown;
}

const focusOf = (intake: unknown) => (intake && typeof intake === 'object' ? (intake as { focus?: unknown }).focus : null);

export function trackByRule(a: TrackRow): AcademyTrack | null {
  const chosen = chosenTrack(a.academy_track);
  return chosen || !a.is_academy || isU21(a) ? chosen : trackFromForm(focusOf(a.academy_intake));
}

/** `isOnlineTrainee` by the rule: also whoever asked for online and was not given a track yet. */
export const isOnlineByRule = (a: TrackRow | null | undefined): boolean =>
  isOnlineTrainee(a) || (!!a?.is_academy && trackByRule(a) === 'online');
