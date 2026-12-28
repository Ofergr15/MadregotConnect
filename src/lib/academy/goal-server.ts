// The goal's reads and the one write (lib/academy/goal.ts is the shape). Server-only.
//
// Migration 144 (`academy_goals`) ships after this code, so every read feature-detects it: a
// missing table reads as "no stored goal" and falls back to the characterization, exactly what
// the trainee's home read before 144 existed. A write without the table answers `tableMissing`
// and the route says which migration.
//
// Any OTHER failed read throws: a goal sheet opens on what these return and saves the whole goal
// back, so "could not read" passed on as "no goal" ended with the real goal overwritten.

import { cancelledEvents, cancelledForShow } from '@/lib/events/cancelled';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn, isMissingTable, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';
import { thresholdPaceSec } from './tests';
import { readCharacterization } from './characterization';
import { goalFromCharacterization, hasGoal, readGoal, withUnsent, type Goal, type GoalField } from './goal';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const GOALS_TABLE = 'academy_goals';
const COLUMNS_144 = 'athlete_id, goal_type, target_race, target_race_date, goal_time_sec';
/** Migration 148's race fields on top. Read first; the 144 set is the fallback until it is pasted. */
const COLUMNS = `${COLUMNS_144}, event_id, distance_km, location, date_is_estimate, result_sec`;

export interface GoalRead {
  goal: Goal;
  /** Where it came from: migration 144's row, the characterization call, or nowhere. */
  source: 'goals' | 'characterization' | 'none';
  /** False before migration 144: a save cannot be stored yet. */
  stored: boolean;
  /** The goal is a club race and the calendar was not read: the day is the goal's own copy, which may be an old one. */
  dayUnread?: true;
}

/** These athletes' candidate rows and their characterization rows; null on a failed read or none. */
export interface CharacterizationRows {
  cands: Array<{ id: string; athlete_id: string }>;
  rows: Array<Record<string, unknown>>;
}

/**
 * The characterization call's answers of these athletes, raw, through their candidate rows.
 * Shared by `loadGoals`' fallback and me-reads `loadGoalCharacterization`, so the trainee's
 * home reads them once and beside the goal row, not twice after it (R16 launch path).
 */
export async function readCharacterizationRows(db: Db, athleteIds: string[], opts: { orThrow?: boolean } = {}): Promise<CharacterizationRows | null> {
  const { data: cands, error } = await db.from('academy_candidates').select('id, athlete_id').in('athlete_id', athleteIds);
  if (opts.orThrow && error && !isSchemaMissing(error)) throw error;
  if (error || !cands?.length) return null;
  const { data: rows, error: cErr } = await db
    .from('academy_characterizations')
    .select('candidate_id, goal_type, target_race, target_race_date')
    .in('candidate_id', (cands as Array<{ id: string }>).map(c => c.id));
  if (opts.orThrow && cErr && !isSchemaMissing(cErr)) throw cErr;
  if (cErr || !rows) return null;
  return { cands: cands as CharacterizationRows['cands'], rows: rows as CharacterizationRows['rows'] };
}

/**
 * The characterization goals of these athletes, through their candidate rows. `pre`: the same
 * read already started by the caller (for these athletes or more); a failure of that one is
 * the caller's to judge, and reads as none here. Without it a failed read throws.
 */
async function characterizationGoals(db: Db, athleteIds: string[], pre?: Promise<CharacterizationRows | null>): Promise<Map<string, Goal>> {
  const out = new Map<string, Goal>();
  if (!athleteIds.length) return out;
  const read = await (pre ? pre.catch(() => null) : readCharacterizationRows(db, athleteIds, { orThrow: true }));
  if (!read) return out;
  const wanted = new Set(athleteIds);
  const byCandidate = new Map(read.cands.filter(c => wanted.has(c.athlete_id)).map(c => [c.id, c.athlete_id]));
  if (!byCandidate.size) return out;
  for (const row of read.rows) {
    const athleteId = byCandidate.get(String(row.candidate_id));
    if (!athleteId) continue;
    const goal = goalFromCharacterization(readCharacterization(row));
    // A re-application: the one that names a race says what they train for now.
    const prev = out.get(athleteId);
    if (!prev || (!prev.targetRace && goal.targetRace) || (!hasGoal(prev) && hasGoal(goal))) out.set(athleteId, goal);
  }
  return out;
}

/**
 * A goal that IS a club race takes the race's day from the calendar, not from its own copy:
 * when the club moves a race, every trainee aiming at it moves with it. A race deleted from the
 * calendar leaves the goal on its own copy — never a goal that silently disappears.
 * Answers false when the calendar was not read; the copies stand then too.
 */
