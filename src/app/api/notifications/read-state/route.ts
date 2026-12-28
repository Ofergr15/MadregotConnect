import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { readStateFor, unreadCounts, type UnreadCounts } from '@/lib/notifications/read-sync';
import { readSyncGate } from '@/lib/notifications/read-sync-server';
import { GET as inboxGET } from '@/app/api/notifications/inbox/route';

export const dynamic = 'force-dynamic';

// GET /api/notifications/read-state → { inboxes: { you: { lastSeenAt, lastSeenId }, club: {…} }, unread: { you, club, total } }
//
// Owner 13.12 F3 (notif_read_sync, off → 404): the caller's own "mark all as read" state, the same on every
// device, and the unread counts derived from it. `unread` is the inbox's own (the very rows GET
// /api/notifications/inbox returns, after the marks), so the dots and these numbers cannot disagree.
// Before migration 417 every inbox reads as never marked. Contract: docs/native-contracts/notifications-read-sync.md.
export async function GET(request: Request) {
  const g = await readSyncGate(request, false);
  if (g.denied) return g.denied;
  try {
    const { state } = await readStateFor(g.db, g.athleteId);
    // The inbox's own answer, for the same session: one rule for what is unread, not two.
    const url = new URL(`/api/notifications/inbox?athleteId=${g.athleteId}`, request.url);
    const res = await inboxGET(new Request(url, { headers: request.headers }));
    const body = (await res.json().catch(() => null)) as { items?: Array<{ kind: string; toAll?: boolean; unread: boolean }> } | null;
    const unread: UnreadCounts | null = res.ok && Array.isArray(body?.items) ? unreadCounts(body.items) : null;
    return NextResponse.json({ inboxes: state, unread });
  } catch (error) {
    console.error('[notifications/read-state] GET failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the read state'), { status: 500 });
  }
}
