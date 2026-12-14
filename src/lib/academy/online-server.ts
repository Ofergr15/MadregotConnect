import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { isAcademyManager, loadPair } from '@/lib/academy/pairing-server';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import {
  ACADEMY_ONLINE_COHORTS_TABLE, ACADEMY_ONLINE_TRACK_FEATURE, COHORT_COLS, cohortOut, effectiveTrack, zoomBlock,
  questionnaireMaySet, trackFromIntake,
  type CohortRow,
} from './online-track';
import {
  ACADEMY_ONLINE_FEATURE, ACADEMY_ONLINE_GOALS_TABLE, ACADEMY_ONLINE_SEASON_KEY,
  goalOut, parseSeason, splitContent, trackOf,
  type ContentRow, type GoalRow, type OnlineGoal,
} from './online';

/**
 * The online academy's reads and gates (contract docs/native-contracts/academy-online.md).
 *
 * Who may do what:
 *  - GET /me — the member, about themself only (identity from the JWT; no id is taken from the request).
 *    An athlete who is not in the academy gets 403 `not_academy`.
 *  - PATCH goals/:id — the member ticks THEIR OWN goal; anyone else's id is the same 404 as a missing one.
 *  - GET goals?athleteId= / POST / DELETE — the trainee's coaches (any of them) or the academy manager,
 *    the line `requireTraineeAccess` draws. Another coach's trainee is 403.
 * Flag `native_academy_online` for the caller, else 404 on every route. Writes are refused while viewing-as.
 */

type Db = ReturnType<typeof createServerClient>;

export const GOAL_COLS = 'id, athlete_id, set_by, text, done, done_at, created_at';

export const err = (status: number, code: string, error?: string) =>
  NextResponse.json({ error: error ?? code, code }, { status });

export type OnlineGate = { denied: Response } | { denied: null; caller: VerifiedCaller; db: Db };

/** Verified session + flag. Every online route calls this first. */
export async function onlineGate(request: Request): Promise<OnlineGate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  const db = createServerClient();
  if (!caller.athleteId || !(await isFeatureEnabled(ACADEMY_ONLINE_FEATURE, caller.athleteId, db))) {
    return { denied: err(404, 'not_found', 'Not found') };
  }
  return { denied: null, caller, db };
}

/** May this caller set goals for `athleteId`: the manager, or one of that trainee's coaches. */
export async function mayManageGoals(caller: VerifiedCaller, athleteId: string): Promise<{ ok: true } | { ok: false; res: Response }> {
  if (!caller.isSuperUser && !caller.isStaff && !isAcademyManager(caller)) return { ok: false, res: err(403, 'staff_required', 'Staff access required') };
  const lookup = await loadPair(athleteId);
  if (!lookup.ok) return { ok: false, res: lookup.reason === 'not_found' ? err(404, 'not_found', 'No such athlete') : err(503, 'unavailable') };
  const own = !!caller.athleteId && lookup.pair.academyCoachIds.includes(caller.athleteId);
  if (!isAcademyManager(caller) && !own) return { ok: false, res: err(403, 'not_your_trainee', 'Not your trainee') };
  if (!lookup.pair.isAcademy) return { ok: false, res: err(400, 'not_academy', 'Not an academy member') };
  return { ok: true };
}

