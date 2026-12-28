import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { MONTH_RE } from '@/lib/coach/runner-month';
import { lastMonth, loadMonthStory } from '@/lib/month-story/server';
import { youthAthleteIds } from '@/lib/youth/world';
import { israelToday } from '@/lib/utils';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/month-story[?month=YYYY-MM] → { story } | { story: null } (no run that month)
 *
 * The caller's OWN month (lib/month-story/model.ts, W2), the last one that is over unless `month` says another. There is no
 * way to ask for somebody else's. What the runner hides on pictures is not in the answer. 404 for a youth, or when that is
 * not known, as the year's story. Behind `runner_month_story` (off by default), resolved for the caller: 404 while it is
 * off. No screen reads it yet, and nothing is sent.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const notFound = () => NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
  if (!caller.athleteId) return notFound();
  if (!(await isFeatureEnabled('runner_month_story', caller.athleteId).catch(() => false))) return notFound();
  const month = new URL(request.url).searchParams.get('month') || lastMonth();
  if (!MONTH_RE.test(month)) return NextResponse.json({ error: 'month must be YYYY-MM', code: 'bad_request' }, { status: 400 });
  if (month > israelToday().slice(0, 7)) return NextResponse.json({ error: 'month is in the future', code: 'bad_request' }, { status: 400 });
  try {
    const db = createServerClient();
    const youth = await youthAthleteIds(db);
    if (youth.failed || youth.ids.has(caller.athleteId)) return notFound();
    return NextResponse.json({ story: await loadMonthStory(db, caller.athleteId, month) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[month-story] failed:', errorCode(error));
    reportRouteError('month-story', error);
    return NextResponse.json(internalErrorBody('Failed to load the month'), { status: 500 });
  }
}
