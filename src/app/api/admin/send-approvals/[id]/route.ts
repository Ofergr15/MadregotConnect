import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { errorCode } from '@/lib/errors/swallowed';
import { decideHeld } from '@/lib/notifications/send-approval';
import { itemOf } from '@/lib/notifications/send-approval-run';
import { ownerOnly } from '@/lib/notifications/send-approval-door';

export const dynamic = 'force-dynamic';

const bad = (code: string, status: number, more: object = {}) => NextResponse.json({ error: code, code, ...more }, { status });

/**
 * The owner's answer about one group send (item 142).
 * POST { answer: 'approve' | 'stop', version } → { item }; 409 { error: 'changed' | 'decided', item } when what was shown is not what waits,
 * or it is over. The same answer again is 200. The owner only. An approved send leaves within a minute of its time (cron/notifications).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await ownerOnly(request);
  if (who.denied) return who.denied;
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  if (!/^[0-9a-f-]{36}$/.test(id) || !['approve', 'stop'].includes(body?.answer) || typeof body?.version !== 'string') return bad('bad_request', 400);
  try {
    const r = await decideHeld(createServerClient(), { id, answer: body.answer, version: body.version, by: who.by, byId: who.byId });
    if (!r) return bad('not_found', 404);
    return r.refused ? bad(r.refused, 409, { item: itemOf(r.held) }) : NextResponse.json({ item: itemOf(r.held) });
  } catch (err) {
    console.error('[send-approvals] answer failed:', errorCode(err));
    return bad('not_saved', 503);
  }
}
