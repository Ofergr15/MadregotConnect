import { NextResponse } from 'next/server';
import { U21_CONTACT_STATUSES, toContactItem, type U21ContactStored } from '@/lib/u21/contact';
import { CONTACT_COLUMNS, CONTACT_NO_STORE, CONTACT_TABLE, contactErr, contactErrorCode, contactTableMissing, u21ContactGate } from '@/lib/u21/contact-server';

export const dynamic = 'force-dynamic';

const LIST_MAX = 500;

/** GET /api/u21/contact/requests?status=open|contacted|joined|not_relevant|all: the requests, oldest first. An admin or the super user, also
 * after the switch is off. `canMark`: the switch is on. */
export async function GET(request: Request) {
  try {
    const g = await u21ContactGate(request);
    if (g.denied) return g.denied;
    const status = new URL(request.url).searchParams.get('status') ?? 'open';
    if (status !== 'all' && !(U21_CONTACT_STATUSES as readonly string[]).includes(status)) return contactErr(400, 'bad_request');
    let q = g.db.from(CONTACT_TABLE).select(CONTACT_COLUMNS);
    if (status !== 'all') q = q.eq('status', status);
    const { data, error } = await q.order('created_at', { ascending: true }).limit(LIST_MAX + 1);
    if (error) {
      console.error('[u21/contact] list not read:', contactErrorCode(error));
      return contactTableMissing(error) ? contactErr(503, 'unavailable') : contactErr(500, 'not_read');
    }
    const rows = (data ?? []) as unknown as U21ContactStored[];
    return NextResponse.json({ items: rows.slice(0, LIST_MAX).map((r) => toContactItem(r)), more: rows.length > LIST_MAX, canMark: g.sw === 'on' }, { headers: CONTACT_NO_STORE });
  } catch (error) {
    console.error('[u21/contact] list failed:', contactErrorCode(error));
    return contactErr(500, 'not_read');
  }
}
