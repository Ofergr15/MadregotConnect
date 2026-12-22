import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { packEasyPace, packPeriodParam, packWindow } from '@/lib/profile/pack-standing';
import { loadPackContext, markEasyRuns } from '@/lib/profile/pack-standing-server';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

// GET /api/athletes/[id]/pack-easy-pace?period=week|month|quarter|year — Profile v5, דבוקה
// "הקצב הקל שלך באמצע הדבוקה" (CLAUDE.md "Recorded exposure change, 2026-12-19").
//
// Gate: the athlete themself, staff or a super user — their OWN pack only. Teammates' easy paces
// come back as unnamed, sorted dots plus min / max / median and how many are faster; a teammate
// who hides pace is not in any of them, nor is any run whose pace was hidden on the share sheet
// (fail closed). Under MIN_STRIP_DOTS teammates with an easy pace: `dots: []` (the block hides).
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied } = await requireCallerForAthlete(request, id);
  if (denied) return denied;

  const period = packPeriodParam(new URL(request.url).searchParams.get('period'));
  try {
    const db = createServerClient();
    const window = packWindow(israelToday(), period);
    const ctx = await loadPackContext(db, id, window);
    if (!ctx) return NextResponse.json({ error: 'No pack', code: 'not_found' }, { status: 404 });
    const runs = await markEasyRuns(db, ctx.runs, id, window.from);
    return NextResponse.json({
      athleteId: id,
      packIndex: ctx.packIndex,
      period,
      ...packEasyPace({ viewerId: id, members: ctx.members, runs, window }),
    });
  } catch (err) {
    console.error('[pack-easy-pace] failed:', err);
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}
