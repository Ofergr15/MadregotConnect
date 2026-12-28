import { PLAN_DEADLINE_HOUR } from '@/lib/academy/service-promises';
import { clubSwitchOn } from '@/lib/features/club-switch';
import type { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { loadOverrides } from '@/lib/week-setup/server';
import { DEADLINE_FEATURE, DUE_HOUR, OFF_SLOT, entryOf, type VersionLine } from './deadline';

type Db = ReturnType<typeof createServerClient>;

/** `hour`: the Saturday hour a plan is late from. `owes`: does this trainee's coach owe that week, when no plan row is there yet. */
export interface NextWeekDue { hour: number; owes: (traineeId: string) => boolean }

/**
 * Item 145 (switch coach_plan_deadline): the academy home counts by the same hour as the coaches' card, and as the card does a
 * timed week is in, and "no plan this week" owes none. Off = 20:00 and nothing more is read. THROWS when a part was not read.
 */
export async function nextWeekDue(db: Db, week: string, now: Date): Promise<NextWeekDue> {
  if (!(await clubSwitchOn(DEADLINE_FEATURE, db))) return { hour: PLAN_DEADLINE_HOUR, owes: () => true };
  const [store, versions] = await Promise.all([
    loadOverrides(db),
    fetchAllRows<VersionLine & { athlete_id: string | null }>((a, b) => db.from('weekly_plan_versions').select('id, athlete_id, state, publish_at').eq('week_start', week).eq('state', 'scheduled').order('id').range(a, b)),
  ]);
  if (store[week]?.[OFF_SLOT]?.off === true) return { hour: DUE_HOUR, owes: () => false };
  const timed = new Set(versions.filter((v) => v.athlete_id && entryOf([v], [], [], now).state === 'timed').map((v) => v.athlete_id));
  return { hour: DUE_HOUR, owes: (id) => !timed.has(id) };
}
