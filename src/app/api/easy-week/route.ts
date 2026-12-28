import { NextResponse } from 'next/server';
import { authError, requireAthlete } from '@/lib/auth-session';
import { errorCode } from '@/lib/errors/swallowed';
import { ownEasyWeek } from '@/lib/plans/easy-week-server';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * The runner's own card above the week: are they on an easy week that staff gave them, and from when. Always about the caller; no id is taken. The
 * day staff look again is not told, and neither is a reason. GET -> { on, from }, and only while it is so: `back` with `backOnWatch` on the first
 * day the pack's workouts are theirs again, `noRuns: { from, to }` when nothing is written for them from this week on.
 */
export async function GET(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);
  try {
    return NextResponse.json(await ownEasyWeek(createServerClient(), auth.user.athleteId), { headers: NO_STORE });
  } catch (err) {
    console.error('[easy-week] not read:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read', code: 'not_read' }, { status: 503, headers: NO_STORE });
  }
}
