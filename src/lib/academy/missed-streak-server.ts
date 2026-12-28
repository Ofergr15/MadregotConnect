// The reads and the push of "missed in a row" (rules: ./missed-streak.ts). Server-only.
//
// A read that failed is never "missed": every read here throws, the board then says the part was not loaded, and the push
// sends nothing.

import type { createServerClient } from '@/lib/supabase/server';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { settled } from '@/lib/athletes/away';
import { readAway } from '@/lib/athletes/away-server';
import { heldRoles, STAFF_HOLDING_ROLES } from '@/lib/auth/roles';
import { backOn } from '@/lib/coach/attention';
import { featureKnown, featureOnForAnyone } from '@/lib/features/server';
import type { TickLedger } from '@/lib/cron/tick-ledger';
import { missedStreakCopy } from '@/lib/notifications/copy';
import { notifyAthlete } from '@/lib/push';
import { loadNoClubWeek, type NoClubWeek } from '@/lib/plans/club-week';
import { noClubWeekIds } from '@/lib/plans/scope-server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { activityLocalDateStr, addDaysToDateStr, israelNow, israelToday, planWeekStartOf } from '@/lib/utils';
import { loadAppleAthleteIds } from '@/lib/watch/providers/apple';
import { youthAthleteIds } from '@/lib/youth/world';
import { errorCode } from '@/lib/errors/swallowed';
import { allAcademyTraineeIds } from './book-server';
import { coverersByTrainee } from './coach-cover-server';
import { academyThreadUrl, academyTraineeUrl } from './deep-links';
import { loadGoals } from './goal-server';
import {
  alreadyTold, countStreak, dataSince, isRequiredRun, PUSH_LAST_MISS_DAYS, STREAK_TAG, STREAK_WEEKS, streakTag, toldDays,
  type DataKnown, type NoData, type PlannedRun, type SyncRow,
} from './missed-streak';
import { computeAcademyWeekAdherence } from './report';
import { readAcademySettings } from './settings-server';
import { coachesOf, coachIdsByTrainee } from './trainee-coaches';

type Db = ReturnType<typeof createServerClient>;

export const MISSED_STREAK_FEATURE = 'academy_missed_streak' as const;
export const MISSED_STREAK_KIND = 'academy_missed_streak';
/** The hour of the day's one message, Israel. */
export const MISSED_STREAK_HOUR = 10;
const CHUNK = 100;

export interface MissedPerson {
  athleteId: string;
  name: string;
  count: number;
  first: string;
  last: string;
  /** null: no run in the four weeks. */
  lastRun: string | null;
  lastSyncAt: string;
}
export type NoDataPerson = { athleteId: string; name: string } & NoData;

export interface MissedStreaks {
  /** Whoever missed one or more, and we know it. */
  people: Array<MissedPerson & { since: string | null }>;
  /** `threshold` or more with no run on record, and no way to know: apart, and in no count. */
  noData: NoDataPerson[];
}

/** Every row of `ids`, in chunks and pages. */
async function rowsOf<T>(ids: string[], page: (chunk: string[], from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    out.push(...await fetchAllRows<T>((from, to) => page(chunk, from, to) as PromiseLike<{ data: T[] | null; error: unknown }>));
  }
  return out;
}

/**
 * Whose week the club's is not, by the rule of the trainee's own week and of the board (`noClubWeekIds`: in the academy with no
 * pack), and by the same rule on the pack they had when that week began: whoever joined a pack today did not miss its last
 * three weeks. null = not read: the club's week then says nothing of anybody.
 */
async function clubWeekNotTheirs(db: Db, ids: string[], weeks: string[]): Promise<NoClubWeek | null> {
  try {
    const [now, then] = await Promise.all([noClubWeekIds(db, ids), loadNoClubWeek(db, ids, { everyWeek: true, weeks })]);
    return (id, week) => now.has(id) || then(id, week);
  } catch (err) {
    console.error('[missed-streak] whose the club week is was not read:', errorCode(err));
    return null;
  }
}

