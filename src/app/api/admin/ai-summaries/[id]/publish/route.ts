import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { publish, summariesGate } from '@/lib/ai-summaries/server';

export const dynamic = 'force-dynamic';

// POST /api/admin/ai-summaries/:id/publish → { summary }  (item 20, flag ai_week_summaries)
// Publishes a draft: from now on its athlete (personal) or its pack's members (pack) can read it. Sends no push
// and writes no feed item. Staff only; refused in view-as; 409 not_draft if already published.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await summariesGate(request, { staff: true, write: true });
  if (g.denied) return g.denied;
  try {
    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    return await publish(g.db, id, g.caller.athleteId, g.settings);
  } catch (error) {
    console.error('[admin/ai-summaries/:id/publish] POST failed:', error);
    return NextResponse.json(internalErrorBody('Failed to publish the summary'), { status: 500 });
  }
}
