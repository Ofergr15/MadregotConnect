import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { parseAsk } from '@/lib/ai-coach/guard';
import { defaultCoachModel } from '@/lib/ai-coach/model';
import { aiCoachGate, askCoach, clearThread, coachErr, readThread } from '@/lib/ai-coach/service';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// GET    /api/ai-coach            → { consent, messages, questionsLeft, perDay }   the caller's own chat
// POST   /api/ai-coach { text }   → 200 { reply, questionsLeft } | 409 consent_required / busy | 429 limits
// DELETE /api/ai-coach            → 204   clears the caller's own chat (consent stays)
//
// Flag `ai_personal_chat` (per caller, off → 404 feature_off), migration 423 (before it → 503 unavailable).
// Identity is the session only; the body is `{ text }` and nothing else. Guardrails: lib/ai-coach, docs/ai-coach-chat.md.

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const unavailable = () => coachErr(503, 'unavailable', 'The AI coach is not set up yet');

export async function GET(request: Request) {
  try {
    const g = await aiCoachGate(request);
    if (g.denied) return g.denied;
    return NextResponse.json(await readThread(g.db, g.athleteId, new Date()), { headers: NO_STORE });
  } catch (error) {
    if (isMissingTable(error)) return unavailable();
    console.error('[ai-coach] GET failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the chat'), { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const g = await aiCoachGate(request);
    if (g.denied) return g.denied;
    const v = parseAsk(await request.json().catch(() => null));
    if (!v.ok) return coachErr(400, v.code, v.error);
    const r = await askCoach({ db: g.db, athleteId: g.athleteId, text: v.text, model: defaultCoachModel() });
    return NextResponse.json(r.body, { status: r.status, headers: { ...NO_STORE, ...(r.headers || {}) } });
  } catch (error) {
    if (isMissingTable(error)) return unavailable();
    console.error('[ai-coach] POST failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to answer'), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const g = await aiCoachGate(request);
    if (g.denied) return g.denied;
    await clearThread(g.db, g.athleteId);
    return new Response(null, { status: 204, headers: NO_STORE });
  } catch (error) {
    if (isMissingTable(error)) return unavailable();
    console.error('[ai-coach] DELETE failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to clear the chat'), { status: 500 });
  }
}
