import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { readLatest, summariesGate } from '@/lib/ai-summaries/server';

export const dynamic = 'force-dynamic';

// GET /api/ai-summaries/latest?scope=me|pack&period=week|month → { summary | null }  (item 20, ai_week_summaries)
// The caller's OWN latest published personal summary, or their OWN pack's (athletes.group_id off the session).
// No athlete or pack id is accepted: nobody can ask for someone else's. Drafts never show here, staff included.
// A youth caller always gets null for scope=pack. Contract: docs/native-contracts/ai-summaries.md.
export async function GET(request: Request) {
  const g = await summariesGate(request);
  if (g.denied) return g.denied;
  const q = new URL(request.url).searchParams;
  const scope = q.get('scope') ?? 'me';
  const period = q.get('period') ?? 'week';
  if ((scope !== 'me' && scope !== 'pack') || (period !== 'week' && period !== 'month')) {
    return NextResponse.json({ error: 'scope must be me|pack and period week|month', code: 'bad_request' }, { status: 400 });
  }
  try {
    return await readLatest(g, scope, period);
  } catch (error) {
    console.error('[ai-summaries/latest] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to read the summary'), { status: 500 });
  }
}
