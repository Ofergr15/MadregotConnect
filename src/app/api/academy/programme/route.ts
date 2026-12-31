import { after } from 'next/server';
import { act } from '@/lib/academy/programme/actions';
import { RevChanged, anySaved, isPublishing, readingCut, saveDraftDoc, startDraft, type DraftRow } from '@/lib/academy/programme/draft';
import { activeBands } from '@/lib/academy/programme/people';
import { runReading } from '@/lib/academy/programme/read';
import { answer, isWeek, load, notRead, programmeGate, refuse, show } from '@/lib/academy/programme/route-gate';
import { lineReader } from '@/lib/academy/one-line-reader';
import { readableType, unreadableFile } from '@/lib/ai/media-type';

export const dynamic = 'force-dynamic';
// The reading of a photo runs after the reply, inside this.
export const maxDuration = 300;

const MOST_TEXT = 30_000;

/**
 * One programme for the academy, level after level (drawing 156, switch `academy_one_programme`, off).
 * The contract, with every answer and code: docs/contracts/academy-one-programme.md. Nothing here reaches a trainee: only ./publish does.
 *
 *   GET    ?week=                                  the draft, its levels, and who will get it
 *   POST   { week, text?, image?, replace? }       reads a plan (202, `state: "reading"`)
 *   PUT    { week, rev, action, … }                answer | approve | edit | mark | take_from | leave_out | place
 *   DELETE ?week=&rev=                             start over: the draft is cancelled, not deleted
 */
export async function GET(req: Request) {
  const g = await programmeGate(req);
  if (g.denied) return g.denied;
  const week = new URL(req.url).searchParams.get('week');
  if (!isWeek(week)) return refuse(400, 'bad_week');
  try {
    const { row, scope } = await load(g, week);
    return await answer(week, row, scope);
  } catch (e) { return notRead(e); }
}

/** Why this draft can not be changed now, or null. */
function closed(row: DraftRow): Response | null {
  return isPublishing(row.result) ? refuse(409, 'publishing') : null;
}

export async function POST(req: Request) {
  const g = await programmeGate(req);
  if (g.denied) return g.denied;
  const body = await req.json().catch(() => null) as { week?: unknown; text?: unknown; image?: unknown; replace?: unknown } | null;
  if (!isWeek(body?.week)) return refuse(400, 'bad_week');
  const week = body.week;
  const text = typeof body.text === 'string' ? body.text.trim() : '', image = typeof body.image === 'string' ? body.image : '';
  if (!text === !image || text.length > MOST_TEXT) return refuse(400, 'bad_body');
  let kind: 'text' | 'image' | 'pdf' = 'text';
  if (image) {
    try { kind = readableType(image) === 'application/pdf' ? 'pdf' : 'image'; } catch (e) {
      const file = unreadableFile(e);
      if (file) return refuse(file.status, file.code, { error: file.message });
      throw e;
    }
  }
  try {
    const { row, scope } = await load(g, week);
    if (row) {
      const no = closed(row);
      if (no) return no;
      if (anySaved(row.result)) return refuse(409, 'already_published', { state: await show(week, row, scope) });
      // A reading that failed left nothing to lose.
      if (body.replace !== true && row.status !== 'failed' && !readingCut(row)) return refuse(409, 'draft_exists', { state: await show(week, row, scope) });
      await saveDraftDoc(g.db, row, row.result, 'cancelled');
    }
    const [bands, reader] = await Promise.all([activeBands(g.db), lineReader(() => g.db)]);
    const next = await startDraft(g.db, g.me, week, { kind, text: text || null });
    after(() => runReading(g.db, next, { text: text || undefined, image: image || undefined }, bands.map((b) => b.number), reader));
    return await answer(week, next, scope, 202);
  } catch (e) { return e instanceof RevChanged ? refuse(409, 'rev_changed') : notRead(e); }
}

export async function PUT(req: Request) {
  const g = await programmeGate(req);
  if (g.denied) return g.denied;
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!isWeek(body?.week)) return refuse(400, 'bad_week');
  const week = body.week;
  if (typeof body.rev !== 'number') return refuse(400, 'bad_body');
  try {
    const { row, scope } = await load(g, week);
    if (!row || row.status !== 'done') return refuse(404, 'no_draft');
    const no = closed(row);
    if (no) return no;
    if (String(body.rev) !== row.result.rev) return refuse(409, 'rev_changed', { state: await show(week, row, scope) });
    const out = act(row.result, body, scope.bands.map((b) => b.number));
    if ('refused' in out) return refuse(out.refused.status, out.refused.code, out.refused.more);
    return await answer(week, await saveDraftDoc(g.db, row, out.doc), scope);
  } catch (e) { return e instanceof RevChanged ? changed(g, week) : notRead(e); }
}

export async function DELETE(req: Request) {
  const g = await programmeGate(req);
  if (g.denied) return g.denied;
  const q = new URL(req.url).searchParams, week = q.get('week'), rev = q.get('rev');
  if (!isWeek(week)) return refuse(400, 'bad_week');
  try {
    const { row, scope } = await load(g, week);
    if (!row) return refuse(404, 'no_draft');
    const no = closed(row);
    if (no) return no;
    if (rev !== row.result.rev) return refuse(409, 'rev_changed', { state: await show(week, row, scope) });
    if (anySaved(row.result)) return refuse(409, 'already_published');
    await saveDraftDoc(g.db, row, row.result, 'cancelled');
    return await answer(week, null, scope);
  } catch (e) { return e instanceof RevChanged ? changed(g, week) : notRead(e); }
}

/** Somebody saved between the read and the write. */
async function changed(g: Parameters<typeof load>[0], week: string): Promise<Response> {
  try {
    const { row, scope } = await load(g, week);
    return refuse(409, 'rev_changed', { state: await show(week, row, scope) });
  } catch (e) { return notRead(e); }
}
