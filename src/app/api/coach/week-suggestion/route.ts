import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, getSuggestion, parseGroup, suggestGate } from '@/lib/coach/week-suggestion-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/coach/week-suggestion?group=N → { suggestion: { id, group, weekStart, workouts, basis } | null }
//
// Roi 12.12 item 12 (option a), native r-ai-suggest. Next week's DRAFT for pack N (1–3), built
// deterministically from the pack's last 4 sent weeks + completion (no LLM) and stored on first ask.
// Staff only (requireStaffCaller → runners 403); flag ai_week_suggest (off → 404). Before migration 409 → 503.
// Contract: docs/native-contracts/coach-week-suggestion.md.
export async function GET(request: Request) {
  const g = await suggestGate(request);
  if (g.denied) return g.denied;
  const group = parseGroup(new URL(request.url).searchParams.get('group'));
  if (!group) return err(400, 'bad_request', 'group must be 1, 2 or 3');
  try {
    return await getSuggestion(g, group);
  } catch (error) {
    console.error('[coach/week-suggestion] GET failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to build the suggestion'), { status: 500 });
  }
}
