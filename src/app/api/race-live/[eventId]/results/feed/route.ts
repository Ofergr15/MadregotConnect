import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { postRaceResultsFeed } from '@/lib/race-live/results-feed';

export const dynamic = 'force-dynamic';

/**
 * POST /api/race-live/{eventId}/results/feed — staff: one results card per finisher in the club
 * feed, with the reconciled finish time (chip time when staff typed it; task 243). DRY RUN unless
 * the body says `{ "dryRun": false }`: the answer is the plan (create / update / same per runner)
 * either way. Rules in lib/race-live/results-feed.ts.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !caller.isStaff) return NextResponse.json({ error: 'Staff only' }, { status: 403 });
  const body = (await request.json().catch(() => ({}))) as { dryRun?: unknown };
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') return NextResponse.json({ error: 'dryRun must be a boolean' }, { status: 400 });
  try {
    const run = await postRaceResultsFeed(createServerClient(), eventId, { dryRun: body.dryRun !== false });
    return NextResponse.json(run, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[race-live/results/feed] failed', err);
    return NextResponse.json({ error: 'Failed to post results' }, { status: 500 });
  }
}
