import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { coachQueueGate, NO_STORE, tableMissing } from '@/lib/youth/coach-queue-server';
import { UUID_RE, YOUTH_QUEUE_COLUMNS, YOUTH_QUEUE_TABLE, parseActionBody, toQueueItem, type QueueRow } from '@/lib/youth/coach-queue';
import { youthErr } from '@/lib/youth/messages-server';

export const dynamic = 'force-dynamic';

// POST /api/youth/registrations/{id}/hold — the youth coach puts a new registration on hold (Y4): it stays
// in the queue as `held` (holdReason `coach`) until approved. Idempotent on a held one; an approved or
// declined one is 409 not_open. The youth coach or an admin (Y8); flag `youth_u21`.
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const g = await coachQueueGate(request, true);
    if (g.denied) return g.denied;
    const { id } = await ctx.params;
    if (!UUID_RE.test(id)) return youthErr(404, 'not_found');
    if (!parseActionBody(await request.json().catch(() => undefined), [])) return youthErr(400, 'bad_request', 'no body keys');

    const { data: row, error } = await g.db.from(YOUTH_QUEUE_TABLE).select(YOUTH_QUEUE_COLUMNS).eq('id', id).maybeSingle<QueueRow>();
    if (error) {
      if (tableMissing(error)) return youthErr(503, 'unavailable');
      throw error;
    }
    if (!row) return youthErr(404, 'not_found');
    if (row.status === 'reviewed') return NextResponse.json({ item: toQueueItem(row) }, { headers: NO_STORE });
    if (row.status !== 'pending_review') return youthErr(409, 'not_open', undefined, { item: toQueueItem(row) }, NO_STORE);

    const { data: updated, error: upErr } = await g.db.from(YOUTH_QUEUE_TABLE)
      .update({ status: 'reviewed', updated_at: new Date().toISOString() })
      .eq('id', id).eq('status', 'pending_review')
      .select(YOUTH_QUEUE_COLUMNS).maybeSingle<QueueRow>();
    if (upErr) throw upErr;
    if (!updated) return youthErr(409, 'not_open');
    return NextResponse.json({ item: toQueueItem(updated) }, { headers: NO_STORE });
  } catch (error) {
    console.error('[youth/registrations] hold failed:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json(internalErrorBody('Failed to hold'), { status: 500 });
  }
}
