/**
 * Y8 — who is the youth coach. Spec 13.12: "only the youth coach approves a registration (today: Roi)";
 * "the youth coach and the admins see both worlds".
 *
 * No new role value and no migration: the youth coach is a STAFF account (coach / academy coach) that
 * LEADS a youth group in `pack_leaders` (migration 215) — the existing coach-of-group mechanism. A youth
 * group is any group a live youth athlete (`athletes.is_youth`, migration 414) belongs to. Admins and the
 * super user always pass. Adding a leader to a youth group is admin-only (`POST /api/packs/[id]/leaders`).
 *
 * Fails closed: any failed read → not the youth coach (an admin still passes).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { hasRole } from '@/lib/auth/roles';
import { youthAthleteIds } from './world';

type Caller = { athleteId?: string | null; isStaff?: boolean; isSuperUser?: boolean; role?: string | null; roles?: string[] | null };

export type YouthCoachSeat = 'admin' | 'youth_coach';

/** Groups a live youth athlete is in. Null = a read failed (callers fail closed). */
export async function youthGroupIds(db: SupabaseClient): Promise<Set<string> | null> {
  const youth = await youthAthleteIds(db);
  if (youth.failed) return null;
  if (youth.ids.size === 0) return new Set();
  try {
    const { data, error } = await db.from('athletes').select('id, group_id, status').in('id', [...youth.ids]);
    if (error) return null;
    const rows = (data || []) as Array<{ id: string; group_id: string | null; status: string | null }>;
    return new Set(rows.filter((r) => r.group_id && r.status !== 'removed' && youth.ids.has(r.id)).map((r) => r.group_id as string));
  } catch {
    return null;
  }
}

/** The youth groups this staff caller leads. Empty for anyone else; null on a failed read. */
export async function ledYouthGroups(db: SupabaseClient, caller: Caller): Promise<Set<string> | null> {
  if (!caller.athleteId || !caller.isStaff) return new Set();
  const [groups, led] = await Promise.all([
    youthGroupIds(db),
    (async () => {
      try {
        const { data, error } = await db.from('pack_leaders').select('pack_id, athlete_id').eq('athlete_id', caller.athleteId!);
        if (error) return null;
        return ((data || []) as Array<{ pack_id: string; athlete_id: string }>).filter((r) => r.athlete_id === caller.athleteId).map((r) => r.pack_id);
      } catch {
        return null;
      }
    })(),
  ]);
  if (!groups || !led) return null;
  return new Set(led.filter((g) => groups.has(g)));
}

/** 'admin' (admin role or super user), 'youth_coach' (staff + leads a youth group), or null. */
export async function youthCoachSeat(db: SupabaseClient, caller: Caller): Promise<YouthCoachSeat | null> {
  if (caller.isSuperUser || hasRole(caller, 'admin')) return 'admin';
  const led = await ledYouthGroups(db, caller);
  return led && led.size > 0 ? 'youth_coach' : null;
}