async function followClubRaces(db: Db, goals: Map<string, Goal>): Promise<boolean> {
  const ids = [...new Set([...goals.values()].map(g => g.eventId).filter((x): x is string => !!x))];
  if (!ids.length) return true;
  try {
    const { data, error } = await db.from('events').select('id, name, date').in('id', ids);
    if (error || !data) return false;
    const byId = new Map((data as Array<{ id: string; name: string | null; date: string | null }>).map(e => [e.id, e]));
    for (const [athleteId, g] of goals) {
      const e = g.eventId ? byId.get(g.eventId) : null;
      if (!e?.date) continue;
      goals.set(athleteId, { ...g, targetRaceDate: String(e.date).slice(0, 10), targetRace: g.targetRace || e.name || null, dateIsEstimate: false });
    }
    return true;
  } catch { return false; /* the goal's own copy stands */ }
}

/** Every given athlete's goal, migration 144 first. Throws when it cannot be read (see the top). `characterizations`: `readCharacterizationRows` already started. */
export async function loadGoals(
  db: Db,
  athleteIds: string[],
  opts: { characterizations?: Promise<CharacterizationRows | null> } = {},
): Promise<{ goals: Map<string, GoalRead>; stored: boolean }> {
  const goals = new Map<string, GoalRead>();
  if (!athleteIds.length) return { goals, stored: true };
  let stored = true;
  const own = new Map<string, Goal>();
  let { data, error }: { data: unknown[] | null; error: unknown } = await db.from(GOALS_TABLE).select(COLUMNS).in('athlete_id', athleteIds);
  if (error && isMissingColumn(error)) ({ data, error } = await db.from(GOALS_TABLE).select(COLUMNS_144).in('athlete_id', athleteIds));
  if (error && !isMissingTable(error)) throw error;
  if (error) stored = false;
  for (const row of (error ? [] : data || []) as Array<Record<string, unknown>>) {
    own.set(String(row.athlete_id), readGoal(row));
  }
  const calendarRead = await followClubRaces(db, own);
  const fallback = await characterizationGoals(db, athleteIds.filter(id => !hasGoal(own.get(id))), opts.characterizations);
  for (const id of athleteIds) {
    const mine = own.get(id);
    if (mine && hasGoal(mine)) goals.set(id, { goal: mine, source: 'goals', stored, ...(mine.eventId && !calendarRead ? { dayUnread: true as const } : {}) });
    else if (fallback.has(id) && hasGoal(fallback.get(id))) goals.set(id, { goal: fallback.get(id)!, source: 'characterization', stored });
    else goals.set(id, { goal: mine ?? goalFromCharacterization(null), source: 'none', stored });
  }
  return { goals, stored };
}

export async function loadGoal(db: Db, athleteId: string, opts: { characterizations?: Promise<CharacterizationRows | null> } = {}): Promise<GoalRead> {
  const { goals } = await loadGoals(db, [athleteId], opts);
  return goals.get(athleteId)!;
}

/** The two goals are the same race: the same calendar race, else the same name and day. */
const sameRace = (a: Goal, b: Goal) =>
  a.eventId || b.eventId ? a.eventId === b.eventId : a.targetRace === b.targetRace && a.targetRaceDate === b.targetRaceDate;

/**
 * Upsert one trainee's goal. `tableMissing` before migration 144.
 *
 * `unsent`: the fields the caller's body did not carry (goal.ts `unsentGoalFields`). They stay as
 * they are stored, and the answered `goal` says what is stored now. Three belong to the race or
 * the day they were entered for, and go when that changes: the result, the place, the estimate.
 * Throws when the stored goal cannot be read: nothing is written over what nobody could see.
 */
