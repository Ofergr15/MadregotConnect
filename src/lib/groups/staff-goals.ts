import type { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';

/**
 * Item 160: what a club pack or an academy level is for, one line for the staff alone. Not the pack's marathon goal and not the level's
 * meaning, which the runners see and nothing here touches. Only the routes under api/admin/packs-both read it: a runner gets it in no answer.
 * The table is a draft (supabase/drafts/pack_staff_goals.NOT-RUN.sql): one row per change, so the record of who and when is the goal itself.
 */
type Db = ReturnType<typeof createServerClient>;
export type GoalKind = 'pack' | 'level';
export interface StaffGoal { goal: string | null; version: number }
export const STAFF_GOAL_MAX = 120;
const TABLE = 'pack_staff_goals';

interface Row { kind: GoalKind; target_id: string; version: number; goal: string | null; set_by?: string | null }

export const goalKey = (kind: GoalKind, id: string): string => `${kind}:${id}`;

/** One line, or null for none. undefined = not a goal that can be saved. */
export function readGoalText(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const line = v.replace(/\s+/g, ' ').trim();
  if (line.length > STAFF_GOAL_MAX) return undefined;
  return line || null;
}

/** The goal of each, by `goalKey`. null = the table is not there yet. Throws when it was not read. */
export async function readStaffGoals(db: Db): Promise<Map<string, StaffGoal> | null> {
  let rows: Row[];
  try {
    rows = await fetchAllRows<Row>((from, to) => db.from(TABLE).select('kind, target_id, version, goal')
      .order('version').order('kind').order('target_id').range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>);
  } catch (err) {
    if (isMissingTable(err as { code?: string })) return null;
    throw err;
  }
  const out = new Map<string, StaffGoal>();
  for (const r of rows) {
    const key = goalKey(r.kind, r.target_id);
    if ((out.get(key)?.version ?? 0) < r.version) out.set(key, { goal: r.goal, version: r.version });
  }
  return out;
}

export type GoalSaved = { status: 'saved'; now: StaffGoal } | { status: 'changed'; now: StaffGoal } | { status: 'no_table' };

/** Saved only over the version that was shown. The same save again, after an answer that was lost, is saved and adds no row. */
export async function saveStaffGoal(
  db: Db, p: { kind: GoalKind; id: string; goal: string | null; shown: number; by: string | null },
): Promise<GoalSaved> {
  const { data, error } = await db.from(TABLE).select('kind, target_id, version, goal, set_by').eq('kind', p.kind).eq('target_id', p.id)
    .order('version', { ascending: false }).limit(1).maybeSingle();
  if (isMissingTable(error)) return { status: 'no_table' };
  if (error) throw error;
  const last = data as unknown as Row | null;
  const now: StaffGoal = { goal: last?.goal ?? null, version: last?.version ?? 0 };
  if (now.version !== p.shown) return { status: now.goal === p.goal && last?.set_by === p.by && now.version === p.shown + 1 ? 'saved' : 'changed', now };
  if (now.goal === p.goal) return { status: 'saved', now };
  const next: StaffGoal = { goal: p.goal, version: p.shown + 1 };
  const { error: failed } = await db.from(TABLE).insert({ kind: p.kind, target_id: p.id, version: next.version, goal: next.goal, set_by: p.by });
  if (!failed) return { status: 'saved', now: next };
  // Two at once: the key let one in.
  if ((failed as { code?: string }).code !== '23505') throw failed;
  const again = (await readStaffGoals(db))?.get(goalKey(p.kind, p.id)) ?? now;
  return { status: 'changed', now: again };
}
