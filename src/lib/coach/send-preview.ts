import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { isAcademyOnly } from '@/lib/plans/scope';
import { packMembers } from '@/lib/packs/server';
import { mayEditDaySession } from '@/lib/day-session/model';
import { readDaySession } from '@/lib/day-session/server';
import { daySessionTargets } from '@/lib/day-session/watch';
import { keptOwnDay, type KeptOwn } from '@/lib/day-session/own-day';
import { approvedForWatch } from '@/lib/watch/approved';
import { monitorOnlyOf } from '@/lib/watch/monitor-only';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { coachesTrainee, mergeCoachLinks, TRAINEE_COACHES_TABLE } from '@/lib/academy/trainee-coaches';
import { loadThresholdSources, loadTrainees, loadTraineeWeeks } from '@/lib/academy/book-server';
import { decideRecipients, hasWorkoutOn, sendCandidates } from '@/lib/academy/day-send';

/**
 * "N people, M with a watch, K without Garmin", before a workout is sent (item 141b). Reads only.
 *
 * Two sends stand behind the one picker, and each person is counted by the send they would get, through
 * the function that send picks its people with:
 *
 *   club     PUT day-session + POST day-session/watch   `daySessionTargets`
 *            a watch or nothing: without one there is nobody to write to
 *   academy  POST academy/day-plan                      `sendCandidates` + `decideRecipients`
 *            the day is saved in the app with or without a watch, and somebody who already has a workout
 *            that day, or has no pace to run it at, is skipped
 *
 * A pack and somebody outside the academy are club; a trainee and a level are academy; everyone is both,
 * the academy half being the trainees with no pack.
 *
 * `sendTo` is who to post, and the sends cut a long list without a word: day-plan at 30, day-session/watch
 * at 300. The screen posts in groups of that size. The first of each day-plan group is its primary trainee,
 * whose day is replaced and not skipped if a workout got there after this answer.
 *
 * A read that failed throws. The sends themselves go on with whoever they could read, which is right for
 * a send and wrong for a number: "0 people" and "could not check" are different answers.
 */

type Db = ReturnType<typeof createServerClient>;

export const PREVIEW_KINDS = ['person', 'pack', 'level', 'everyone'] as const;
export type PreviewKind = (typeof PREVIEW_KINDS)[number];

export type NothingReason = 'no_watch' | 'not_approved' | 'has_workout' | 'no_test' | 'monitor_only';
type Via = 'club' | 'academy';

export interface SendPreview {
  kind: PreviewKind;
  id: string | null;
  name: string | null;
  date: string;
  /** Everybody the target holds: withWatch + withoutGarmin + notApproved + hasWorkout + noTest. */
  people: number;
  withWatch: number;
  /** No watch: a club send skips them, an academy one saves the day in their app. */
  withoutGarmin: number;
  notApproved: number;
  /** Of `withoutGarmin` too, which the installed apps count: marked "monitoring only", so nothing goes to their watch. Absent: nobody. */
  monitorOnly?: number;
  hasWorkout: number;
  noTest: number;
  /** Trainees of other coaches in this target. Not in `people`, not sent to, not named. */
  notYours: number;
  sendTo: { club: string[]; academy: string[] };
  /**
   * `replaces`: the one trainee picked already has a workout that day, and the send replaces it.
   * `restDay`: their coach wrote a rest day there. The send does not count it as taken, and it goes.
   */
  gets: Array<{ athleteId: string; name: string; via: Via; watch: 'garmin' | 'apple' | null; replaces?: true; restDay?: true; monitorOnly?: true }>;
  nothing: Array<{ athleteId: string; name: string; via: Via; reason: NothingReason }>;
  /**
   * Of the club half of `gets`, still counted there: whose day their own coach filled, so the club send leaves their
   * watch as it is. The field the send answers with, from the same function. Absent: nobody. Null: could not be checked.
   */
  keptOwn?: KeptOwn | null;
  /** The club's session that date, which a club send writes to the watches. Null: none, or no club send here. Without steps
   *  the send refuses it. */
  daySession: { title: string; published: boolean; hasSteps: boolean } | null;
}

export type PreviewRefusal = { refused: 'forbidden' | 'not_your_trainee' | 'not_found' | 'not_set_up' };

