import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { INBOXES, isInboxKind, markAllRead, markTime, type InboxKind } from '@/lib/notifications/read-sync';
import { readSyncErr, readSyncGate } from '@/lib/notifications/read-sync-server';
import { isMissingColumn } from '@/lib/notifications/seen';

export const dynamic = 'force-dynamic';

// POST /api/notifications/mark-all-read { inbox?: 'you' | 'club' | 'all', upTo?: ISO, lastSeenId?: string }
//   → { inboxes: { you: { lastSeenAt, lastSeenId }, club: {…} } }
//
// Owner 13.12 F3 (notif_read_sync, off → 404): "mark all as read" for the caller's own inbox, stored on the
// server so every device of theirs agrees. `inbox` defaults to `all`. The mark is `upTo` (the newest item the
// device had on screen) when given and not in the future, else now; it only ever moves forward. `all` also
// moves athletes.notifications_seen_at forward to the same time, so the bell and the app badge agree.
// Errors: 400 `bad_inbox`, 403 `view_as` / `no_athlete`, 503 `unavailable` before migration 417.
export async function POST(request: Request) {
  const g = await readSyncGate(request, true);
  if (g.denied) return g.denied;
  const body = ((await request.json().catch(() => null)) ?? {}) as { inbox?: unknown; upTo?: unknown; lastSeenId?: unknown };
  const inbox = body.inbox ?? 'all';
  if (inbox !== 'all' && !isInboxKind(inbox)) return readSyncErr(400, 'bad_inbox');
  const inboxes: readonly InboxKind[] = inbox === 'all' ? INBOXES : [inbox];
  const lastSeenId = typeof body.lastSeenId === 'string' && body.lastSeenId.length <= 200 ? body.lastSeenId : null;
  try {
    const at = markTime(new Date(), body.upTo);
    const r = await markAllRead(g.db, g.athleteId, inboxes, at, lastSeenId);
    if (r.missing) return readSyncErr(503, 'unavailable');
    if (inbox === 'all') {
      // Forward only, like POST /seen. Pre-213 (no column) the cutoff stays as it was.
      const { data: row, error: readErr } = await g.db.from('athletes').select('notifications_seen_at').eq('id', g.athleteId).maybeSingle<{ notifications_seen_at: string | null }>();
      if (readErr && !isMissingColumn(readErr)) throw readErr;
      const cur = row?.notifications_seen_at ? Date.parse(row.notifications_seen_at) : NaN;
      if (!readErr && !(cur >= Date.parse(at))) {
        const { error } = await g.db.from('athletes').update({ notifications_seen_at: at }).eq('id', g.athleteId);
        if (error && !isMissingColumn(error)) throw error;
      }
    }
    return NextResponse.json({ inboxes: r.state });
  } catch (error) {
    console.error('[notifications/mark-all-read] POST failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to mark read'), { status: 500 });
  }
}
