// ── Pack loaders (b23) ──────────────────────────────────────────────────────
//
// A pack is a `groups` row. Members are the active athletes whose group_id is it. Every read
// here is narrow on purpose: these feed leader screens, and a leader is a runner (see
// leader-safe.ts) — no activity column beyond start time and distance is ever selected.

import { firstPublishedAt } from '@/lib/plans/first-published';
import type { SupabaseClient } from '@supabase/supabase-js';
import { newestMarks, coachDays, packDay, type NewestMarks } from '@/lib/attendance/newest-mark';
import { addDaysToDateStr, israelToday, planWeekStartOf, resolveGroup } from '@/lib/utils';
import { loadPackLane, packWorkouts, PackLaneUnknownError } from '@/lib/groups/pack-lane';
import { bothNames } from '@/lib/plans/day-names';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { errorCode } from '@/lib/errors/swallowed';
import { secondsOfPack } from '@/lib/day-session/second';
import { autoMarks, buildRows, parseTimeOfDay, type AttendanceRow, type StoredMark } from './attendance';

type Db = SupabaseClient;
/** Before any practice. */
const EPOCH = '2000-01-01';

export interface PackMember { athleteId: string; name: string; avatarUrl: string | null; lastSeenAt: string | null }
export interface PackSession { date: string; title: string; place: string | null; time: string | null; startMin: number | null; paceText: string | null }

/** Null = no such pack. A failed read throws. */
export async function loadPack(db: Db, packId: string): Promise<{ id: string; name: string; groupIndex: number } | null> {
  const { data, error } = await db.from('groups').select('id, name').eq('id', packId).maybeSingle();
  if (error && error.code !== '22P02') throw error; // 22P02: not a uuid, so no such pack
  if (!data) return null;
  const idx = resolveGroup(data.name).index; // for display; which week is the pack's: lib/groups/pack-lane.ts
  return { id: data.id, name: data.name, groupIndex: idx >= 0 ? idx + 1 : 0 };
}

/**
 * The pack's active members. Pass `viewer` on every member-facing read (a pack leader is a runner):
 * the list then goes through the one visibility gate, so a leader never sees a U21 youth, a test
 * account or a pending runner (Y6). Without `viewer` (staff, cron, counts) it is the full list.
 */
export async function packMembers(db: Db, packId: string, viewer?: { athleteId?: string | null; isStaff?: boolean }): Promise<PackMember[]> {
  const [{ data, error }, vis] = await Promise.all([
    db.from('athletes').select('id, name, avatar_url, last_seen_at, status').eq('group_id', packId),
    viewer ? callerVisibility(db, viewer) : Promise.resolve(null),
  ]);
  if (error) throw new Error(error.message);
  return ((data || []) as Array<{ id: string; name: string | null; avatar_url: string | null; last_seen_at: string | null; status: string | null }>)
    .filter((a) => (a.status ?? 'active') === 'active')
    .filter((a) => !vis || a.id === viewer?.athleteId || vis.sees(a.id))
    .map((a) => ({ athleteId: a.id, name: a.name || '', avatarUrl: a.avatar_url, lastSeenAt: a.last_seen_at }))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));
}