/** THROWS on any read that failed, but one: `clubWeekNotTheirs`. Nobody under 21, nobody injured and nobody on a break is in the answer. */
export async function loadMissedStreaks(db: Db, athleteIds: string[], today: string, threshold: number): Promise<MissedStreaks> {
  const none: MissedStreaks = { people: [], noData: [] };
  if (!athleteIds.length) return none;
  const [youth, awayRows] = await Promise.all([youthAthleteIds(db as never), readAway(db, athleteIds)]);
  if (youth.failed) throw new Error('who is under 21 was not read');
  if (!awayRows) throw new Error('who is out was not read');
  const away = new Map(awayRows.map((a) => [a.id, settled(a, today)]));
  const ids = athleteIds.filter((id) => !youth.ids.has(id) && (away.get(id)?.availability ?? 'active') === 'active');
  if (!ids.length) return none;

  const thisWeek = planWeekStartOf(today);
  const from = addDaysToDateStr(thisWeek, -7 * (STREAK_WEEKS - 1));
  const weeks = Array.from({ length: STREAK_WEEKS }, (_, i) => addDaysToDateStr(from, 7 * i));
  const notTheirs = await clubWeekNotTheirs(db, ids, weeks);
  const [reports, runDays, goals, races, syncs] = await Promise.all([
    Promise.all(weeks.map((weekStart) => computeAcademyWeekAdherence({ weekStart, onlyAthleteIds: ids, only: isRequiredRun, notByClub: notTheirs ?? (() => false) }))),
    readRunDays(db, ids, from),
    loadGoals(db as never, ids),
    readRaceDays(db, ids),
    readSyncs(db, ids),
  ]);
  // A race that moved in the club's calendar excuses another week than the one written on the goal.
  if ([...goals.goals.values()].some((g) => g.dayUnread)) throw new Error('the day of a race was not read');

  const names = new Map<string, string>();
  const planned = new Map<string, PlannedRun[]>();
  /** Of those, the ones of the club's week, when it was not read whose it is. */
  const doubtful = new Set<PlannedRun>();
  for (const report of reports) {
    for (const a of report.athletes) {
      names.set(a.athleteId, a.name);
      const list = planned.get(a.athleteId) ?? [];
      for (const w of a.week.workouts) {
        if (w.planned.optional || w.planned.restRow) continue;
        const run: PlannedRun = { date: w.date, completed: w.completed || !!w.notJudged };
        list.push(run);
        if (!notTheirs && a.byClub) doubtful.add(run);
      }
      planned.set(a.athleteId, list);
    }
  }

  const counted = ids.filter((id) => names.has(id)).map((id) => {
    const row = away.get(id);
    const since = row ? backOn(row) : null;
    const goalDay = goals.goals.get(id)?.goal.targetRaceDate ?? null;
    const raceDays = [...(goalDay ? [goalDay.slice(0, 10)] : []), ...(races.get(id) ?? [])];
    const count = (list: PlannedRun[]) => countStreak({ today, planned: list, runDays: runDays.get(id) ?? [], since, races: raceDays });
    const streak = count(planned.get(id) ?? []);
    const unsure = doubtful.size > 0 && count((planned.get(id) ?? []).filter((p) => !doubtful.has(p))).count !== streak.count;
    return { id, since, streak, unsure };
  }).filter((c) => c.streak.count > 0);
  if (!counted.length) return none;

  const apple = await appleIds(db, counted.map((c) => c.id));
  const out: MissedStreaks = { people: [], noData: [] };
  for (const { id, since, streak, unsure } of counted) {
    const person = { athleteId: id, name: names.get(id) ?? '' };
    const data: DataKnown = unsure ? { known: false, why: { kind: 'unknown' } } : dataSince(syncs.get(id), apple.has(id), streak.last!);
    if (data.known) out.people.push({ ...person, count: streak.count, first: streak.first!, last: streak.last!, lastRun: streak.lastRun, lastSyncAt: data.lastSyncAt, since });
    else if (streak.count >= threshold) out.noData.push({ ...person, ...data.why });
  }
  out.people.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'he'));
  out.noData.sort((a, b) => a.name.localeCompare(b.name, 'he'));
  return out;
}

/** The local days of every run since `from`. */
export async function readRunDays(db: Db, ids: string[], from: string): Promise<Map<string, string[]>> {
  const runs = await rowsOf<{ athlete_id: string; start_time: string }>(ids, (chunk, a, b) => db.from('athlete_activities')
    .select('athlete_id, start_time').or(RUNS_ONLY_OR).in('athlete_id', chunk)
    .gte('start_time', `${addDaysToDateStr(from, -1)}T00:00:00Z`).order('id').range(a, b));
  const out = new Map<string, string[]>();
  for (const r of runs) {
    const day = activityLocalDateStr(r.start_time);
    if (day >= from) out.set(r.athlete_id, [...(out.get(r.athlete_id) ?? []), day]);
  }
  return out;
}

