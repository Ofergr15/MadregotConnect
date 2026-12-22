import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { isKind } from '@/lib/ai-summaries/model';
import { listForStaff, summariesGate } from '@/lib/ai-summaries/server';

export const dynamic = 'force-dynamic';

// GET /api/admin/ai-summaries[?status=draft|published&kind=…&start=YYYY-MM-DD] → { summaries }  (item 20)
// Staff only (runners 403); flag ai_week_summaries. Drafts and published, with the AI original and edit trail.
export async function GET(request: Request) {
  const g = await summariesGate(request, { staff: true });
  if (g.denied) return g.denied;
  const q = new URL(request.url).searchParams;
  const status = q.get('status');
  const kind = q.get('kind');
  const start = q.get('start');
  if ((status && status !== 'draft' && status !== 'published') || (kind && !isKind(kind)) || (start && !isCalendarDate(start))) {
    return NextResponse.json({ error: 'bad filter', code: 'bad_request' }, { status: 400 });
  }
  try {
    return await listForStaff(g.db, { status, kind: kind && isKind(kind) ? kind : null, start }, g.settings);
  } catch (error) {
    console.error('[admin/ai-summaries] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to list summaries'), { status: 500 });
  }
}
