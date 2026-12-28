import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { isAcademyManager, loadPair } from '@/lib/academy/pairing-server';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import { TRACK_RULE_COLS, trackByRule, trackFromFormOn, type TrackRow } from '@/lib/academy/track-rule';
import { u21Among } from '@/lib/academy/u21';
import { errorCode } from '@/lib/errors/swallowed';
import { WHITE_PAPER_CATEGORY } from '@/lib/pro/white-papers';
import {
  ACADEMY_ONLINE_FEATURE, ACADEMY_ONLINE_GOALS_TABLE, ACADEMY_ONLINE_SEASON_KEY, ACADEMY_TRACK_CHOICE_FEATURE, ACADEMY_TRACK_MARKS_FEATURE,
  chosenTrack, goalOut, parseSeason, splitContent, trackOf,
  type AcademyTrack, type ContentRow, type GoalRow, type OnlineGoal,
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
 * Flag `native_academy_online` for the caller, else 404 on every route; PUT track also opens with `academy_track_choice`. Writes are refused while viewing-as.
 */

type Db = ReturnType<typeof createServerClient>;

export const GOAL_COLS = 'id, athlete_id, set_by, text, done, done_at, created_at';

export const err = (status: number, code: string, error?: string) =>
  NextResponse.json({ error: error ?? code, code }, { status });

export type OnlineGate = { denied: Response } | { denied: null; caller: VerifiedCaller; db: Db };

type OnlineFeature = typeof ACADEMY_ONLINE_FEATURE | typeof ACADEMY_TRACK_CHOICE_FEATURE;

/** Verified session + flag (any one of them). Every online route calls this first. */
export async function onlineGate(request: Request, features: OnlineFeature[] = [ACADEMY_ONLINE_FEATURE]): Promise<OnlineGate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  const db = createServerClient();
  if (caller.athleteId) {
    for (const f of features) if (await isFeatureEnabled(f, caller.athleteId, db)) return { denied: null, caller, db };
  }
  return { denied: err(404, 'not_found', 'Not found') };
}

/** May this caller set goals for `athleteId`: the manager, or one of that trainee's coaches. */
export async function mayManageGoals(caller: VerifiedCaller, athleteId: string): Promise<{ ok: true } | { ok: false; res: Response }> {
  if (!caller.isSuperUser && !caller.isStaff && !isAcademyManager(caller)) return { ok: false, res: err(403, 'staff_required', 'Staff access required') };
  const lookup = await loadPair(athleteId);
  if (!lookup.ok) return { ok: false, res: lookup.reason === 'not_found' ? err(404, 'not_found', 'No such athlete') : err(503, 'unavailable') };
  const own = !!caller.athleteId && lookup.pair.academyCoachIds.includes(caller.athleteId);
  if (!isAcademyManager(caller) && !own && lookup.pair.coachesUnread) return { ok: false, res: err(503, 'unavailable') };
  if (!isAcademyManager(caller) && !own) return { ok: false, res: err(403, 'not_your_trainee', 'Not your trainee') };
  if (!lookup.pair.isAcademy) return { ok: false, res: err(400, 'not_academy', 'Not an academy member') };
  return { ok: true };
}

/**
 * What was chosen for each of `athleteIds` (null = nobody chose yet), for a caller the online academy is on for, or
 * an academy manager who may choose (`academy_track_choice`), or whoever has the app's marks (`native_academy_track_marks`;
 * a coach there is told neither that nobody chose nor who is under 21: they are simply not in the answer). The whole answer null = say nothing about tracks: the
 * switches are off for them, migration 411 is not in, or the read failed (never "frontal" by guess). 'u21' = an
 * under-21 member (lib/academy/u21), who has no track to choose. The caller must already be allowed to see these athletes.
 */
