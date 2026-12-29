import { createMemoryDb, uid } from './memory-db';
import { COACH_ID } from '@/lib/constants';
import { PLAN_STATUS_VALUES } from '@/lib/plans/plan-status';

/**
 * Runners, a Garmin account and an in-memory database: enough for the real watch sender
 * (lib/garmin/push-week) to run. Synthetic people only. The clock is Wednesday 2026-12-23,
 * 12:00 in Israel: `vi.useFakeTimers({ toFake: ['Date'], now: NOW })`.
 */
export const NOW = new Date('2026-12-23T10:00:00Z');
export const WEEK = '2026-12-20';
export const dateOf = (dow: number) => `2026-12-${20 + dow}`;
export const GROUP = 'g1';

export const garmin = {
  account: new Map<string, { date: string; name: string; target: string | null }>(),
  creates: 0,
  fail: null as string | null,
  gate: null as Promise<void> | null,
};
/** What stands on the Garmin account, "2026-12-23 name", in date order. */
export const onAccount = () => [...garmin.account.values()].map((w) => `${w.date} ${w.name}`).sort();

/* eslint-disable @typescript-eslint/no-explicit-any */
export class FakeGarminClient {
  async createWorkout(w: any) {
    const id = `w${++garmin.creates}`;
    if (garmin.gate) await garmin.gate;
    if (garmin.fail) throw new Error(garmin.fail);
    garmin.account.set(id, { date: '', name: w.workoutName, target: w.workoutSegments[0].workoutSteps[0]?.targetType.workoutTargetTypeKey ?? null });
    return id;
  }
  async scheduleWorkout(id: string, date: string) { garmin.account.get(id)!.date = date; }
  async deleteWorkout(id: string) { garmin.account.delete(id); }
  async workoutExists(id: string) { return garmin.account.has(id); }
  async workoutsInMonthOf(date: string): Promise<Array<{ workoutId: string; date: string | null }>> { return [...garmin.account].filter(([, x]) => x.date.startsWith(date.slice(0, 7))).map(([workoutId, x]) => ({ workoutId, date: x.date })); }
  async verifyWorkoutOnAccount(id: string) { if (!garmin.account.has(id)) throw new Error('not on account'); }
}

