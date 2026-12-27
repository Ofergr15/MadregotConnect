import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type MemoryDbOptions } from './memory-db';

/** A memory database with the tables that say what was published, and the club's weeks in it. Synthetic only. */
export const WEEK_TABLES = {
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts', 'status'],
  weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source', 'version', 'body'],
  workout_deliveries: ['plan_id'],
  activity_plan_matches: ['weekly_plan_id', 'workout_key', 'athlete_id', 'activity_id'],
  app_settings: ['key', 'value', 'updated_at'],
};

export function clubWeeksDb(schema: Record<string, string[]> = {}, opts: Partial<MemoryDbOptions> = {}) {
  let n = 0;
  let down: string | null = null;
  const db = createMemoryDb({ ...opts, schema: { ...WEEK_TABLES, ...schema }, fail: (q) => (q.table === down ? { code: '57014', message: 'timeout' } : null) });
  // The boards' files: none.
  (db.client as unknown as { storage: unknown }).storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  return {
    ...db,
    /** A `weekly_plans` row, each newer than the one before. */
    week(week_start_date: string, status: string, parsed_workouts: unknown, over: Record<string, unknown> = {}) {
      const row = { id: `p${++n}`, coach_id: COACH_ID, athlete_id: null, week_start_date, status, parsed_workouts, created_at: `2026-12-01T10:00:${String(n).padStart(2, '0')}Z`, ...over };
      db.tables.weekly_plans.push(row);
      return row;
    },
    /** The copy kept of what was sent; `state: 'unpublished'` = taken back. */
    sent(week_start: string, body: unknown, over: Record<string, unknown> = {}) {
      db.tables.weekly_plan_versions.push({ id: `v${++n}`, plan_id: null, state: 'published', week_start, athlete_id: null, version: n, body, source: null, published_at: `2026-12-01T11:00:${String(n).padStart(2, '0')}Z`, ...over });
    },
    /** From now on this table can't be read. */
    fails(table: string | null) { down = table; },
  };
}