export async function tracksFor(
  db: Db, caller: { athleteId: string | null; manager: boolean }, athleteIds: string[],
): Promise<Map<string, AcademyTrack | 'u21' | null> | null> {
  try {
    const me = caller.athleteId;
    if (!me || !athleteIds.length) return null;
    const on = (caller.manager && (await isFeatureEnabled(ACADEMY_TRACK_CHOICE_FEATURE, me, db)))
      || (await isFeatureEnabled(ACADEMY_ONLINE_FEATURE, me, db));
    const marksOnly = !on && (await isFeatureEnabled(ACADEMY_TRACK_MARKS_FEATURE, me, db));
    if (!on && !marksOnly) return null;
    const { data, error } = await db.from('athletes').select('id, academy_track').in('id', athleteIds);
    if (error) {
      if (!isMissingColumn(error)) console.error('academy tracks not read:', errorCode(error));
      return null;
    }
    const u21 = await u21Among(db, athleteIds);
    return new Map(((data || []) as Array<{ id: string; academy_track?: string | null }>)
      .map((r): [string, AcademyTrack | 'u21' | null] => [r.id, u21.has(r.id) ? 'u21' : chosenTrack(r.academy_track)])
      .filter(([, track]) => !marksOnly || caller.manager || (track !== null && track !== 'u21')));
  } catch (e) {
    console.error('academy tracks not read:', errorCode(e));
    return null;
  }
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

interface MeRow extends TrackRow { id: string; is_academy: boolean | null; academy_coach_id?: string | null }

/**
 * Which of these are white papers (`category`, migration 421). They have their own page, switch and readers
 * (lib/pro/white-papers.ts), so they are not also a line without a file here. Before 421: none.
 */
async function whitePapersAmong(db: Db, rows: ContentRow[]): Promise<Set<string>> {
  const ids = rows.filter((r) => r.kind === 'content').map((r) => String(r.id));
  if (!ids.length) return new Set();
  const { data, error } = await db.from('content_items').select('id').eq('category', WHITE_PAPER_CATEGORY).in('id', ids);
  if (error) {
    if (isMissingColumn(error)) return new Set();
    throw error;
  }
  return new Set(((data || []) as Array<{ id: string }>).map((r) => String(r.id)));
}

/** GET /api/academy/online/me — the AOHome the app draws. */
export async function onlineHome(db: Db, athleteId: string): Promise<Response> {
  let me: MeRow | null = null;
  // `academy_track_from_form`: the same rule as auth/me. Not known stays "frontal" here: the answer has no third word.
  const byForm = await trackFromFormOn(db);
  const full = await db.from('athletes').select(`id, is_academy, academy_track, academy_coach_id${byForm ? `, ${TRACK_RULE_COLS}` : ''}`)
    .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<MeRow>();
  if (full.error && isMissingColumn(full.error)) {
    // Before 411 there is no track column: everyone is frontal.
    const fb = await db.from('athletes').select('id, is_academy, academy_coach_id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<MeRow>();
    if (fb.error) throw fb.error;
    me = fb.data ?? null;
  } else if (full.error) {
    throw full.error;
  } else {
    me = full.data ?? null;
  }
  if (!me || !me.is_academy) return err(403, 'not_academy', 'Not an academy member');

  const today = israelToday();
  const [coachIds, seasonRes, contentRes, goals] = await Promise.all([
    coachIdsOf(db, athleteId, me.academy_coach_id ?? null).catch(() => [] as string[]),
    db.from('app_settings').select('value').eq('key', ACADEMY_ONLINE_SEASON_KEY).maybeSingle<{ value: string | null }>(),
    db.from('content_items').select('id, kind, title, body, date, start_time, link, audience, event_id, created_at')
      .in('audience', ['academy', 'club']).order('created_at', { ascending: false }).limit(100),
    readGoals(db, athleteId),
  ]);
  let coach: { name: string } | null = null;
  if (coachIds[0]) {
    const { data } = await db.from('athletes').select('id, name').eq('id', coachIds[0]).maybeSingle<{ id: string; name: string | null }>();
    if (data?.name) coach = { name: data.name };
  }
  // content_items before 407 → no content; any other error is real.
  if (contentRes.error && !isMissingTable(contentRes.error)) throw contentRes.error;
  const rows = (contentRes.data || []) as ContentRow[];
  const papers = await whitePapersAmong(db, rows);
  const { content, events } = splitContent(rows.filter((r) => !papers.has(String(r.id))), today);
  return NextResponse.json({
    track: trackOf(byForm ? trackByRule(me) : me.academy_track),
    coach,
    season: parseSeason(seasonRes.data?.value ?? null, today),
    content,
    events,
    goals: goals ?? [],
  });
}

/**
 * The staff writes (track + season): a verified, flagged caller who is not viewing-as. `manager` = the
 * academy manager only (the track is the manager's decision, migration 411); otherwise any staff member
 * (the season row is "edited by staff only"). Everyone else is 403 `staff_required` / `manager_required`.
 */
export async function onlineStaffGate(request: Request, need: 'staff' | 'manager', features?: OnlineFeature[]): Promise<OnlineGate> {
  const g = await onlineGate(request, features);
  if (g.denied) return g;
  if (g.caller.viewingAsBy) return { denied: err(403, 'view_as', 'Read-only while viewing as someone else') };
  const c = g.caller;
  if (!c.isSuperUser && !c.isStaff && !isAcademyManager(c)) return { denied: err(403, 'staff_required', 'Staff access required') };
  if (need === 'manager' && !isAcademyManager(c)) return { denied: err(403, 'manager_required', 'Academy manager only') };
  return g;
}
