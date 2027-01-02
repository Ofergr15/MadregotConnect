import { NextResponse } from 'next/server';
import { unstable_cache } from 'next/cache';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isTestCaller } from '@/lib/athletes/test-caller-scope';
import { rethrowIfDynamicBailout } from '@/lib/dynamic-bailout';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';
import { weekChoiceOf } from '@/lib/week-choice';
import { israelToday } from '@/lib/utils';
import { emptyBoard, monthRange, placeOf, podiumOf, weekRange, type PeriodRange } from '@/lib/club/numbers-board';
import { loadClubBoard } from '@/lib/club/numbers-board-server';

export const dynamic = 'force-dynamic';

/** One copy for the whole club for two minutes. The range is part of the key, so a new day or week is a new copy. */
const cachedBoard = unstable_cache((range: PeriodRange) => loadClubBoard(range), ['club-numbers-v2'], { revalidate: 120 });
async function boardFor(range: PeriodRange) {
  try {
    return await cachedBoard(range);
  } catch (err) {
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) return loadClubBoard(range);
    throw err;
  }
}

/** GET /api/club/numbers — the club's km of a week or a month by pack, academy track and day, its podium, and the viewer's own place. */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const params = new URL(request.url).searchParams;
    const period = params.get('period') ?? 'week';
    const choice = weekChoiceOf(request);
    const today = israelToday();
    const range = period === 'week' ? weekRange(today, choice.startDay)
      : period === 'month' ? monthRange(today, params.get('month')) : null;
    if (!range) return NextResponse.json({ error: 'bad-period', code: 'bad-period' }, { status: 400 });

    // A test account and a U21 youth see nobody of the club: no km of theirs either.
    const closed = await isTestCaller(createServerClient({ revalidateSeconds: 60 }), caller);
    const base = closed ? null : await boardFor(range);
    return NextResponse.json({
      period: range.period, today, older: range.older, newer: range.newer,
      ...(base ? base.board : emptyBoard(range)),
      podium: base ? podiumOf(base, caller?.athleteId) : [],
      mine: base ? placeOf(base, caller?.athleteId) : null,
      ...choice.echo,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    rethrowIfDynamicBailout(error);
    console.error('Club numbers error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