/** `more`: tables, or columns beside a table's own, that a test needs too, and what is unique in them. */
export function watchWorld(more: { schema?: Record<string, string[]>; unique?: Record<string, string[][]> } = {}) {
  Object.assign(garmin, { creates: 0, fail: null, gate: null });
  garmin.account.clear();
  const schema: Record<string, string[]> = {
    athletes: ['id', 'name', 'email', 'coach_id', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'is_youth', 'group_id',
      'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'max_hr_bpm',
      // What connecting and disconnecting a source writes and reads.
      'garmin_authed_at', 'garmin_auth_failed_at', 'garmin_last_sync_at', 'garmin_connected_at', 'garmin_connected_via', 'onboarding_status',
      'strava_auth', 'strava_athlete_id', 'strava_connected_at', 'strava_last_sync_at', 'strava_auth_failed_at', 'data_source',
      // What an approval writes and asks.
      'approved_at', 'approved_by', 'invite_token', 'first_seen_at', 'removed_at', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'birth_date'],
    signup_requests: ['id', 'email', 'group_id', 'status', 'athlete_id', 'full_name', 'phone', 'notify_email', 'invite_token', 'approved_at', 'approved_by', 'status_grant_used_at', 'created_at'],
    academy_candidates: ['id', 'email', 'athlete_id'],
    groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'published_by', 'publish_at', 'publish_opts', 'created_by', 'created_at', 'source', 'version', 'body'],
    workout_deliveries: ['id', 'athlete_id', 'plan_id', 'workout_date', 'workout_key', 'workout_data', 'garmin_workout_id', 'status', 'error_message', 'created_at', 'device_confirmed_at', 'provider', 'superseded_at', 'provider_plan_id', 'removed_at'],
    athlete_activities: ['id', 'athlete_id', 'garmin_workout_id', 'activity_name', 'start_time', 'distance', 'duration', 'source', 'activity_type'],
    activity_plan_matches: ['id', 'weekly_plan_id', 'athlete_id', 'workout_key'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    app_settings: ['key', 'value', 'updated_at'],
    scheduled_notifications: ['id', 'kind', 'title_he', 'title_en', 'body_he', 'url', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'created_at'],
    day_sessions: ['session_date', 'published_at'],
    plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
  };
  for (const [t, cols] of Object.entries(more.schema ?? {})) schema[t] = [...new Set([...(schema[t] ?? []), ...cols])];
  const db = createMemoryDb({
    schema,
    unique: { plan_push_status: [['athlete_id', 'version_id']], ...more.unique },
    // As Postgres: a status outside the enum `plan_status` refuses the whole query, a filter as much as a write.
    fail: (q) => {
      if (q.table !== 'weekly_plans') return null;
      const asked = q.filters.flatMap((f) => /^status=(?:eq|neq|in)\.\(?([^)]*)/.exec(f)?.[1].split(',') ?? []);
      const written = [q.payload ?? []].flat().flatMap((r) => (r.status === undefined ? [] : [String(r.status)]));
      const bad = [...asked, ...written].find((s) => !(PLAN_STATUS_VALUES as readonly string[]).includes(s));
      return bad === undefined ? null : { code: '22P02', message: `invalid input value for enum plan_status: "${bad}"` };
    },
    defaults: { workout_deliveries: () => ({ device_confirmed_at: null, garmin_workout_id: null, plan_id: null }) },
  });
  const leases = new Map<string, string>();
  db.client.rpc = async (fn: string, a: { p_name: string; p_holder: string }) => {
    if (fn === 'cron_lock_release') { if (leases.get(a.p_name) === a.p_holder) leases.delete(a.p_name); return { data: true, error: null }; }
    if (leases.has(a.p_name)) return { data: false, error: null };
    leases.set(a.p_name, a.p_holder);
    return { data: true, error: null };
  };
  db.client.storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  for (const [i, goal] of ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].entries()) {
    db.tables.groups.push({ id: `g${i + 1}`, coach_id: COACH_ID, name: `קבוצה ${i + 1}`, pace_profile: { marathonGoal: goal }, created_at: `2026-01-0${i + 1}` });
  }

  const workout = (dayOfWeek: number, name: string) => ({
    dayOfWeek, name, workoutKey: `day-${dayOfWeek}-part-1-single`,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetPaceMinPerKm: 270, targetPaceMaxPerKm: 270 }],
  });
  return {
    ...db,
    workout,
    runner(id: string, o: Record<string, unknown> = {}) {
      db.tables.athletes.push({ id, name: id, coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete', garmin_auth: { t: 1 }, garmin_authed_at: '2026-10-01T08:00:00Z' /* had Garmin once, also when it is off now */, is_academy: false, is_youth: false, group_id: GROUP, academy_band_id: null, academy_pace_offset_sec: null, ...o });
      return id;
    },
    /** `who` null = the club's week. */
    plan(who: string | null, days: number[], name: string, o: Record<string, unknown> = {}, blob: Record<string, unknown> = {}) {
      const id = uid();
      db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id: who, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T00:00:00Z', parsed_workouts: { workouts: days.map((d) => workout(d, name)), ...blob }, ...o });
      return id;
    },
    /** The date's one-day session, published. */
    daySession(dow: number, o: Record<string, unknown> = {}) {
      db.tables.day_sessions.push({ session_date: dateOf(dow), published_at: '2026-12-20T00:00:00Z', ...o });
    },
    /** A delivery row and, when it succeeded, its workout on the Garmin account. */
    delivery(athlete_id: string, plan_id: string | null, dow: number, o: Record<string, unknown> = {}) {
      const id = uid();
      const gid = `old-${parseInt(id.slice(-6), 16)}`; // the id is hex: Number() gave NaN, so two workouts could share one
      db.tables.workout_deliveries.push({ id, athlete_id, plan_id, workout_date: dateOf(dow), workout_key: `day-${dow}-part-1-single`, workout_data: null, garmin_workout_id: gid, status: 'success', error_message: null, created_at: '2026-12-19T10:00:00Z', device_confirmed_at: null, ...o });
      if (o.garmin_workout_id === undefined) garmin.account.set(gid, { date: dateOf(dow), name: 'קודם', target: null });
      return id;
    },
  };
}