export interface PreviewCaller {
  athleteId: string | null;
  isSuperUser: boolean;
  role?: string | null;
  roles?: string[];
}

interface Row {
  id: string; name: string | null; is_academy: boolean | null; group_id: string | null;
  academy_coach_id: string | null; academy_band_id: string | null; is_test_account?: boolean | null;
}

const COLS = 'id, name, is_academy, group_id, academy_coach_id, academy_band_id';

/** The club's active members. The club's test accounts are marked, for "everyone" to leave out. */
async function activeMembers(db: Db): Promise<Row[]> {
  const read = (cols: string) => fetchAllRows<Row>((from, to) => db.from('athletes').select(cols)
    .eq('coach_id', COACH_ID).eq('status', 'active').order('id').range(from, to) as never);
  try {
    return await read(`${COLS}, is_test_account`);
  } catch (err) {
    if (!isMissingColumn(err, 'is_test_account')) throw err;
    return read(COLS);
  }
}

/** Of these trainees, the ones the caller may plan for: requireTraineeAccess's rule, over a list. */
async function mineOf(db: Db, caller: PreviewCaller, trainees: Row[]): Promise<Row[]> {
  if (isAcademyManager(caller)) return trainees;
  if (!caller.athleteId || !trainees.length) return [];
  const { data, error } = await db.from(TRAINEE_COACHES_TABLE).select('athlete_id, coach_id').eq('coach_id', caller.athleteId);
  if (error && !isMissingTable(error)) throw error;
  const coaches = mergeCoachLinks(trainees, (error ? null : data) as Array<{ athlete_id: string; coach_id: string }> | null);
  return trainees.filter((t) => coachesTrainee(coaches, t.id, caller.athleteId));
}

type Part = Pick<SendPreview, 'gets' | 'nothing' | 'keptOwn'>;

async function clubPart(db: Db, ids: string[], date: string): Promise<Part> {
  if (!ids.length) return { gets: [], nothing: [] };
  const { athletes, left } = await daySessionTargets(db, ids, { orThrow: true, date });
  const keptOwn = await keptOwnDay(db, athletes, date);
  return {
    ...(keptOwn?.length === 0 ? {} : { keptOwn }),
    gets: athletes.map((a) => ({ athleteId: a.id, name: a.name || '', via: 'club', watch: a.garmin_auth ? 'garmin' : 'apple' })),
    nothing: left.map((a) => ({ athleteId: a.id, name: a.name, via: 'club', reason: a.reason === 'own_week' ? 'has_workout' : a.reason })),
  };
}

async function academyPart(db: Db, people: Row[], date: string, primaryId: string | null): Promise<Part> {
  const out: Part = { gets: [], nothing: [] };
  if (!people.length) return out;
  const ids = people.map((p) => p.id);
  const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
  const [trainees, thresholds, weeks, approved, marked] = await Promise.all([
    loadTrainees(db, ids, { orThrow: true }),
    loadThresholdSources(db, ids, { orThrow: true }),
    loadTraineeWeeks(db, ids, planWeekStartOf(date), { orThrow: true, skipTakenBack: true }),
    approvedForWatch(db, ids, { orThrow: true }),
    monitorOnlyOf(db, ids),
  ]);
  // Before the academy's columns exist loadTrainees answers with nobody, which would only make the number small.
  if (trainees.length !== ids.length) throw new Error(`read ${trainees.length} of ${ids.length} trainees`);
  const byId = new Map(trainees.map((t) => [t.id, t]));
  for (const d of decideRecipients(sendCandidates({ ids, primaryId, trainees: byId, thresholds, weeks, dayOfWeek }))) {
    const who = { athleteId: d.id, name: byId.get(d.id)?.name ?? '', via: 'academy' as const };
    // Somebody not let in yet is not a trainee, whatever the row says (allAcademyTraineeIds).
    if (!approved.has(d.id)) out.nothing.push({ ...who, reason: 'not_approved' });
    else if (d.action === 'send') {
      const week = weeks[d.id]?.workouts ?? [];
      const replaces = hasWorkoutOn(week, dayOfWeek);
      const restDay = !replaces && week.some((w) => w?.dayOfWeek === dayOfWeek);
      out.gets.push({ ...who, watch: byId.get(d.id)?.hasGarmin && !marked.has(d.id) ? 'garmin' : null, ...(marked.has(d.id) ? { monitorOnly: true as const } : {}), ...(replaces ? { replaces: true as const } : {}), ...(restDay ? { restDay: true as const } : {}) });
    } else if (d.reason !== 'not-academy') out.nothing.push({ ...who, reason: d.reason === 'no-test' ? 'no_test' : 'has_workout' });
  }
  return out;
}

