import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { publishedFor, pushSummary, retryPush, withSentBefore } from '@/lib/plan-builder/server';
import { NOW_SEND_BUDGET_SEC } from '@/lib/plan-builder/constants';
import { badWeek, fail, gate } from '@/lib/plan-builder/route-helpers';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';
type P = { params: Promise<{ week: string }> };

async function published(week: string, who: string | null) {
  const db = createServerClient();
  return { db, v: await publishedFor(db, week, who) };
}

/** GET → { versionId, sent, failed, reconnect, backoff, pending, before?: { runners, version, at }, athletes:[{athleteId,name,state,errorCode,attempts,retryAt}] } */
export async function GET(req: NextRequest, { params }: P) {
  const { denied, who } = await gate(req);
  if (denied) return denied;
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  try {
    const { db, v } = await published(week, who);
    if (!v) return NextResponse.json({ error: 'not published' }, { status: 404 });
    return NextResponse.json(await withSentBefore(db, v, await pushSummary(db, v.id)));
  } catch (e) { return fail(e, 'push status failed'); }
}

/** POST { athleteIds?: string[] } → retry (all non-sent when omitted) → same shape as GET */
export async function POST(req: NextRequest, { params }: P) {
  const until = Date.now() + NOW_SEND_BUDGET_SEC * 1000;
  const { denied, who } = await gate(req);
  if (denied) return denied;
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  try {
    const { athleteIds } = await req.json().catch(() => ({}));
    const { db, v } = await published(week, who);
    if (!v) return NextResponse.json({ error: 'not published' }, { status: 404 });
    return NextResponse.json(await withSentBefore(db, v, await retryPush(db, v.id, Array.isArray(athleteIds) ? athleteIds.map(String) : null, { until })));
  } catch (e) { return fail(e, 'push retry failed'); }
}
