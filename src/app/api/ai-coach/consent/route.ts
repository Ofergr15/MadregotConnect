import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { aiCoachGate, coachErr, giveConsent } from '@/lib/ai-coach/service';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// POST /api/ai-coach/consent → 204. The caller accepts the one-time notice that their own runs are sent to an AI
// provider to answer their questions. Same gate as /api/ai-coach (flag, no youth, no view-as). Migration 423.

export async function POST(request: Request) {
  try {
    const g = await aiCoachGate(request);
    if (g.denied) return g.denied;
    await giveConsent(g.db, g.athleteId);
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (isMissingTable(error)) return coachErr(503, 'unavailable', 'The AI coach is not set up yet');
    console.error('[ai-coach] consent failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save consent'), { status: 500 });
  }
}