export async function sendPreview(
  db: Db, caller: PreviewCaller, target: { kind: PreviewKind; id: string | null; date: string },
): Promise<SendPreview | PreviewRefusal> {
  const { kind, id, date } = target;
  const club = mayEditDaySession(caller);
  let name: string | null = null;
  let clubIds: string[] = [];
  let trainees: Row[] = [];
  let notYours = 0;

  if (kind === 'person') {
    const { data, error } = await db.from('athletes').select(COLS).eq('id', id).eq('coach_id', COACH_ID).eq('status', 'active').maybeSingle();
    if (error) throw error;
    const row = data as unknown as Row | null;
    if (!row) return { refused: 'not_found' };
    name = row.name;
    if (row.is_academy) {
      trainees = await mineOf(db, caller, [row]);
      if (!trainees.length) return { refused: 'not_your_trainee' };
    } else {
      if (!club) return { refused: 'forbidden' };
      clubIds = [row.id];
    }
  } else if (kind === 'pack') {
    if (!club) return { refused: 'forbidden' };
    const { data, error } = await db.from('groups').select('id, name').eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
    if (error) throw error;
    if (!data) return { refused: 'not_found' };
    name = (data as { name: string | null }).name;
    clubIds = (await packMembers(db as never, id!)).map((m) => m.athleteId);
  } else if (kind === 'level') {
    const { data, error } = await db.from('academy_bands').select('id, name').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) return { refused: 'not_found' };
    name = (data as { name: string | null }).name;
    const all = (await activeMembers(db)).filter((r) => r.is_academy && r.academy_band_id === id);
    trainees = await mineOf(db, caller, all);
    notYours = all.length - trainees.length;
  } else {
    if (!club) return { refused: 'forbidden' };
    const all = (await activeMembers(db)).filter((r) => r.is_test_account !== true);
    clubIds = all.filter((r) => !isAcademyOnly(r)).map((r) => r.id);
    const academyOnly = all.filter(isAcademyOnly);
    trainees = await mineOf(db, caller, academyOnly);
    notYours = academyOnly.length - trainees.length;
  }

  let daySession: SendPreview['daySession'] = null;
  if (kind === 'pack' || kind === 'everyone' || clubIds.length) {
    const day = await readDaySession(date);
    if (!day.setup) return { refused: 'not_set_up' };
    daySession = day.session ? { title: day.session.title ?? '', published: !!day.session.publishedAt, hasSteps: day.session.steps.length > 0 } : null;
  }

  const parts = await Promise.all([clubPart(db, clubIds, date), academyPart(db, trainees, date, kind === 'person' ? id : null)]);
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'he');
  const gets = parts.flatMap((p) => p.gets).sort(byName);
  const nothing = parts.flatMap((p) => p.nothing).sort(byName);
  const why = (reason: NothingReason) => nothing.filter((p) => p.reason === reason).length;
  const withWatch = gets.filter((p) => p.watch).length;
  const monitorOnly = why('monitor_only') + gets.filter((p) => p.monitorOnly).length;
  return {
    kind, id, name, date,
    people: gets.length + nothing.length,
    withWatch,
    withoutGarmin: gets.length - withWatch + why('no_watch') + why('monitor_only'),
    notApproved: why('not_approved'),
    ...(monitorOnly ? { monitorOnly } : {}),
    hasWorkout: why('has_workout'),
    noTest: why('no_test'),
    notYours,
    sendTo: {
      club: gets.filter((p) => p.via === 'club').map((p) => p.athleteId),
      academy: gets.filter((p) => p.via === 'academy').map((p) => p.athleteId),
    },
    gets,
    nothing,
    ...(parts[0].keptOwn === undefined ? {} : { keptOwn: parts[0].keptOwn }),
    daySession,
  };
}

/** A day that has passed is on nobody's watch: there is nothing to preview. */
export const isPastDay = (date: string) => date < israelToday();
