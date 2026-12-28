import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { errorCode } from '@/lib/errors/swallowed';
import { clubPacks, packManageRight } from '@/lib/groups/pack-manage-right';
import { packsBothOn } from '@/lib/groups/packs-both';
import { STAFF_GOAL_MAX, readGoalText, saveStaffGoal } from '@/lib/groups/staff-goals';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const no = (status: number, code: string, error: string, more: object = {}) => NextResponse.json({ error, code, ...more }, { status });

/**
 * PUT /api/admin/packs-both/goal { kind: 'pack' | 'level', id, goal: string | null, version }: the staff's line on a pack or a level.
 * `version` = the one that was shown, 0 for none: somebody wrote another since → 409 `goal_changed` with theirs, and nothing is saved.
 * A pack: whoever manages it (packManageRight). A level: whoever runs the academy. Nobody is told, and no runner reads it.
 * 404 while `packs_both` is off; 409 `goal_no_table` until the table is there.
 */
export async function PUT(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await packsBothOn(db, caller.athleteId))) return no(404, 'not_found', 'Not found');
  if (caller.viewingAsBy) return no(403, 'view_as_read_only', 'read-only while viewing as');
  const b = await request.json().catch(() => null) as { kind?: unknown; id?: unknown; goal?: unknown; version?: unknown } | null;
  const kind = b?.kind === 'pack' || b?.kind === 'level' ? b.kind : null;
  const goal = readGoalText(b?.goal);
  if (!kind || typeof b?.id !== 'string' || !UUID_RE.test(b.id) || !Number.isInteger(b.version) || (b.version as number) < 0) return no(400, 'bad_request', 'kind, id and version are required');
  if (goal === undefined) return no(400, 'bad_request', `goal must be a line of up to ${STAFF_GOAL_MAX} characters, or null`);
  try {
    if (kind === 'pack') {
      const right = await packManageRight(db, caller);
      if (right !== 'all' && right !== 'academy_and_packs') return no(403, 'packs_manage_required', 'Not open to this account');
      if (!(await clubPacks(db)).some((g) => g.id === b.id)) return no(404, 'no_such_pack', 'No such pack');
    } else {
      if (!isAcademyManager(caller)) return no(403, 'packs_manage_required', 'Not open to this account');
      const { data, error } = await db.from('academy_bands').select('id, active').eq('id', b.id).maybeSingle();
      if (error) throw error;
      if (!data || (data as { active?: boolean | null }).active === false) return no(404, 'no_such_level', 'No such level');
    }
    const saved = await saveStaffGoal(db, { kind, id: b.id, goal, shown: b.version as number, by: caller.athleteId });
    if (saved.status === 'no_table') return no(409, 'goal_no_table', 'There is no place to keep it yet');
    if (saved.status === 'changed') return no(409, 'goal_changed', 'Changed since', { goal: saved.now.goal, version: saved.now.version });
    return NextResponse.json({ ok: true, goal: saved.now.goal, version: saved.now.version });
  } catch (err) {
    console.error('[packs-both/goal]', errorCode(err));
    return no(500, 'internal', 'Failed');
  }
}
