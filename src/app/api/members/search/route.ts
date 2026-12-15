import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isPendingAthlete, pendingAthleteIds } from '@/lib/auth/pending-athletes';
import { hiddenTestAccountsFor, testAccountIds } from '@/lib/athletes/test-accounts';
import { MEMBER_SEARCH_MIN_QUERY, memberHits, memberSearchLimiter, type RosterRow } from '@/lib/members/search';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/members/search?q=<first name>[&pack=<group id>]
// Round 11, task 308. A teammate finder: active members whose FIRST name answers `q`
// (Hebrew finds the Latin roster, lib/search/match.ts), optionally inside one pack.
//
// Member-gated: a verified session (401 without), and the caller must be an approved club
// member — a session with no athlete row, or a pending applicant, gets 403 (staff pass).
// Rate-limited per caller (30/min, 429 + Retry-After) so the roster can't be enumerated
// by walking the alphabet. Pending applicants and test accounts are never listed (the same
// rules as /api/search); only active members; only id, name, first name, avatar and pack.
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const supabase = createServerClient();
    const isStaff = !!(caller.isStaff || caller.isSuperUser);
    if (!isStaff && (!caller.athleteId || (await isPendingAthlete(supabase as never, caller.athleteId)))) {
      return NextResponse.json({ error: 'Members only', code: 'forbidden' }, { status: 403 });
    }

    const key = caller.athleteId || caller.email || 'staff';
    if (!memberSearchLimiter.allow(key)) {
      return NextResponse.json(
        { error: 'Too many searches, try again in a moment', code: 'rate_limited' },
        { status: 429, headers: { 'Retry-After': String(memberSearchLimiter.retryAfterSec(key)) } },
      );
    }

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get('q') || '').trim().slice(0, 60);
    const pack = (searchParams.get('pack') || '').trim() || null;
    if (pack && !UUID.test(pack)) return NextResponse.json({ error: 'Invalid pack', code: 'bad_request' }, { status: 400 });
    if (q.length < MEMBER_SEARCH_MIN_QUERY) return NextResponse.json({ members: [] });

    let roster = supabase.from('athletes').select('id, name, avatar_url, group_id').eq('status', 'active');
    if (pack) roster = roster.eq('group_id', pack);
    const [rosterRes, groupsRes, pending, testIds] = await Promise.all([
      roster.order('name').limit(1000),
      supabase.from('groups').select('id, name'),
      pendingAthleteIds(supabase as never).catch(() => new Set<string>()),
      testAccountIds(supabase as never),
    ]);
    if (rosterRes.error) {
      console.error('Member search failed:', rosterRes.error.message);
      return NextResponse.json({ error: 'Search failed', code: 'internal' }, { status: 500 });
    }
    const hidden = new Set<string>([...pending, ...hiddenTestAccountsFor(testIds, caller)]);
    // A pending caller never gets here; staff still don't list pending applicants — this is
    // the teammate finder, the entry queue has its own screen.
    const packNames = new Map(((groupsRes.data || []) as Array<{ id: string; name: string }>).map((g) => [g.id, g.name]));
    const members = memberHits((rosterRes.data || []) as RosterRow[], q, { hidden, packId: pack, packNames });
    return NextResponse.json({ members });
  } catch (error) {
    console.error('Member search failed:', error);
    return NextResponse.json({ error: 'Search failed', code: 'internal' }, { status: 500 });
  }
}
