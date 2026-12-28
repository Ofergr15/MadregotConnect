import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { logCode } from '@/lib/log-code';
import { letFirstFinish, notifyOnce, onceFor } from '@/lib/notifications/once';
import { painReplyCopy } from '@/lib/notifications/copy';
import { loadPain } from '../load';
import { clientIdOf, insertOnce } from '@/lib/api/client-id';
import { nameOr } from '@/lib/notifications/catalog';

export const dynamic = 'force-dynamic';

// POST /api/pain-reports/[id]/reply {text, clientId?} → scoped staff only. The runner gets
// `pain_reply` (category coach). Replying also counts as seen. The same clientId again is the first reply: one row, told once.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const l = await loadPain(request, id, 'staff');
  if (l.res) return l.res;
  if (l.caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 });
  const body = await request.json().catch(() => ({}));
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > 2000) return NextResponse.json({ error: 'text required' }, { status: 400 });
  const sender = l.caller.athleteId ?? l.caller.email;
  const clientId = clientIdOf(body?.clientId);
  const { data, error, repeat } = await insertOnce<{ id: string; created_at: string; report_id?: string; body?: string }>(
    clientId,
    (own) => l.db.from('pain_report_messages').insert({ ...own, report_id: id, sender_id: sender, from_staff: true, body: text }).select('id, created_at').single(),
    (own) => l.db.from('pain_report_messages').select('id, created_at, report_id, body').eq('id', own).eq('sender_id', sender).eq('from_staff', true).maybeSingle(),
    (row) => row.report_id === id && row.body === text,
  );
  if (error || !data) {
    console.error('[pain-reports] reply failed:', logCode(error));
    return NextResponse.json(internalErrorBody('Failed to save'), { status: 500 });
  }
  const message = { id: data.id, createdAt: data.created_at, body: text, fromStaff: true };
  const now = new Date().toISOString();
  if (!l.row.seen_at) await l.db.from('pain_reports').update({ seen_at: now, seen_by: sender }).eq('id', id);
  const { data: me } = l.caller.athleteId
    ? await l.db.from('athletes').select('name').eq('id', l.caller.athleteId).maybeSingle()
    : { data: null };
  // The reply is saved either way. `notified`: did a device of the runner take the notification? false = none did (no
  // device, muted, or refused), null = not known. The reply still waits in the app; which of those it was is not said.
  const once = onceFor(clientId, data, repeat);
  await letFirstFinish(once);
  const told = await notifyOnce({
    athleteId: l.row.athlete_id, kind: 'pain_reply', url: `/me/pain/${id}`, tag: `pain-reply-${id}`,
    category: 'coach', actorAthleteId: l.caller.athleteId,
    copy: (locale) => painReplyCopy(locale, { coachName: nameOr(locale, me?.name, 'fallback.coach') }),
  }, once).catch(() => null);
  return NextResponse.json({ message, notified: told?.delivered == null ? null : told.delivered > 0 });
}
