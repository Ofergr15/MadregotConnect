import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';
import { academyPart, clubPart, goalsPart, packsBothOn, readBothRows } from '@/lib/groups/packs-both';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const NO_STORE = { headers: { 'Cache-Control': 'private, no-store' } };

/**
 * GET /api/admin/packs-both: the club's packs 1-3 and the academy's levels (item 160, docs/native-contracts/packs-both.md). 404 while
 * `packs_both` is off for the caller.
 *   → { goals: 'ready' | 'none' | 'unread', club: null | { unread: true } | {…}, academy: null | { unread: true } | {…} }
 * null = this caller has no part in it. A part that was not read says so and the other one stands; neither read = 500.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await packsBothOn(db, caller.athleteId))) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
  try {
    const [rows, { goals, state }] = await Promise.all([readBothRows(db), goalsPart(db)]);
    const part = <T>(what: string, p: Promise<T>) => p.catch((err: unknown) => {
      console.error(`[packs-both] ${what} not read:`, errorCode(err));
      return { unread: true as const };
    });
    const [club, academy] = await Promise.all([part('packs', clubPart(db, caller, rows, goals)), part('levels', academyPart(db, caller, rows, goals))]);
    const unread = (x: unknown) => !!x && typeof x === 'object' && 'unread' in x;
    if ((unread(club) || unread(academy)) && (!club || unread(club)) && (!academy || unread(academy))) return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
    if (!club && !academy) return NextResponse.json({ error: 'Not open to this account', code: 'packs_manage_required' }, { status: 403 });
    return NextResponse.json({ goals: state, club, academy }, NO_STORE);
  } catch (err) {
    console.error('[packs-both]', errorCode(err));
    return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
  }
}
