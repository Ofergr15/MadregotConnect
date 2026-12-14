import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { israelToday } from '@/lib/utils';
import { defaultPeriod, isKind, isPackKind, periodFrom } from '@/lib/ai-summaries/model';
import { generate, summariesGate } from '@/lib/ai-summaries/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// POST /api/admin/ai-summaries/generate { kind, athleteId | packId, start?, force? } → { summary, generated }
// (item 20, flag ai_week_summaries). Staff only; refused in view-as. Builds the DRAFT for one subject and period
// (week = Monday start, month = the 1st; default = this week / last month). The cost guard: one generation per
// subject per period — a second call returns the stored draft with no model call unless `force: true`
// (draft only, ≤ 5 in all). Model claude-haiku-4-5; an invalid or failed answer → the non-AI template.
// Nothing is published here. Contract: docs/native-contracts/ai-summaries.md.
export async function POST(request: Request) {
  const g = await summariesGate(request, { staff: true, write: true });
  if (g.denied) return g.denied;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const bad = (m: string) => NextResponse.json({ error: m, code: 'bad_request' }, { status: 400 });
  if (!body || typeof body !== 'object') return bad('body must be an object');
  if (!isKind(body.kind)) return bad('kind must be personal_week|pack_week|personal_month|pack_month');
  const kind = body.kind;
  const subjectId = isPackKind(kind) ? body.packId : body.athleteId;
  if (typeof subjectId !== 'string' || !UUID.test(subjectId)) return bad(isPackKind(kind) ? 'packId is required' : 'athleteId is required');
  if (body.force != null && typeof body.force !== 'boolean') return bad('force must be true or false');
  let period = defaultPeriod(kind, israelToday());
  if (body.start != null) {
    const p = typeof body.start === 'string' ? periodFrom(kind, body.start) : null;
    if (!p) return bad('start must be a Monday (week) or the 1st (month), YYYY-MM-DD');
    period = p;
  }
  try {
    return await generate(g.db, { kind, subjectId, period, force: body.force === true, by: g.caller.athleteId }, g.settings);
  } catch (error) {
    console.error('[admin/ai-summaries/generate] POST failed:', error);
    return NextResponse.json(internalErrorBody('Failed to generate the summary'), { status: 500 });
  }
}
