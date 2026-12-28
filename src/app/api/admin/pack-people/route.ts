import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { clubPacks, isMember, managesClubPacks, packManageOn, packManageRight, storedGoalLine, surelyAdults } from '@/lib/groups/pack-manage-right';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

interface Row {
  id: string; name: string | null; group_id: string | null; status: string | null; approved: boolean | null; is_academy: boolean | null;
}

/**
 * GET /api/admin/pack-people: packs 1-3 with their goal line and who is in them, for whoever may manage them. 404 while `pack_manage_right` is off,
 * except for an academy manager while `academy_manages_club_packs` is on.
 *   → { right: 'all' | 'academy_and_packs', packs: [{ id, n, name, goalLine, people: [{ id, name, isAcademy }] }], noPack: [{ id, name, isAcademy }] }
 *
 * Names alone: no address, phone, birth date, health or runs. Members who were let in and are still here, without test accounts. An academy
 * manager gets a club person only when they are surely 21 or more; the others are a number, `notShown` on each pack and `noPackNotShown`, with no
 * name and no reason, and so is every club person when the ages cannot be read. Both are absent for 'all', who are shown everybody.
 * An academy coach, and a manager without `academy_manages_club_packs`: 403.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  try {
    if (!(await packManageOn(db)) && !(await managesClubPacks(db, caller))) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    const right = await packManageRight(db, caller);
    if (right !== 'all' && right !== 'academy_and_packs') {
      return NextResponse.json({ error: 'Managing the club\'s packs is not open to this account', code: 'packs_manage_required' }, { status: 403 });
    }
    const [packs, tests, rows] = await Promise.all([
      clubPacks(db),
      testAccountIds(db, { orThrow: true }),
      fetchAllRows<Row>((from, to) => db.from('athletes').select('id, name, group_id, status, approved, is_academy').eq('coach_id', COACH_ID)
        .order('name').order('id').range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>),
    ]);
    const members = rows.filter((p) => isMember(p) && !tests.has(p.id));
    const adults = right === 'all' ? null : await surelyAdults(db, members.filter((p) => p.is_academy !== true).map((p) => p.id));
    const shown = (p: Row) => !adults || p.is_academy === true || adults.has(p.id);
    const people = members.filter(shown);
    const hidden = (id: string | null) => members.filter((p) => p.group_id === id && !shown(p)).length;
    const inPack = (id: string | null) => people.filter((p) => p.group_id === id).map((p) => ({ id: p.id, name: p.name ?? '', isAcademy: p.is_academy === true }));
    return NextResponse.json({
      right,
      packs: packs.map((g) => ({ id: g.id, n: g.n, name: g.name ?? '', goalLine: storedGoalLine(g.pace_profile), people: inPack(g.id), ...(adults ? { notShown: hidden(g.id) } : {}) })),
      noPack: inPack(null),
      ...(adults ? { noPackNotShown: hidden(null) } : {}),
    });
  } catch (err) {
    console.error('[api/admin/pack-people]', errorCode(err));
    return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
  }
}