/** The race days each of them wrote. */
export async function readRaceDays(db: Db, ids: string[]): Promise<Map<string, string[]>> {
  const rows = await rowsOf<{ athlete_id: string; race_date: string | null }>(ids, (chunk, a, b) => db.from('athlete_races')
    .select('athlete_id, race_date').in('athlete_id', chunk).order('id').range(a, b))
    .catch((err: unknown) => { if (isSchemaMissing(err)) return []; throw err; });
  const out = new Map<string, string[]>();
  for (const r of rows) if (r.race_date) out.set(r.athlete_id, [...(out.get(r.athlete_id) ?? []), r.race_date.slice(0, 10)]);
  return out;
}

export async function readSyncs(db: Db, ids: string[]): Promise<Map<string, SyncRow>> {
  const read = (cols: string) => rowsOf<SyncRow & { id: string }>(ids, (chunk, a, b) => db.from('athletes').select(cols).in('id', chunk).order('id').range(a, b));
  const rows = await read('id, has_garmin, has_strava, garmin_last_sync_at, strava_last_sync_at')
    // Before the stamps existed nobody's time is known: then nobody is counted.
    .catch((err: unknown) => { if (isMissingColumn(err)) return read('id, has_garmin, has_strava'); throw err; });
  return new Map(rows.map((r) => [r.id, r]));
}

export async function appleIds(db: Db, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    for (const id of await loadAppleAthleteIds(db as never, ids.slice(i, i + CHUNK), { orThrow: true })) out.add(id);
  }
  return out;
}

// ── What a screen gets ───────────────────────────────────────────────────────

export interface MissedAnswer {
  /** The setting's number: from here somebody is on the list. */
  threshold: number;
  people: MissedPerson[];
  noData: NoDataPerson[];
}

/** For the screens: the list from the threshold on, and everybody's count from two (their own row's line). */
export async function missedForScreen(db: Db, athleteIds: string[], today: string): Promise<MissedAnswer & { counts: Map<string, number> }> {
  const { missedStreak } = await readAcademySettings();
  const { people, noData } = await loadMissedStreaks(db, athleteIds, today, missedStreak.count);
  return {
    threshold: missedStreak.count,
    people: people.filter((p) => p.count >= missedStreak.count).map(({ since: _since, ...p }) => p),
    noData,
    counts: new Map(people.map((p) => [p.athleteId, p.count])),
  };
}

// ── The push ─────────────────────────────────────────────────────────────────

export type Ledger = Pick<TickLedger, 'already' | 'claimFired' | 'releaseFired' | 'markFired'>;

/** Of these, who is still staff and in the club: a link to a coach who left is not a coach to tell. */
export async function activeStaff(db: Db, ids: string[]): Promise<Set<string>> {
  const rows = await rowsOf<{ id: string; role: string | null; extra_roles?: unknown; status: string | null }>(ids, (chunk, a, b) => db.from('athletes')
    .select('id, role, extra_roles, status').in('id', chunk).order('id').range(a, b));
  return new Set(rows.filter((r) => (r.status ?? 'active') === 'active' && heldRoles(r.role, r.extra_roles).some((x) => STAFF_HOLDING_ROLES.includes(x))).map((r) => r.id));
}

/**
 * The tick's step in the 10:00 hour: one message a day to a trainee's OWN academy coaches, and to nobody else. No names
 * in it. Each streak is told once.
 *
 * Two switches, both off at first, and with either off nothing is read past them and nothing is sent: the setting
 * `missedStreak.on` (the academy's managers), and `academy_missed_streak` for that coach.
 *
 * The day's row is held while it runs. Something not read, or a coach who was not told: it is given back and the next run
 * of the hour tries again, for those who heard nothing yet.
 */
export async function runMissedStreakPush(db: Db, now: Date, ledger: Ledger): Promise<number> {
  if (israelNow(now).hour !== MISSED_STREAK_HOUR) return 0;
  const { missedStreak } = await readAcademySettings();
  if (missedStreak.on !== true) return 0;
  if ((await featureOnForAnyone(MISSED_STREAK_FEATURE, db)) !== true) return 0;
  const today = israelToday(now);
  const dayTag = `missed-streak-day:${today}`;
  // The day first: the four weeks are read once, not at every tick of the hour.
  // Not known whether it went out (null): the next run asks again.
  if ((await ledger.already(dayTag)) !== false || !(await ledger.claimFired(dayTag))) return 0;
  let done: { sent: number; again: boolean };
  try {
    done = await tellCoaches(db, today, missedStreak.count, ledger);
  } catch (err) {
    await ledger.releaseFired(dayTag);
    throw err;
  }
  if (done.again) await ledger.releaseFired(dayTag);
  else await ledger.markFired(dayTag, done.sent);
  return done.sent;
}

