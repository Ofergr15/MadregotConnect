import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { aiSuggestGate, err, generateItems, listItems, parseGroup } from '@/lib/coach/ai-week-suggestion-server';

export const dynamic = 'force-dynamic';
// One claude-haiku-4-5 call; well under this.
export const maxDuration = 60;

// GET  /api/coach/week-suggestion/ai?group=N → { group, weekStart, items: [...] } (no model call)
// POST /api/coach/week-suggestion/ai { group } → a new AI draft for next week, one item per workout
//
// Owner item 15. Staff only (requireStaffCaller → runners 403); flag ai_week_suggest_llm (off → 404);
// before migration 419 → 503. Items are drafts until the coach approves them (…/ai/approve).
// Contract: docs/native-contracts/coach-ai-week-suggestion.md.
export async function GET(request: Request) {
  const g = await aiSuggestGate(request);
  if (g.denied) return g.denied;
  const group = parseGroup(new URL(request.url).searchParams.get('group'));
  if (!group) return err(400, 'bad_request', 'group must be 1, 2 or 3');
  try {
    return await listItems(g, group);
  } catch (error) {
    console.error('[coach/week-suggestion/ai] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to read the AI suggestion'), { status: 500 });
  }
}

export async function POST(request: Request) {
  const g = await aiSuggestGate(request, { write: true });
  if (g.denied) return g.denied;
  const body = await request.json().catch(() => null);
  const group = parseGroup(body && typeof body === 'object' ? String((body as { group?: unknown }).group ?? '') : null);
  if (!group) return err(400, 'bad_request', 'group must be 1, 2 or 3');
  try {
    return await generateItems(g, group);
  } catch (error) {
    console.error('[coach/week-suggestion/ai] POST failed:', error);
    return NextResponse.json(internalErrorBody('Failed to build the AI suggestion'), { status: 500 });
  }
}
