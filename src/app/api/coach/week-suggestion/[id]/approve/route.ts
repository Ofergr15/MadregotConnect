import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { approveSuggestion, suggestGate } from '@/lib/coach/week-suggestion-server';

export const dynamic = 'force-dynamic';

// POST /api/coach/week-suggestion/:id/approve → { approved, planId, weekStart, group }
// Copies the draft into weekly_plans through the coach save (lib/plans/save-week.ts, workout library
// included) as a draft week the coach then sends. 409 not_draft / week_already_sent.
// Staff only; flag ai_week_suggest. Contract: docs/native-contracts/coach-week-suggestion.md.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await suggestGate(request, { write: true });
  if (g.denied) return g.denied;
  try {
    const { id } = await params;
    return await approveSuggestion(g, id);
  } catch (error) {
    console.error('[coach/week-suggestion/:id/approve] POST failed:', error);
    return NextResponse.json(internalErrorBody('Failed to approve the suggestion'), { status: 500 });
  }
}
