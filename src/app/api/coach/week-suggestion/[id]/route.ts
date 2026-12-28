import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { saveSuggestion, suggestGate } from '@/lib/coach/week-suggestion-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// PUT /api/coach/week-suggestion/:id { workouts } → { suggestion }
// The coach's edits to the draft. Still a draft — nothing reaches weekly_plans until the approve.
// Staff only; flag ai_week_suggest; 409 not_draft once approved. Contract: docs/native-contracts/coach-week-suggestion.md.
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await suggestGate(request, { write: true });
  if (g.denied) return g.denied;
  try {
    const { id } = await params;
    return await saveSuggestion(g, id, await request.json().catch(() => null));
  } catch (error) {
    console.error('[coach/week-suggestion/:id] PUT failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save the suggestion'), { status: 500 });
  }
}
