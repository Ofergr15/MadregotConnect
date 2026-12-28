import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { buildChart, buildCuts, buildFunnel, buildWaiting } from '@/lib/admin/club-management';
import { clubManagementParts, loadClubPeople, NotRead, PARTS, type Part } from '@/lib/admin/club-management-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/admin/club-management?parts=chart,waiting,funnel,cuts — the numbers of 'ניהול מועדון', every period at once.
 *
 * Counts only, no names (those are …/people). Admins, behind `native_mgmt_club_management` (off = 404). A part the caller may
 * not read is named in `closed`; one that could not be read is named in `unread`, never sent as zeros. Anything that decides who
 * is under 21 and was not read = 503 for the whole answer. Small numbers are taken out here (lib/admin/club-management.ts).
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    const open = await clubManagementParts(db, caller);
    if (open === 'forbidden') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    if (open === 'off') return NextResponse.json({ error: 'not_found', code: 'feature_off' }, { status: 404 });

    const raw = new URL(request.url).searchParams.get('parts');
    const asked = raw == null ? [...PARTS] : raw.split(',');
    if (asked.some((p) => !(PARTS as readonly string[]).includes(p))) {
      return NextResponse.json({ error: `parts must be of ${PARTS.join(', ')}` }, { status: 400 });
    }
    const want = (p: Part) => asked.includes(p) && open.has(p);
    const closed = PARTS.filter((p) => asked.includes(p) && !open.has(p));
    const body: Record<string, unknown> = { closed, unread: [] as Part[], at: new Date().toISOString() };
    if (PARTS.some(want)) {
      const { today, registrants, leads } = await loadClubPeople(db, { stages: want('waiting') });
      const chart = buildChart(registrants, today);
      body.today = today;
      if (want('chart')) body.chart = chart;
      if (want('cuts')) body.cuts = buildCuts(registrants, today, chart);
      if (want('funnel')) body.funnel = buildFunnel(registrants, today, chart);
      if (want('waiting')) { if (leads) body.waiting = buildWaiting(leads); else body.unread = ['waiting']; }
    }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('Failed to build the club management numbers:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load' }, { status: err instanceof NotRead ? 503 : 500 });
  }
}
