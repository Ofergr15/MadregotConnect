import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireSession, authError } from '@/lib/auth-session';
import { readWellnessNights } from '@/lib/wellness/read';
import { readOwnMaxHr } from '@/lib/wellness/max-hr';

/** Longest range one call may ask for (was 31; 56 = eight weeks, 30.12). */
const MAX_DAYS = 56;

export const dynamic = 'force-dynamic';

/**
 * GET /api/wellness?days=8 — the caller's OWN nights (sleep + resting HR, #69), up to 56 days, and `maxHr` ({ profileBpm, observedBpm }, own runs).
 * Self only: the athlete comes off the session, never the query string.
 */
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const athleteId = auth.user.athleteId;
  // "View as": the id is the viewed person's, and the nights are for nobody but them.
  if (!athleteId || auth.user.viewingAsBy) return NextResponse.json({ nights: [], maxHr: null });

  const days = Math.min(Math.max(Number(new URL(request.url).searchParams.get('days')) || 8, 1), MAX_DAYS);
  const db = createServerClient();
  const [nights, maxHr] = await Promise.all([readWellnessNights(db, athleteId, days), readOwnMaxHr(db, athleteId)]);
  return NextResponse.json({ nights, maxHr }, { headers: { 'Cache-Control': 'private, no-store' } });
}
