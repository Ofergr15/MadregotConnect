import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { filterQualifyingRuns } from '@/lib/prs/pr-buckets';
import { addDays } from '@/lib/week-story/model';
import { groupNumberForAthlete } from '@/lib/plans/match-athlete-activities';
import {
  buildMeSummary, cleanStored, CLUB_DEFAULT_KEY, effectiveSettings, mergeStored,
  type MeWeekSummary, type RangeWindow, type StoredSettings, type SummaryActivity, type WeekSummarySettings, type WellnessDay,
} from './model';

/**
 * T94b reads and writes (model.ts has the rules). Health data: the summary carries sleep and
 * resting HR, so every caller passes the athlete off the VERIFIED SESSION and only for that
 * athlete — there is no "read someone else's" path here, staff included.
 */

type Db = SupabaseClient;

interface ActRow {
  id: string;
  activity_type: string | null;
  start_time: string;
  distance: number;
  duration: number;
  calories: number | null;
  source: string | null;
}

/** Qualifying runs from the week before `w` through its last day. */
export async function weekActivities(db: Db, athleteId: string, w: RangeWindow): Promise<SummaryActivity[]> {
  const rows = await fetchAllRows<ActRow>((a, b) => db.from('athlete_activities')
    .select('id, activity_type, start_time, distance, duration, calories, source')
    .eq('athlete_id', athleteId)
    .gte('start_time', `${addDays(w.weekStart, -7)}T00:00:00`)
    .lt('start_time', `${addDays(w.weekEnd, 1)}T00:00:00`)
    .order('start_time').order('id').range(a, b));
  return filterQualifyingRuns(rows).map((r) => ({
    day: r.start_time.slice(0, 10),
    meters: Number(r.distance) || 0,
    seconds: Number(r.duration) || 0,
    calories: r.calories == null ? null : Number(r.calories),
    source: r.source,
  }));
}

/** The athlete's nights over the window and the week before. Empty before migration 123 / on error. */
export async function weekWellness(db: Db, athleteId: string, w: RangeWindow): Promise<WellnessDay[]> {
  const { data, error } = await db.from('athlete_wellness')
    .select('date, sleep_seconds, resting_hr')
    .eq('athlete_id', athleteId)
    .gte('date', addDays(w.weekStart, -7))
    .lte('date', w.weekEnd)
    .order('date', { ascending: true });
  return error ? [] : ((data || []) as WellnessDay[]);
}

export async function loadMeSummary(db: Db, athleteId: string, w: RangeWindow): Promise<MeWeekSummary | null> {
  const [acts, wellness] = await Promise.all([weekActivities(db, athleteId, w), weekWellness(db, athleteId, w)]);
  return buildMeSummary(w, acts, wellness);
}

/** The caller's own name (the share image greets it) and pack lane 1–3 (the "group colour" image style). */
export async function readMe(db: Db, athleteId: string): Promise<{ name: string | null; group: number | null }> {
  const [{ data }, group] = await Promise.all([
    db.from('athletes').select('name').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle(),
    groupNumberForAthlete(db as never, athleteId).catch(() => null),
  ]);
  const name = typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : null;
  return { name, group: group && group >= 1 && group <= 3 ? group : null };
}

// ── Settings ─────────────────────────────────────────────────────────────────

export async function readClubDefault(db: Db): Promise<StoredSettings | null> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', CLUB_DEFAULT_KEY).maybeSingle();
  if (error || !data?.value) return null;
  try { return cleanStored(JSON.parse(String(data.value))); } catch { return null; }
}

export async function writeClubDefault(db: Db, value: StoredSettings): Promise<void> {
  const { error } = await db.from('app_settings')
    .upsert({ key: CLUB_DEFAULT_KEY, value: JSON.stringify(value), updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw new Error(error.message);
}

type Prefs = Record<string, unknown>;

async function readPrefs(db: Db, athleteId: string): Promise<Prefs> {
  const { data, error } = await db.from('athletes').select('notification_prefs')
    .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw new Error(error.message);
  return ((data?.notification_prefs as Prefs | null) || {});
}

/** The runner's own row (notification_prefs.weekSummary), or null = follows the club default. */
export async function readMine(db: Db, athleteId: string): Promise<StoredSettings | null> {
  const raw = (await readPrefs(db, athleteId)).weekSummary;
  const clean = cleanStored(raw);
  return Object.keys(clean).length ? clean : null;
}

/** Merges into notification_prefs so the notification switches stored beside it stay as they are. */
export async function writeMine(db: Db, athleteId: string, change: StoredSettings | null): Promise<StoredSettings | null> {
  const prefs = await readPrefs(db, athleteId);
  const next = change ? mergeStored(cleanStored(prefs.weekSummary), change) : null;
  const { weekSummary: _old, ...rest } = prefs;
  void _old;
  const { error } = await db.from('athletes')
    .update({ notification_prefs: next ? { ...rest, weekSummary: next } : rest })
    .eq('id', athleteId).eq('coach_id', COACH_ID);
  if (error) throw new Error(error.message);
  return next;
}

export interface SettingsView {
  effective: WeekSummarySettings;
  mine: StoredSettings | null;
  club: WeekSummarySettings;
  /** True when the runner has a row of their own (the editor's "reset to club default"). */
  customised: boolean;
}

export function settingsView(club: StoredSettings | null, mine: StoredSettings | null): SettingsView {
  return { effective: effectiveSettings(club, mine), mine, club: effectiveSettings(club, null), customised: !!mine };
}