export async function packLeaderIds(db: Db, packId: string, opts: { strict?: boolean } = {}): Promise<string[]> {
  const { data, error } = await db.from('pack_leaders').select('athlete_id').eq('pack_id', packId);
  if (error) {
    // No pack_leaders table (migration 215 not pasted) = no leaders, a complete answer. Anything
    // else under strict is unknown, and a membership diff must not read it as "nobody".
    if (opts.strict && !isSchemaMissing(error)) throw new Error(`pack_leaders read failed: ${error.message}`);
    return [];
  }
  return ((data || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id);
}

const fmtPace = (sec: unknown) =>
  // Whole seconds first, then split — rounding only the remainder printed 299.6 s as "4:60".
  typeof sec === 'number' && sec > 0 ? `${Math.floor(Math.round(sec) / 60)}:${String(Math.round(sec) % 60).padStart(2, '0')}` : null;

/**
 * The pack's session on a date: the coach's one-day session (day_sessions, migration 150) when
 * published, else that day of the club's group plan (weekly_plans, athlete_id IS NULL, plan
 * week = Sunday), read from the pack's own list (lib/groups/pack-lane.ts; throws PackLaneUnknownError when
 * nobody can say which list that is). With `day_session_second` on, the date's second session when it is this pack's. Null = no session that day. `strict`: a failed read throws, so null is only ever "none".
 */
export async function packSession(db: Db, date: string, packId: string, opts: { strict?: boolean } = {}): Promise<PackSession | null> {
  // Not strict and not read: the date's own, as a failed read of that one is passed over below.
  const second = (await secondsOfPack(db as never, packId, date, date).catch((err) => { if (opts.strict) throw err; return new Map() as never; })).get(date);
  // Both that day: the practice that is announced and registered stays the date's own.
  if (second && !second.also) return { date, title: second.title, place: second.place, time: second.startTime, startMin: parseTimeOfDay(second.startTime), paceText: null };
  const { data: day, error: dayError } = await db.from('day_sessions')
    .select('session_date, start_time, place, title, pack_paces, published_at')
    .eq('session_date', date).maybeSingle();
  if (opts.strict && dayError && !isSchemaMissing(dayError)) throw dayError;
  if (day?.published_at) {
    const startMin = parseTimeOfDay(day.start_time);
    const paces = Array.isArray(day.pack_paces) ? day.pack_paces : [];
    // The pace is an extra line: without being sure whose it is, the practice stands without it.
    const found = paces.length ? await loadPackLane(db, packId).catch(() => null) : null;
    return {
      date, title: day.title || '', place: day.place ?? null,
      time: startMin == null ? null : String(day.start_time).slice(0, 5), startMin,
      paceText: found?.byGoal ? fmtPace(paces[found.lane - 1]) : null,
    };
  }
  const weekStart = planWeekStartOf(date);
  const { data: plans, error: plansError } = await db.from('weekly_plans')
    .select('parsed_workouts, created_at')
    .is('athlete_id', null).eq('week_start_date', weekStart).in('status', [...PLAN_STATUSES])   // a draft is not the plan
    .order('created_at', { ascending: false }).limit(1);
  if (opts.strict && plansError) throw plansError;
  const plan = plans?.[0];
  if (!plan) return null;
  const dow = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${weekStart}T00:00:00Z`)) / 86_400_000);
  const ofDay = (await packWorkouts(db, plan.parsed_workouts, packId))?.filter((x) => x.dayOfWeek === dow) ?? [];
  const w = ofDay[0];
  if (!w) return null;
  return { date, title: bothNames(ofDay, date) ?? (w.workoutName || w.name || ''), place: null, time: null, startMin: null, paceText: null };
}

/**
 * The session of a practice whose register the leader saves or saved: that there was one is known even when nobody can
 * say which week is the pack's, so the watch still counts. A failed read throws.
 */
export async function savedPractice(db: Db, date: string, packId: string): Promise<PackSession | null> {
  try {
    return await packSession(db, date, packId, { strict: true });
  } catch (err) {
    if (!(err instanceof PackLaneUnknownError)) throw err;
    return { date, title: '', place: null, time: null, startMin: null, paceText: null };
  }
}

/** When the pack's current week plan was published — for "read the plan". Null = none is out. `strict`: a failed read throws. */
export async function planPublishedAt(db: Db, date: string, opts: { strict?: boolean } = {}): Promise<string | null> {
  const { data, error } = await db.from('weekly_plans').select('id, created_at')
    .is('athlete_id', null).eq('week_start_date', planWeekStartOf(date)).in('status', [...PLAN_STATUSES])
    .order('created_at', { ascending: false }).limit(1);
  if (opts.strict && error) throw error;
  return data?.[0] ? firstPublishedAt(db, data[0], opts) : null;
}

/** A number of days, 'none' = read, and there is no run on record, null = not known because a read failed. */
export type DaysSinceRun = number | 'none' | null;

/**
 * Days since each member's last run, from athlete_activities, however long ago it was: the leader's list shows a number
 * only, so null for "not in the last 60 days" hid the very people it is for. Never a made-up number: no run on record
 * may be a watch that is not connected.
 */
export async function daysSinceRun(db: Db, ids: string[], today: string): Promise<Map<string, DaysSinceRun>> {
  const out = new Map<string, DaysSinceRun>(ids.map((id) => [id, null]));
  if (!ids.length) return out;
  const since = addDaysToDateStr(today, -60);
  // Every row of the 60 days, not the newest 1000: the whole pack's runs (twins from two
  // providers included) pass that, and a member whose last run was older than the
  // thousandth row read as "no run on record". Newest first, id as the tiebreak.
  let rows: Array<{ athlete_id: string; start_time: string }> = [];
  try {
    rows = await fetchAllRows<{ athlete_id: string; start_time: string }>((from, to) => db.from('athlete_activities')
      .select('athlete_id, start_time')
      .in('athlete_id', ids).gte('start_time', `${since}T00:00:00`)
      .order('start_time', { ascending: false }).order('id')
      .range(from, to));
  } catch (err) {
    console.error('[packs] daysSinceRun read failed:', errorCode(err));
    return out;
  }
  const daysAgo = (day: string) => Math.max(0, Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000));
  for (const r of rows) {
    if (out.get(r.athlete_id) != null) continue;
    out.set(r.athlete_id, daysAgo(r.start_time.slice(0, 10))); // UTC-shaped local: the date part IS the athlete's day
  }
  const none = ids.filter((id) => out.get(id) == null);
  if (!none.length) return out;
  // The few with no run in the window: the newest one before it, one short read each.
  const older = await Promise.all(none.map((id) => db.from('athlete_activities').select('start_time')
    .eq('athlete_id', id).lt('start_time', `${since}T00:00:00`)
    .order('start_time', { ascending: false }).limit(1).maybeSingle()));
  older.forEach(({ data, error }, i) => {
    if (error) console.error('[packs] daysSinceRun older run not read:', none[i], errorCode(error));
    else out.set(none[i], data?.start_time ? daysAgo(String(data.start_time).slice(0, 10)) : 'none');
  });
  return out;
}

/**
 * The attendance rows for one pack session, auto-marked from the watch. `strict`: a failed read throws, for a caller that keeps the count.
 * `newest`: the newest mark by hand instead of this pack's leader's only. Left out where the rows are to be stored.
 */
export async function attendanceRows(
  db: Db, packId: string, date: string, members: PackMember[], session: PackSession | null,
  opts: { strict?: boolean; newest?: NewestMarks | null } = {},
): Promise<AttendanceRow[]> {
  const ids = members.map((m) => m.athleteId);
  const [{ data: stored, error: storedError }, { data: acts, error: actsError }] = await Promise.all([
    db.from('pack_attendance').select('athlete_id, status, source, watch_note').eq('pack_id', packId).eq('session_date', date),
    ids.length && session
      ? db.from('athlete_activities').select('athlete_id, start_time, distance')
        .in('athlete_id', ids).gte('start_time', `${date}T00:00:00`).lt('start_time', `${addDaysToDateStr(date, 1)}T00:00:00`)
      : Promise.resolve({ data: [] as unknown[], error: null }),
  ]);
  if (opts.strict && (storedError || actsError)) throw storedError ?? actsError;
  const marks: StoredMark[] = ((stored || []) as Array<{ athlete_id: string; status: 'present' | 'absent'; source: 'watch' | 'leader'; watch_note: string | null }>)
    .map((s) => ({ athleteId: s.athlete_id, status: s.status, source: s.source, watchNote: s.watch_note }));
  const hand = opts.newest?.days.get(date)?.hand;
  const byHand: StoredMark[] = [...(hand ?? [])].map(([athleteId, m]) => ({
    athleteId, status: m.present ? 'present' : 'absent', source: 'leader', watchNote: marks.find((s) => s.athleteId === athleteId)?.watchNote ?? null,
  }));
  const auto = session
    ? autoMarks(date, session.startMin, ((acts || []) as Array<{ athlete_id: string; start_time: string; distance: number | null }>)
      .map((a) => ({ athleteId: a.athlete_id, startTime: a.start_time, distanceM: a.distance })))
    : new Map<string, string>();
  return buildRows(members.map(({ athleteId, name, avatarUrl }) => ({ athleteId, name, avatarUrl })), [...marks, ...byHand], auto); // the last one for a person counts
}

/**
 * The register as its page shows it. The stored marks must be read, or it throws. The watch may be missing: then the
 * marks stand alone and `watchMissing` says so, because "not marked" would read as "did not come".
 * `planRead: false`: the practice itself was not read (or nobody can say which week is the pack's), so `session: null` is not "no practice".
 */
export async function packRegister(
  db: Db, packId: string, date: string, members: PackMember[],
): Promise<{ session: PackSession | null; rows: AttendanceRow[]; watchMissing?: true; planRead?: false }> {
  let session: PackSession | null = null;
  let planRead = false;
  const newest = await newestMarks(db, date, date);
  try {
    session = await packSession(db, date, packId, { strict: true });
    planRead = true;
    return { session, rows: await attendanceRows(db, packId, date, members, session, { strict: true, newest }) };
  } catch (err) {
    const rows = await attendanceRows(db, packId, date, members, null, { strict: true, newest });
    console.error('[packs] register without the watch:', packId, date, errorCode(err));
    return { session, rows, watchMissing: true, ...(planRead ? {} : { planRead: false }) };
  }
}

/**
 * How many came on a day only the coach marked: with the watch, as the register shows it, or one correction would read as "one
 * came". null = the pack had no practice that day. A failed read throws.
 */
export async function coachDayCount(db: Db, packId: string, date: string, members: PackMember[], newest: NewestMarks): Promise<number | null> {
  const session = await savedPractice(db, date, packId);
  if (!session) return null;
  return (await attendanceRows(db, packId, date, members, session, { strict: true, newest })).filter((r) => r.status === 'present').length;
}

/** Last `n` sessions' counts, newest first, from stored rows. `members`: for the days the newest mark decides (lib/attendance/newest-mark). */
export async function attendanceHistory(db: Db, packId: string, n: number, memberCount: number, members: PackMember[] = []) {
  // Paged: `.limit(2000)` was still cut at PostgREST's 1000 rows without a word, so with
  // a full pack the oldest sessions asked for came back short — fewer present than were,
  // or missing altogether. Newest first, id as the tiebreak so pages never overlap.
  const rows = await fetchAllRows<{ session_date: string; status: string; athlete_id: string }>((from, to) => db.from('pack_attendance')
    .select('session_date, status, athlete_id')
    .eq('pack_id', packId).order('session_date', { ascending: false }).order('id')
    .range(from, to));
  const byDate = new Map<string, number>();
  for (const r of rows) {
    byDate.set(r.session_date, (byDate.get(r.session_date) ?? 0) + (r.status === 'present' ? 1 : 0));
  }
  const stored = [...byDate.entries()].slice(0, n);
  const newest = await newestMarks(db, stored.length === n ? stored[n - 1][0] : EPOCH, israelToday());
  if (!newest) return stored.map(([date, present]) => ({ date, present, total: memberCount }));
  const ids = new Set(members.map((m) => m.athleteId));
  const isMember = (id: string) => ids.has(id);
  const dates = [...new Set([...stored.map(([date]) => date), ...coachDays(newest, packId, isMember)])].sort().reverse().slice(0, n);
  const days = await Promise.all(dates.map(async (date) => {
    const old = byDate.get(date);
    // A day of the coach's that was not read is left out: what is known of it could say that almost nobody came.
    const present = old == null
      ? await coachDayCount(db, packId, date, members, newest).catch((err) => { console.error('[packs] day not read:', packId, date, errorCode(err)); return null; })
      : date < newest.since ? old
        : packDay(newest.days.get(date), rows.filter((r) => r.session_date === date), packId, isMember).filter((r) => r.status === 'present').length;
    return present == null ? [] : [{ date, present, total: memberCount }];
  }));
  return days.flat();
}

export function packChannelId(packId: string): string {
  return `academy-pack-${packId}`;
}
