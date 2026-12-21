import { NextResponse } from 'next/server';
import { GET as weekBoard } from '@/app/api/academy/week-board/route';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { parseAthleteIds, WEEK_BOARDS_CONCURRENCY, WEEK_BOARDS_MAX } from '@/lib/academy/week-boards';
import { pool } from '@/lib/photos/pool';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/week-boards?athleteIds=a,b,…&weekStart=YYYY-MM-DD — D-04.
 *
 * Screen 7's week grid: the boards of up to 40 trainees in one round trip. Each board is
 * GET /api/academy/week-board's own answer for that athlete, built with this request's
 * headers (lib/academy/week-boards.ts), so the payload of `boards[id]` is byte-for-byte the
 * single route's and the gate is its `mayCoach`.
 *
 * 200 `{ boards: { [athleteId]: WeekBoard }, failed: { [athleteId]: status } }`. A trainee
 * the caller may not coach is in `failed` (403); one board failing never fails the rest.
 * WHO: any verified caller; each board is gated by the single route.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const ids = parseAthleteIds(searchParams.get('athleteIds'));
  if (!ids.length) return NextResponse.json({ error: 'athleteIds is required' }, { status: 400 });
  if (ids.length > WEEK_BOARDS_MAX) {
    return NextResponse.json({ error: `at most ${WEEK_BOARDS_MAX} athleteIds` }, { status: 400 });
  }
  const { denied } = await resolveVerifiedCaller(request);
  if (denied) return denied;

  const weekStart = searchParams.get('weekStart');
  const answers = await pool(ids, WEEK_BOARDS_CONCURRENCY, async (id) => {
    const url = new URL('/api/academy/week-board', request.url);
    url.searchParams.set('athleteId', id);
    if (weekStart) url.searchParams.set('weekStart', weekStart);
    try {
      const res = await weekBoard(new Request(url, { headers: request.headers }));
      return { id, status: res.status, body: res.ok ? await res.json() : null };
    } catch {
      return { id, status: 500, body: null };
    }
  });

  const boards: Record<string, unknown> = {};
  const failed: Record<string, number> = {};
  for (const a of answers) {
    if (a.status === 200 && a.body) boards[a.id] = a.body;
    else failed[a.id] = a.status;
  }
  return NextResponse.json({ boards, failed }, { headers: { 'Cache-Control': 'private, no-store' } });
}
