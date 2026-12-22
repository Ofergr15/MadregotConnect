import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { aiSuggestGate, approveItems } from '@/lib/coach/ai-week-suggestion-server';

export const dynamic = 'force-dynamic';

// POST /api/coach/week-suggestion/ai/approve { itemIds } → { approved, planId, weekStart, group, status: 'draft' }
// Exactly the listed draft items go into that pack's week through the coach save (lib/plans/save-week.ts), as a
// DRAFT week the coach then sends from the plan builder. No push, feed post, notification or watch sync here.
// 409 not_draft / week_already_sent. Staff only; flag ai_week_suggest_llm. Contract: docs/native-contracts/coach-ai-week-suggestion.md.
export async function POST(request: Request) {
  const g = await aiSuggestGate(request, { write: true });
  if (g.denied) return g.denied;
  try {
    const body = await request.json().catch(() => null);
    return await approveItems(g, body);
  } catch (error) {
    console.error('[coach/week-suggestion/ai/approve] POST failed:', error);
    return NextResponse.json(internalErrorBody('Failed to approve the items'), { status: 500 });
  }
}
