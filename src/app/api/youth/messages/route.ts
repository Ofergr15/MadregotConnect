import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import {
  listThreads, notifyYouthMessage, readThread, recentYouthSends, threadOpenedByYouth, youthErr, youthMessagesGate, youthTarget,
} from '@/lib/youth/messages-server';
import { YOUTH_MESSAGES_TABLE, YOUTH_MESSAGE_COLS, parseSendBody, rateLimitRetryAfter, toYouthMessage, type YouthMessageRow } from '@/lib/youth/messages';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET  /api/youth/messages                     youth → { seat: 'youth', athleteId, messages, hasMore }   their own thread
//                                              staff → { seat: 'staff', threads: [...] }                 every youth thread
// GET  /api/youth/messages?athleteId=<uuid>    staff → { seat: 'staff', athleteId, name, messages, hasMore }
//      &before=<ISO>                           older page (either seat)
// POST /api/youth/messages { text }            youth → 201 { message }   into their own thread (rate-limited)
// POST /api/youth/messages { athleteId, text } staff → 201 { message }   a reply; only into a thread the youth opened
//
// Set 13.12 C10, flag `youth_u21` (club scope, off → 404 feature_off), migration 415 (before it → 503 unavailable).
// A thread is ONE youth and the club's staff: no youth↔youth, no youth↔adult. Text only. No edit, no delete (there is
// no PATCH / DELETE here on purpose). Contract: docs/native-contracts/youth-messages.md.

const unavailable = () => youthErr(503, 'unavailable', 'Messages are not set up yet');
const ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/;

export async function GET(request: Request) {
  try {
    const g = await youthMessagesGate(request, false);
    if (g.denied) return g.denied;
    const params = new URL(request.url).searchParams;
    const before = params.get('before')?.trim() || null;
    if (before && !ISO.test(before)) return youthErr(400, 'bad_request', 'before must be an ISO timestamp');
    const asked = params.get('athleteId')?.trim() || null;

    if (g.seat === 'youth') {
      // A youth reads their own thread and nothing else: a different id is refused, not ignored.
      if (asked && asked !== g.youthId) return youthErr(403, 'forbidden');
      const t = await readThread(g.db, g.youthId, before);
      return NextResponse.json({ seat: 'youth', athleteId: g.youthId, ...t });
    }

    if (!asked) return NextResponse.json({ seat: 'staff', threads: await listThreads(g.db) });
    const target = await youthTarget(g.db, asked);
    if (!target) return youthErr(404, 'not_found', 'No such youth athlete');
    const t = await readThread(g.db, target.id, before);
    return NextResponse.json({ seat: 'staff', athleteId: target.id, name: target.name ?? null, ...t });
  } catch (error) {
    if (isMissingTable(error)) return unavailable();
    console.error('[youth/messages] GET failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load messages'), { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const g = await youthMessagesGate(request, true);
    if (g.denied) return g.denied;
    const v = parseSendBody(await request.json().catch(() => null));
    if (!v.ok) return youthErr(400, v.code, v.error);

    let youthId: string;
    let youthName: string | null;
    let senderId: string;
    if (g.seat === 'youth') {
      // Their own thread only; naming anyone else is refused.
      if (v.athleteId && v.athleteId !== g.youthId) return youthErr(403, 'forbidden');
      const now = Date.now();
      const retry = rateLimitRetryAfter(await recentYouthSends(g.db, g.youthId, now), now);
      if (retry !== null) return youthErr(429, 'rate_limited', 'Too many messages', { retryAfterSec: retry }, { 'Retry-After': String(retry) });
      youthId = g.youthId;
      youthName = g.youthName;
      senderId = g.youthId;
    } else {
      if (!v.athleteId) return youthErr(400, 'bad_request', 'athleteId required');
      // No athlete row = no identity to write as (a legacy staff account can read, not speak).
      if (!g.staffId) return youthErr(403, 'no_identity', 'No athlete identity to send as');
      const target = await youthTarget(g.db, v.athleteId);
      if (!target) return youthErr(404, 'not_found', 'No such youth athlete');
      // Staff answer; they do not open a thread with a minor (most restrictive reading, 13.12).
      if (!(await threadOpenedByYouth(g.db, target.id))) return youthErr(409, 'no_thread', 'The youth has not written yet');
      youthId = target.id;
      youthName = target.name ?? null;
      senderId = g.staffId;
    }

    const { data, error } = await g.db.from(YOUTH_MESSAGES_TABLE)
      .insert({ athlete_id: youthId, sender_id: senderId, sender_seat: g.seat, body: v.text })
      .select(YOUTH_MESSAGE_COLS).single<YouthMessageRow>();
    if (error) throw error;

    await notifyYouthMessage(g.db, { seat: g.seat, actorId: senderId, youthId, youthName, messageId: data.id });
    const names = new Map<string, string | null>([[senderId, g.seat === 'youth' ? youthName : null]]);
    return NextResponse.json({ message: toYouthMessage(data, names) }, { status: 201 });
  } catch (error) {
    if (isMissingTable(error)) return unavailable();
    console.error('[youth/messages] POST failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to send the message'), { status: 500 });
  }
}
