import { after, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { getClubRecords } from '@/lib/prs/club-records-store';
import { decide, MAX_ITEMS, type Action } from '@/lib/result-approval/admin';
import { approvalGate, noStore, unavailable } from '@/lib/result-approval/gate';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ACTIONS: readonly string[] = ['approve', 'reject', 'reopen'];

/**
 * POST /api/admin/result-approvals/decide { action, items: [{ id, version }], note? } — approve, reject or reopen 1 to 20 results: all or none.
 * Role admin only, and nobody decides about their own result while there is another admin (403 `own_result`). 409 `changed`: a result is
 * not as the admin saw it; nothing was written. Who decided is logged; the runner is sent nothing.
 */
export async function POST(request: Request) {
  const gate = await approvalGate(request);
  if (gate.out) return gate.out;
  const body = (await request.json().catch(() => null)) as { action?: unknown; items?: unknown; note?: unknown } | null;
  const items = Array.isArray(body?.items) ? (body.items as Array<{ id?: unknown; version?: unknown } | null>) : [];
  const note = typeof body?.note === 'string' ? body.note.trim() : '';
  const good = items.every((i) => typeof i?.id === 'string' && UUID.test(i.id) && Number.isInteger(i.version));
  if (!ACTIONS.includes(String(body?.action)) || !items.length || items.length > MAX_ITEMS || !good || new Set(items.map((i) => i!.id)).size !== items.length || note.length > 300) {
    return apiError(400, 'bad decision');
  }
  try {
    const done = await decide(gate.db, { action: body!.action as Action, items: items as Array<{ id: string; version: number }>, note: note || null, me: gate.me });
    if (!done.ok) {
      if (done.code === 'changed') return NextResponse.json({ error: 'changed meanwhile', code: 'changed', items: done.items }, { status: 409, ...noStore });
      if (done.code === 'own_result') return NextResponse.json({ error: 'another admin decides about this one', code: 'own_result' }, { status: 403 });
      return apiError(404, 'Not found');
    }
    after(async () => { await getClubRecords(gate.db).catch((err) => console.error('[result-approval] club table not refreshed:', errorCode(err))); });
    return NextResponse.json({ ok: true, items: done.items }, noStore);
  } catch (err) {
    return unavailable('POST /api/admin/result-approvals/decide', err);
  }
}
