import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { checkRun, isRacePaceCourse, MAX_RUNS_PER_HOUR } from '@/lib/games/race-pace/scores';
import { checkRunToken, signRunToken } from '@/lib/games/race-pace/run-token';
import { personalBestOf, readBests, runsInLastHour, saveRun, secondsSinceLastRun, tableMissing } from '@/lib/games/race-pace/server';

export const dynamic = 'force-dynamic';

/**
 * Race Pace, the club's running game (flag `race_pace_game`, resolved for the caller; off = 404).
 *
 * GET  ?course=yarkon|valencia → { course, personalBest, clubBest: { name, meters } | null, board: [...], runToken }
 *      Any verified member whose flag is on. The board names members, so it goes through callerVisibility:
 *      test accounts, unapproved runners and the U21 youth world are hidden exactly as on every other board.
 * POST { course, meters, durationMs, gelsUsed, runToken } → the same body plus `newPersonalBest` (this run beat the caller's
 *      saved best on that course), after the run is saved. Refused in view-as. A run must fit what the game can do
 *      in the time played (400 `invalid_run`), and a runner saves a limited number of runs an hour (429).
 *      `runToken` is the one the game held when the run started (from the last GET or POST); a run may not claim more
 *      play time than has passed since it was handed out (400 `invalid_run_token`). Each answer hands out a fresh one.
 *
 * 503 `not_set_up` while migration 467 is unapplied: the game still plays, nothing is saved.
 */

async function gate(req: NextRequest) {
  const { denied, caller } = await resolveVerifiedCaller(req);
  if (denied) return { denied, caller };
  const db = createServerClient();
  if (!(await isFeatureEnabled('race_pace_game', caller.athleteId, db))) {
    return { denied: NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 }), caller };
  }
  return { denied: null, caller, db };
}

const notSetUp = () => NextResponse.json({ error: 'not set up', code: 'not_set_up' }, { status: 503 });

export async function GET(req: NextRequest) {
  try {
    const g = await gate(req);
    if (g.denied) return g.denied;
    const course = new URL(req.url).searchParams.get('course');
    if (!isRacePaceCourse(course)) return NextResponse.json({ error: 'course must be yarkon or valencia', code: 'invalid_course' }, { status: 400 });
    const bests = await readBests(g.db!, course, { athleteId: g.caller.athleteId, isStaff: g.caller.isStaff || g.caller.isSuperUser });
    if (bests === 'missing') return notSetUp();
    return NextResponse.json({ ...bests, runToken: signRunToken(g.caller.athleteId) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error: unknown) {
    console.error('race-pace GET failed', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'failed', code: 'server_error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const g = await gate(req);
    if (g.denied) return g.denied;
    if (g.caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
    const me = g.caller.athleteId;
    if (!me) return NextResponse.json({ error: 'no athlete profile', code: 'no_athlete' }, { status: 403 });
    const body = await req.json().catch(() => null);
    const check = checkRun(body);
    if (!check.ok) return NextResponse.json({ error: `invalid ${check.error}`, code: 'invalid_run' }, { status: 400 });
    const mark = checkRunToken((body as { runToken?: unknown }).runToken, me, check.run.durationMs);
    if (!mark.ok) return NextResponse.json({ error: `invalid ${mark.error}`, code: 'invalid_run_token' }, { status: 400 });
    const db = g.db!;
    let before: number | null;
    try {
      const [since, lastHour] = await Promise.all([secondsSinceLastRun(db, me), runsInLastHour(db, me)]);
      if ((since !== null && since < 3) || lastHour >= MAX_RUNS_PER_HOUR) {
        return NextResponse.json({ error: 'too soon', code: 'rate_limited' }, { status: 429 });
      }
      before = await personalBestOf(db, me, check.run.course);
      await saveRun(db, me, check.run);
    } catch (e) {
      if (tableMissing(e as { code?: string })) return notSetUp();
      throw e;
    }
    const bests = await readBests(db, check.run.course, { athleteId: me, isStaff: g.caller.isStaff || g.caller.isSuperUser });
    if (bests === 'missing') return notSetUp();
    return NextResponse.json({ ...bests, newPersonalBest: check.run.meters > (before ?? 0), runToken: signRunToken(me) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error: unknown) {
    console.error('race-pace POST failed', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'failed', code: 'server_error' }, { status: 500 });
  }
}
