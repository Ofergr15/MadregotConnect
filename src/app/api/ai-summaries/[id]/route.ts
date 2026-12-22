import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { readOne, summariesGate } from '@/lib/ai-summaries/server';

export const dynamic = 'force-dynamic';

// GET /api/ai-summaries/:id → { summary }  (item 20, flag ai_week_summaries; migration 418)
// One AI summary, story + regular views from the same record. A DRAFT is staff only. Published personal → that
// athlete or staff; published pack → that pack's members (never a youth caller) or staff. Anything else is 404,
// the same as an unknown id. Staff also get the AI original and the edit trail. Contract:
// docs/native-contracts/ai-summaries.md.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await summariesGate(request);
  if (g.denied) return g.denied;
  try {
    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    return await readOne(g, id);
  } catch (error) {
    console.error('[ai-summaries/:id] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to read the summary'), { status: 500 });
  }
}
