import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { weekChoiceOf } from '@/lib/week-choice';
import { MIN_RANKED, countedMembers, packMetricParam, packPeriodParam, packRank, packWindow, packWindowLabels } from '@/lib/profile/pack-standing';
import { loadPackContext, packStandingOn } from '@/lib/profile/pack-standing-server';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/athletes/[id]/pack-rank?period=week|month|quarter|year&metric=km|runs — Profile v5,
// דבוקה: the athlete's place in their OWN pack (CLAUDE.md "Recorded exposure change, 2026-12-24").
//
// Gate: the athlete themself, staff or a super user (requireCallerForAthlete), so a member only
// ever reads their own pack. The answer is the athlete's own place and value plus counts —
// members, the leader's value, the median, the gaps to the places above and below. No row list,
// nobody named, never a pace. Teammates hiding pace or off the boards (`leaderboard_opt_out`)
// are not counted, nor is a teammate's run marked "רק אני". Under 4 counted members: 404 `too_few`. `metric=attendance` is not served
// yet: 400. Server switch `pack_standing` (club scope, default off): off = 404 `not_found`.
// `week=plan`: the periods are Sunday to Saturday weeks, and the answer says `weekStartsOn: "sunday"` (lib/week-choice.ts).
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied } = await requireCallerForAthlete(request, id);
  if (denied) return denied;

  const db = createServerClient();
  if (!(await packStandingOn(db))) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

  const q = new URL(request.url).searchParams;
  const metric = packMetricParam(q.get('metric'));
  if (!metric) return NextResponse.json({ error: 'metric not available', code: 'bad_request' }, { status: 400 });
  const period = packPeriodParam(q.get('period'));
  const choice = weekChoiceOf(request);
  try {
    const window = packWindow(israelToday(), period, choice.startDay);
    const ctx = await loadPackContext(db, id, window.previousFrom);
    if (!ctx) return NextResponse.json({ error: 'No pack', code: 'not_found' }, { status: 404 });
    // The app hides the card on a 404.
    if (countedMembers(ctx.members, id).length < MIN_RANKED) return NextResponse.json({ error: 'Too few members', code: 'not_found', reason: 'too_few' }, { status: 404 });
    return NextResponse.json({
      athleteId: id,
      packIndex: ctx.packIndex,
      period,
      metric,
      ...packWindowLabels(window),
      ...packRank({ viewerId: id, members: ctx.members, runs: ctx.runs, metric, window }),
      ...choice.echo,
    });
  } catch (err) {
    console.error('[pack-rank] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}
