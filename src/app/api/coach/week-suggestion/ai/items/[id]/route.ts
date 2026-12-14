import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { aiSuggestGate, patchItem } from '@/lib/coach/ai-week-suggestion-server';

export const dynamic = 'force-dynamic';

// PATCH /api/coach/week-suggestion/ai/items/:id { action: 'edit', workout } | { action: 'reject' } → { item }
// A draft item only (409 not_draft once decided); nothing reaches weekly_plans.
// Staff only; flag ai_week_suggest_llm. Contract: docs/native-contracts/coach-ai-week-suggestion.md.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await aiSuggestGate(request, { write: true });
  if (g.denied) return g.denied;
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    return await patchItem(g, id, body);
  } catch (error) {
    console.error('[coach/week-suggestion/ai/items/:id] PATCH failed:', error);
    return NextResponse.json(internalErrorBody('Failed to update the item'), { status: 500 });
  }
}