/** One athlete's goals, oldest first (the coach's order). Before 411: `null` = unavailable. */
export async function readGoals(db: Db, athleteId: string): Promise<OnlineGoal[] | null> {
  const { data, error } = await db.from(ACADEMY_ONLINE_GOALS_TABLE).select(GOAL_COLS)
    .eq('athlete_id', athleteId).order('created_at', { ascending: true });
  if (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
  return ((data || []) as GoalRow[]).map(goalOut);
}

export async function readGoal(db: Db, id: string): Promise<GoalRow | null | 'unavailable'> {
  const { data, error } = await db.from(ACADEMY_ONLINE_GOALS_TABLE).select(GOAL_COLS).eq('id', id).maybeSingle<GoalRow>();
  if (error) {
    if (isMissingTable(error)) return 'unavailable';
    throw error;
  }
  return data ?? null;
}

interface MeRow {
  id: string; is_academy: boolean | null; academy_track?: string | null; academy_coach_id?: string | null;
  academy_track_source?: string | null; academy_online_cohort_id?: string | null; academy_intake?: unknown;
}

/** Is the item-14 track layer (`academy_online_track`) on for this athlete. */
export async function trackLayerOn(db: Db, athleteId: string | null): Promise<boolean> {
  return !!athleteId && (await isFeatureEnabled(ACADEMY_ONLINE_TRACK_FEATURE, athleteId, db));
}

/**
 * The caller's athlete row, newest schema first: 420 (track source + cohort) → 411 (track) → before 411.
 * `academy_intake` is read only for the track rule (its `focus` / `canAttend`); it never leaves the server.
 */
async function readMe(db: Db, athleteId: string, withTrack: boolean): Promise<MeRow | null> {
  const attempts = [
    ...(withTrack ? ['id, is_academy, academy_track, academy_coach_id, academy_track_source, academy_online_cohort_id, academy_intake',
      'id, is_academy, academy_track, academy_coach_id, academy_intake'] : []),
    'id, is_academy, academy_track, academy_coach_id',
    'id, is_academy, academy_coach_id',
  ];
  for (const cols of attempts) {
    const r = await db.from('athletes').select(cols).eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<MeRow>();
    if (r.error && isMissingColumn(r.error)) continue;
    if (r.error) throw r.error;
    return r.data ?? null;
  }
  return null;
}

/** One cohort row, or null (none, archived is still returned and filtered by zoomBlock; before 420 = null). */
export async function readCohort(db: Db, id: string | null | undefined): Promise<CohortRow | null> {
  if (!id) return null;
  const { data, error } = await db.from(ACADEMY_ONLINE_COHORTS_TABLE).select(COHORT_COLS).eq('id', id).maybeSingle<CohortRow>();
  if (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
  return data ?? null;
}

/**
 * GET /api/academy/online/me — the AOHome the app draws. With `academy_online_track` on for the caller
 * (`trackOn`): the track is the effective one (stored, else the questionnaire), the season's Zoom link is
 * blanked for a frontal trainee, and an online trainee gets `zoom` (their cohort's link + the next meetings,
 * else the season's) and `trackSource`. Off = exactly the 411 answer.
 */
export async function onlineHome(db: Db, athleteId: string, trackOn = false, nowMs = Date.now()): Promise<Response> {
  const me = await readMe(db, athleteId, trackOn);
  if (!me || !me.is_academy) return err(403, 'not_academy', 'Not an academy member');

  const today = israelToday();
  const [coachIds, seasonRes, contentRes, goals, cohortRow] = await Promise.all([
    coachIdsOf(db, athleteId, me.academy_coach_id ?? null).catch(() => [] as string[]),
    db.from('app_settings').select('value').eq('key', ACADEMY_ONLINE_SEASON_KEY).maybeSingle<{ value: string | null }>(),
    db.from('content_items').select('id, kind, title, body, date, start_time, link, audience, created_at')
      .in('audience', ['academy', 'club']).order('created_at', { ascending: false }).limit(100),
    readGoals(db, athleteId),
    trackOn ? readCohort(db, me.academy_online_cohort_id) : Promise.resolve(null),
  ]);
  let coach: { name: string } | null = null;
  if (coachIds[0]) {
    const { data } = await db.from('athletes').select('id, name').eq('id', coachIds[0]).maybeSingle<{ id: string; name: string | null }>();
    if (data?.name) coach = { name: data.name };
  }
  // content_items before 407 → no content; any other error is real.
  if (contentRes.error && !isMissingTable(contentRes.error)) throw contentRes.error;
  const { content, events } = splitContent((contentRes.data || []) as ContentRow[], today);
  const season = parseSeason(seasonRes.data?.value ?? null, today);
  const rest = { content, events, goals: goals ?? [] };
  if (!trackOn) return NextResponse.json({ track: trackOf(me.academy_track), coach, season, ...rest });

  const { track, source } = effectiveTrack(me);
  if (track !== 'online') {
    // The Zoom is the online track's: a frontal trainee never gets the link (nor when it is).
    return NextResponse.json({
      track, coach,
      season: season ? { ...season, zoomLink: null, zoomNextDate: null } : null,
      ...rest, trackSource: source, zoom: null,
    });
  }
  return NextResponse.json({
    track, coach, season, ...rest, trackSource: source,
    zoom: zoomBlock(cohortRow ? cohortOut(cohortRow) : null, season, nowMs),
  });
}

/**
 * The staff writes (track + season): a verified, flagged caller who is not viewing-as. `manager` = the
 * academy manager only (the track is the manager's decision, migration 411); otherwise any staff member
 * (the season row is "edited by staff only"). Everyone else is 403 `staff_required` / `manager_required`.
 */
export async function onlineStaffGate(request: Request, need: 'staff' | 'manager'): Promise<OnlineGate> {
  const g = await onlineGate(request);
  if (g.denied) return g;
  if (g.caller.viewingAsBy) return { denied: err(403, 'view_as', 'Read-only while viewing as someone else') };
  const c = g.caller;
  if (!c.isSuperUser && !c.isStaff && !isAcademyManager(c)) return { denied: err(403, 'staff_required', 'Staff access required') };
  if (need === 'manager' && !isAcademyManager(c)) return { denied: err(403, 'manager_required', 'Academy manager only') };
  return g;
}

/**
 * Goals, with `academy_online_track` on (item 14): the trainee themself OR the line `mayManageGoals` draws
 * (the trainee's coaches, the academy manager). Off: `mayManageGoals` only, as in 411. The self case still
 * needs an academy member (403 not_academy otherwise). Another trainee is always refused.
 */
export async function mayTouchGoals(db: Db, caller: VerifiedCaller, athleteId: string, trackOn: boolean): Promise<{ ok: true; self: boolean } | { ok: false; res: Response }> {
  if (trackOn && caller.athleteId && caller.athleteId === athleteId) {
    const { data, error } = await db.from('athletes').select('id, is_academy').eq('id', athleteId).eq('coach_id', COACH_ID)
      .maybeSingle<{ id: string; is_academy: boolean | null }>();
    if (error) throw error;
    if (!data?.is_academy) return { ok: false, res: err(403, 'not_academy', 'Not an academy member') };
    return { ok: true, self: true };
  }
  const may = await mayManageGoals(caller, athleteId);
  return may.ok ? { ok: true, self: false } : may;
}

/**
 * The academy questionnaire sets the track (item 14): called by POST /api/academy/register after it saved the
 * intake on the trainee's row. Flag `academy_online_track` for that athlete; only over no track or an earlier
 * questionnaire's (a staff choice stands, `academy_track_source`). Best effort: never fails the form; before
 * 420 (no source column) it does nothing, so a manager's 411 choice can't be overwritten.
 */
export async function applyQuestionnaireTrack(db: Db, athleteId: string | null, intake: unknown): Promise<'set' | 'kept' | 'skipped'> {
  try {
    if (!athleteId) return 'skipped';
    const track = trackFromIntake(intake);
    if (!track) return 'skipped';
    if (!(await isFeatureEnabled(ACADEMY_ONLINE_TRACK_FEATURE, athleteId, db))) return 'skipped';
    const { data, error } = await db.from('athletes').select('id, academy_track, academy_track_source')
      .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<{ id: string; academy_track: string | null; academy_track_source: string | null }>();
    if (error || !data) return 'skipped';
    if (!questionnaireMaySet(data)) return 'kept';
    if (data.academy_track === track && data.academy_track_source === 'questionnaire') return 'set';
    let q = db.from('athletes').update({ academy_track: track, academy_track_source: 'questionnaire' })
      .eq('id', athleteId).eq('coach_id', COACH_ID);
    // Conditional on what was read: a staff write in between wins.
    q = data.academy_track == null ? q.is('academy_track', null) : q.eq('academy_track_source', 'questionnaire');
    const { error: upErr } = await q;
    if (upErr) {
      if (!isMissingColumn(upErr)) console.error('[academy/online] questionnaire track write failed:', upErr.message);
      return 'skipped';
    }
    return 'set';
  } catch (e) {
    console.error('[academy/online] questionnaire track threw:', e);
    return 'skipped';
  }
}
