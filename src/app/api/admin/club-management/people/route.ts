import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { parseAsk, peopleBehind } from '@/lib/admin/club-management';
import { clubManagementParts, loadClubPeople, NotRead } from '@/lib/admin/club-management-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/admin/club-management/people?period=month|m3|year&cut=…&row=…   or   &funnel=registered|approved|entered|watch
 *
 * Who stands behind one row of 'ניהול מועדון'. The row's own door (clubManagementParts), so whoever doesn't get the number doesn't
 * get the names. A row whose number is hidden answers `count: null` and nobody.
 * Name, track and the day of the form; `athleteId` only once there is an approved account to open. Nobody under 21.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    const open = await clubManagementParts(db, caller);
    if (open === 'forbidden') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    if (open === 'off') return NextResponse.json({ error: 'not_found', code: 'feature_off' }, { status: 404 });
    const ask = parseAsk(new URL(request.url).searchParams);
    if (!ask) return NextResponse.json({ error: 'period and a cut with its row, or funnel, are required' }, { status: 400 });
    if (!open.has('funnel' in ask ? 'funnel' : 'cuts')) return NextResponse.json({ error: 'forbidden', code: 'part_closed' }, { status: 403 });
    const { today, registrants } = await loadClubPeople(db, { stages: false });
    return NextResponse.json(peopleBehind(ask, registrants, today), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('Failed to list the people behind a club management row:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load' }, { status: err instanceof NotRead ? 503 : 500 });
  }
}
