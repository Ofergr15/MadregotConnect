import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { coachQueueGate, NO_STORE, tableMissing } from '@/lib/youth/coach-queue-server';
import {
  OPEN_STATUSES, UUID_RE, YOUTH_QUEUE_COLUMNS, YOUTH_QUEUE_TABLE, approveRefusal, parseActionBody, toQueueItem, type QueueRow,
} from '@/lib/youth/coach-queue';
import { youthErr } from '@/lib/youth/messages-server';

export const dynamic = 'force-dynamic';

// POST /api/youth/registrations/{id}/approve { healthCleared?: true } — the youth coach approves (Y4).
// A registration with a red-flag health answer needs `healthCleared: true` (409 health_review_required).
// Only an open one (new or held) can be approved (409 not_open). The youth coach or an admin (Y8); flag `youth_u21`.
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const g = await coachQueueGate(request, true);
    if (g.denied) return g.denied;
    const { id } = await ctx.params;
    if (!UUID_RE.test(id)) return youthErr(404, 'not_found');
    const body = parseActionBody(await request.json().catch(() => undefined), ['healthCleared']);
    if (!body) return youthErr(400, 'bad_request', 'body: { healthCleared?: true }');

    const { data: row, error } = await g.db.from(YOUTH_QUEUE_TABLE).select(YOUTH_QUEUE_COLUMNS).eq('id', id).maybeSingle<QueueRow>();
    if (error) {
      if (tableMissing(error)) return youthErr(503, 'unavailable');
      throw error;
    }
    if (!row) return youthErr(404, 'not_found');
    const refused = approveRefusal(row, body);
    if (refused) return youthErr(409, refused, undefined, { item: toQueueItem(row) }, NO_STORE);

    // Conditional on the row still being open: a concurrent decline / approve wins, this one answers not_open.
    const { data: updated, error: upErr } = await g.db.from(YOUTH_QUEUE_TABLE)
      .update({ status: 'accepted', updated_at: new Date().toISOString() })
      .eq('id', id).in('status', OPEN_STATUSES)
      .select(YOUTH_QUEUE_COLUMNS).maybeSingle<QueueRow>();
    if (upErr) throw upErr;
    if (!updated) return youthErr(409, 'not_open');
    console.info('[youth/registrations] approved', id, 'by', g.caller.athleteId ?? 'super', body.healthCleared === true ? '(health cleared)' : '');
    return NextResponse.json({ item: toQueueItem(updated) }, { headers: NO_STORE });
  } catch (error) {
    console.error('[youth/registrations] approve failed:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json(internalErrorBody('Failed to approve'), { status: 500 });
  }
}
