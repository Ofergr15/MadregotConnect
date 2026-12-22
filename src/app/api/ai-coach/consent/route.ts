import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { aiCoachGate, coachErr, giveConsent, ownChatGate, withdrawConsent } from '@/lib/ai-coach/service';

export const dynamic = 'force-dynamic';

// POST /api/ai-coach/consent { adult: true } → 204. The caller confirms being 18 or over and accepts the one-time
// notice that their own runs are sent to an AI provider to answer their questions. Same gate as /api/ai-coach (flag, no youth, no view-as). Migration 423.
// Without `adult: true` → 400 `adult_required`, nothing stored.
//
// DELETE /api/ai-coach/consent[?deleteChat=1] → 204. The caller withdraws; with deleteChat the chat goes too. Own rows
// only, and open even when the chat is closed to them: what was given can always be taken back.

export async function POST(request: Request) {
  try {
    const g = await aiCoachGate(request);
    if (g.denied) return g.denied;
    const body = (await request.json().catch(() => null)) as { adult?: unknown } | null;
    if (body?.adult !== true) return coachErr(400, 'adult_required', 'Confirm being 18 or over');
    await giveConsent(g.db, g.athleteId);
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (isMissingTable(error)) return coachErr(503, 'unavailable', 'The AI coach is not set up yet');
    console.error('[ai-coach] consent failed:', error);
    return NextResponse.json(internalErrorBody('Failed to save consent'), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const g = await ownChatGate(request);
    if (g.denied) return g.denied;
    await withdrawConsent(g.db, g.athleteId, { deleteChat: new URL(request.url).searchParams.get('deleteChat') === '1' });
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (isMissingTable(error)) return coachErr(503, 'unavailable', 'The AI coach is not set up yet');
    console.error('[ai-coach] withdraw failed:', error);
    return NextResponse.json(internalErrorBody('Failed to withdraw consent'), { status: 500 });
  }
}
