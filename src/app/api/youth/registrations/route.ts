import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { coachQueueGate, NO_STORE, tableMissing } from '@/lib/youth/coach-queue-server';
import { OPEN_STATUSES, YOUTH_QUEUE_COLUMNS, YOUTH_QUEUE_TABLE, toQueueItem, type QueueRow } from '@/lib/youth/coach-queue';
import { youthErr } from '@/lib/youth/messages-server';

export const dynamic = 'force-dynamic';

// GET /api/youth/registrations[?status=open|all] — the youth coach's queue (Y4). The youth coach or an admin (Y8); flag
// `youth_u21` (club scope, off → 404 feature_off). Open (default) = waiting on the coach: new, held for a
// health answer, or held by the coach. Health answers are in the answer, so it is never cached.
// Contract: docs/native-contracts/youth-coach-queue.md.
export async function GET(request: Request) {
  try {
    const g = await coachQueueGate(request, false);
    if (g.denied) return g.denied;
    const status = new URL(request.url).searchParams.get('status') || 'open';
    if (status !== 'open' && status !== 'all') return youthErr(400, 'bad_request', 'status must be open or all');
    let q = g.db.from(YOUTH_QUEUE_TABLE).select(YOUTH_QUEUE_COLUMNS);
    if (status === 'open') q = q.in('status', OPEN_STATUSES);
    const { data, error } = await q.order('created_at', { ascending: true }).limit(500);
    if (error) {
      if (tableMissing(error)) return NextResponse.json({ ready: false, seat: g.seat, items: [] }, { headers: NO_STORE });
      throw error;
    }
    const items = ((data || []) as QueueRow[]).map(toQueueItem);
    return NextResponse.json({ ready: true, seat: g.seat, items }, { headers: NO_STORE });
  } catch (error) {
    console.error('[youth/registrations] GET failed:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json(internalErrorBody('Failed to load the queue'), { status: 500 });
  }
}
