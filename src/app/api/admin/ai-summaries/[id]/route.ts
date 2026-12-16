import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { editDraft, summariesGate } from '@/lib/ai-summaries/server';

export const dynamic = 'force-dynamic';

// PUT /api/admin/ai-summaries/:id { content } → { summary }  (item 20, flag ai_week_summaries)
// A coach edits a DRAFT's text. The AI original stays as it was; the edit, who and when are stored beside it.
// Staff only; refused in view-as; 409 not_draft once published. Contract: docs/native-contracts/ai-summaries.md.
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await summariesGate(request, { staff: true, write: true });
  if (g.denied) return g.denied;
  try {
    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    return await editDraft(g.db, id, await request.json().catch(() => null), g.caller.athleteId, g.settings);
  } catch (error) {
    console.error('[admin/ai-summaries/:id] PUT failed:', error);
    return NextResponse.json(internalErrorBody('Failed to save the summary'), { status: 500 });
  }
}