export async function saveGoal(
  db: Db,
  athleteId: string,
  sent: Goal,
  by: string | null,
  unsent: readonly GoalField[] = [],
): Promise<{ ok: true; goal: Goal } | { ok: false; tableMissing: boolean }> {
  let goal = sent;
  if (unsent.length) {
    const read = (cols: string) => db.from(GOALS_TABLE).select(cols).eq('athlete_id', athleteId).maybeSingle();
    let { data, error }: { data: unknown; error: unknown } = await read(COLUMNS);
    if (error && isMissingColumn(error)) ({ data, error } = await read(COLUMNS_144));
    if (isMissingTable(error)) return { ok: false, tableMissing: true };
    if (error) throw error;
    const before = readGoal(data as Record<string, unknown> | null);
    goal = withUnsent(sent, before, unsent);
    if (unsent.includes('resultSec') && !sameRace(goal, before)) goal = { ...goal, resultSec: null };
    // The place is the race's, and "only the month is known" is that day's: neither follows the
    // goal to another race or another day, where it would describe something nobody entered.
    const sameName = goal.targetRace === before.targetRace || (!!goal.eventId && goal.eventId === before.eventId);
    if (unsent.includes('location') && !sameName) goal = { ...goal, location: null };
    if (unsent.includes('dateIsEstimate') && goal.targetRaceDate !== before.targetRaceDate) goal = { ...goal, dateIsEstimate: false };
  }
  const base = {
    athlete_id: athleteId,
    goal_type: goal.goalType,
    target_race: goal.targetRace,
    target_race_date: goal.targetRaceDate,
    goal_time_sec: goal.goalTimeSec,
    updated_by: by,
    updated_at: new Date().toISOString(),
  };
  // Migration 148's fields.
  const race = {
    event_id: goal.eventId ?? null,
    distance_km: goal.distanceKm ?? null,
    location: goal.location ?? null,
    date_is_estimate: !!goal.dateIsEstimate,
    result_sec: goal.resultSec ?? null,
  };
  let { error } = await db.from(GOALS_TABLE).upsert({ ...base, ...race }, { onConflict: 'athlete_id' });
  // Before 148: save what the table can hold. The race's name and day are still kept; only
  // its distance, place and estimate flag wait for the paste.
  if (error && isMissingColumn(error)) ({ error } = await db.from(GOALS_TABLE).upsert(base, { onConflict: 'athlete_id' }));
  if (!error) return { ok: true, goal };
  if (!isMissingTable(error)) console.error('academy_goals upsert failed:', errorCode(error));
  return { ok: false, tableMissing: isMissingTable(error) };
}

export interface ClubRace {
  eventId: string;
  name: string;
  /** `YYYY-MM-DD`. */
  date: string;
  location: string | null;
  /** The distances the race offers, km, longest first. */
  distancesKm: number[];
}

/** "42.2km" / "21.1 ק״מ" / 10 → km. The calendar stores distances as free strings. */
export function parseEventDistance(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.]/g, ''));
  if (!Number.isFinite(n) || n <= 0 || n > 400) return null;
  // A marathon is quoted as 42.2 and run as 42.195; keep the exact distance so the time
  // estimate and the kind agree with what the trainee will actually run.
  if (Math.abs(n - 42.2) < 0.05) return 42.195;
  if (Math.abs(n - 21.1) < 0.05) return 21.0975;
  return n;
}

/** The club's upcoming races from the calendar (`events`, kind 'race'), soonest first. */
export async function loadClubRaces(db: Db, today: string): Promise<ClubRace[]> {
  try {
    const { data, error } = await db
      .from('events')
      .select('id, name, date, location, distances, kind')
      .eq('kind', 'race')
      .gte('date', today)
      .order('date', { ascending: true })
      .limit(12);
    if (error || !data) return [];
    // Not a race to train for when it was cancelled.
    const off = data.length ? await cancelledForShow(() => cancelledEvents(db as never)) : new Map();
    return (data as Array<Record<string, unknown>>).filter((e) => !off.has(String(e.id))).map((e) => {
      const list = Array.isArray(e.distances) ? e.distances : [];
      const distancesKm = [...new Set(list.map(parseEventDistance).filter((n): n is number => n != null))].sort((a, b) => b - a);
      return {
        eventId: String(e.id),
        name: String(e.name ?? '').trim(),
        date: String(e.date ?? '').slice(0, 10),
        location: typeof e.location === 'string' && e.location.trim() ? e.location.trim() : null,
        distancesKm,
      };
    }).filter((r) => r.name && /^\d{4}-\d{2}-\d{2}$/.test(r.date));
  } catch {
    return [];
  }
}

/** The threshold pace (sec/km) of the trainee's latest approved 30-minute test, or null. */
export async function loadThresholdPace(db: Db, athleteId: string): Promise<number | null> {
  try {
    const { data, error } = await db
      .from('academy_tests')
      .select('test_date, protocol, status, excluded_reason, duration_sec, distance_m')
      .eq('athlete_id', athleteId)
      .order('test_date', { ascending: false })
      .limit(20);
    if (error || !data) return null;
    for (const r of data as Array<Record<string, unknown>>) {
      if (r.excluded_reason) continue;
      if ((r.protocol ?? '30min') !== '30min') continue;
      if ((r.status ?? 'approved') !== 'approved') continue;
      const pace = thresholdPaceSec({ durationSec: Number(r.duration_sec), distanceM: Number(r.distance_m) });
      if (pace && pace > 0) return pace;
    }
    return null;
  } catch {
    return null;
  }
}

