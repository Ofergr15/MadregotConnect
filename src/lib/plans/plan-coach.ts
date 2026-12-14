import type { SupabaseClient } from '@supabase/supabase-js';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';

/**
 * Who wrote the week's plan, for GET /api/dashboard/weekly's `planCoach` (X4, 13.12).
 *
 * `weekly_plans` has no author column; the author rides on the plan-builder version rows
 * (`weekly_plan_versions`, migration 187): `published_by` (or `created_by`) is the athlete id of the
 * staff member whose save or publish made the live version. The legacy POST /api/plans save records
 * a version too (recordLegacyPlanWrite), so both doors are covered.
 *
 * Only a STAFF author is named: a name the reader would not otherwise be shown never leaks through
 * here. Best effort: no version row, no table (187 not pasted), an author who is not staff, or any
 * read error → null. Never throws.
 */
export interface PlanCoach {
  id: string;
  name: string;
}

export async function planCoachFor(db: SupabaseClient, planId: string | null | undefined): Promise<PlanCoach | null> {
  if (!planId) return null;
  try {
    const { data: versions, error } = await db
      .from('weekly_plan_versions')
      .select('published_by, created_by, published_at')
      .eq('plan_id', planId)
      .eq('state', 'published')
      .order('published_at', { ascending: false })
      .limit(1);
    if (error || !Array.isArray(versions) || versions.length === 0) return null;
    const v = versions[0] as { published_by?: string | null; created_by?: string | null };
    const authorId = v.published_by || v.created_by || null;
    if (!authorId) return null;
    const { data: a, error: aErr } = await db.from('athletes').select('id, name, role, extra_roles').eq('id', authorId).maybeSingle();
    if (aErr || !a) return null;
    const row = a as { id: string; name?: string | null; role?: string | null; extra_roles?: unknown };
    if (!holdsStaffRole(heldRoles(row.role, row.extra_roles))) return null;
    const name = (row.name || '').trim();
    return name ? { id: row.id, name } : null;
  } catch {
    return null;
  }
}