/** `again`: a coach who should have been told was not. Whoever was told is on record, and is not told twice in a day. */
async function tellCoaches(db: Db, today: string, threshold: number, ledger: Ledger): Promise<{ sent: number; again: boolean }> {
  const ids = await allAcademyTraineeIds(db as never);
  const { people } = await loadMissedStreaks(db, ids, today, threshold);
  const oldest = addDaysToDateStr(today, -PUSH_LAST_MISS_DAYS);
  const due = people.filter((p) => p.count >= threshold && p.last >= oldest);
  if (!due.length) return { sent: 0, again: false };

  const paired = await coachIdsByTrainee(db as never, due.map((p) => p.athleteId), undefined, { orThrow: true });
  const covering = await coverersByTrainee(db as never, paired, (id) => due.find((p) => p.athleteId === id)?.last);
  const coaches = new Map([...paired].map(([id, own]) => [id, [...own, ...(covering.get(id)?.keys() ?? [])]]));
  const staff = await activeStaff(db, [...new Set(due.flatMap((p) => coachesOf(coaches, p.athleteId)))]);
  const told = toldDays((await fetchAllRows<{ url: string }>((a, b) => db.from('scheduled_notifications').select('url')
    .eq('kind', 'training_before').eq('status', 'sent').like('url', `#ledger:${STREAK_TAG}%`).order('id').range(a, b))).map((r) => r.url));

  const toldToday = new Set([...told].filter(([, day]) => day === today).map(([key]) => key.split(':')[0]));

  let sent = 0;
  let again = false;
  for (const coachId of staff) {
    if (toldToday.has(coachId)) continue; // by an earlier run of this hour
    const fresh = due.filter((p) => p.athleteId !== coachId && coachesOf(coaches, p.athleteId).includes(coachId)
      && !alreadyTold(told.get(`${coachId}:${p.athleteId}`), p));
    if (!fresh.length) continue;
    const on = await featureKnown(MISSED_STREAK_FEATURE, coachId, db);
    if (on === null) again = true; // not read is not "off": the next run of the hour asks again
    if (!on) continue;
    // Written before the push: one that was not written is not in the message, and is asked again tomorrow.
    const added: typeof fresh = [];
    const tags: string[] = [];
    for (const p of fresh) {
      const tag = streakTag(coachId, p.athleteId, p.first, today);
      if (await ledger.claimFired(tag)) { added.push(p); tags.push(tag); }
    }
    if (!added.length) { again = true; continue; }
    let reached = false;
    // A count and no name. With one of their own in it, or for whoever reads everybody anyway, the row is not of the cover.
    const days = added.map((p) => covering.get(p.athleteId)?.get(coachId));
    const closed = days.some((d) => typeof d === 'string');
    const coverTo = days.every((d) => typeof d === 'string') ? [...days].sort().pop() : undefined;
    try {
      const r = await notifyAthlete({
        athleteId: coachId,
        kind: MISSED_STREAK_KIND,
        actorAthleteId: null,
        ...(coverTo ? { coverTo } : {}),
        copy: (locale) => missedStreakCopy(locale, { threshold, added: added.length }),
        // The trainee's page and "today" are closed to whoever only covers: the conversations are open.
        url: closed
          ? academyThreadUrl({ recipientIsStaff: true, traineeId: added.length === 1 ? added[0].athleteId : null })
          : added.length === 1 ? academyTraineeUrl(added[0].athleteId) : '/dashboard/academy?tab=today',
        tag: 'academy-missed-streak',
        category: 'management',
      });
      // No device took it and no inbox row was written. One that may have arrived is not sent again.
      reached = !(r.lost && r.delivered === 0 && !r.unsure);
    } catch (err) {
      // notifyAthlete throws only before the push: nobody was told.
      console.error('[missed-streak] push failed:', errorCode(err));
    }
    if (!reached) {
      for (const t of tags) await ledger.releaseFired(t);
      again = true;
      continue;
    }
    for (const t of tags) await ledger.markFired(t, 1); // finished, or the tick would report them as cut
    sent += 1;
  }
  return { sent, again };
}
