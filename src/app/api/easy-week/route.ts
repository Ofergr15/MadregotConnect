import { NextResponse } from 'next/server';
import { authError, requireAthlete } from '@/lib/auth-session';
import { errorCode } from '@/lib/errors/swallowed';
import { ownEasyWeek } from '@/lib/plans/easy-week-server';
import { ownWeekNotSet } from '@/lib/plans/injured-pack-server';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * The runner's own card above the week: are they on an easy week that staff gave them, and from when. Always about the caller; no id is taken. The
 * day staff look again is not told, and neither is a reason. GET -> { on, from }, and only while it is so: `back` with `backOnWatch` on the first
 * day the pack's workouts are theirs again, `noRuns: { from, to }` when nothing is written for them from this week on. With `injured_pack` on for them
 * also `notSet: { from, to, writeTo }`: staff have not set this week yet, and the name of who put them on it, null = not known.
 */
export async function GET(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);
  try {
    const db = createServerClient();
    const own = await ownEasyWeek(db, auth.user.athleteId);
    const notSet = own.on ? await ownWeekNotSet(db, auth.user.athleteId).catch((err) => { console.error('[easy-week] whether this week is set was not read:', errorCode(err)); return null; }) : null;
    return NextResponse.json({ ...own, ...(notSet ? { notSet } : {}) }, { headers: NO_STORE });
  } catch (err) {
    console.error('[easy-week] not read:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read', code: 'not_read' }, { status: 503, headers: NO_STORE });
  }
}
