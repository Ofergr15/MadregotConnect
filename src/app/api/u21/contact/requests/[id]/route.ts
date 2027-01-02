import { NextResponse } from 'next/server';
import { U21_CONTACT_STATUSES, toContactItem, type U21ContactStatus, type U21ContactStored } from '@/lib/u21/contact';
import {
  CONTACT_COLUMNS, CONTACT_ID, CONTACT_NO_STORE, CONTACT_TABLE, contactClosed, contactErr, contactErrorCode, contactRulesOld, contactTableMissing, u21ContactGate,
} from '@/lib/u21/contact-server';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** The one thing that can be changed: { status }. null = anything else. */
function statusOf(body: unknown): U21ContactStatus | null {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'status') return null;
  const { status } = body as { status: unknown };
  return U21_CONTACT_STATUSES.find((s) => s === status) ?? null;
}

/**
 * PATCH /api/u21/contact/requests/{id} { status: 'contacted' | 'joined' | 'not_relevant' | 'open' }: where the call stands, or that they joined us. It changes the status and its time
 * and nothing else: there is no approval, and no status opens an account. An admin or the super user, while the switch is on.
 */
export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const g = await u21ContactGate(request);
    if (g.denied) return g.denied;
    const closed = contactClosed(g.sw);
    if (closed) return closed;
    const { id } = await ctx.params;
    if (!CONTACT_ID.test(id)) return contactErr(404, 'not_found');
    const status = statusOf(await request.json().catch(() => null));
    if (!status) return contactErr(400, 'bad_request');
    const { data, error } = await g.db.from(CONTACT_TABLE)
      .update({ status, status_at: new Date().toISOString() }).eq('id', id).select(CONTACT_COLUMNS).maybeSingle();
    if (error) {
      // Opened again while the same details were sent anew: that one is waiting.
      if (error.code === '23505') return contactErr(409, 'already_open');
      console.error('[u21/contact] not marked:', contactErrorCode(error));
      return contactRulesOld(error) ? contactErr(503, 'unavailable') : contactErr(500, 'not_saved');
    }
    if (!data) return contactErr(404, 'not_found');
    return NextResponse.json({ item: toContactItem(data as unknown as U21ContactStored) }, { headers: CONTACT_NO_STORE });
  } catch (error) {
    console.error('[u21/contact] mark failed:', contactErrorCode(error));
    return contactErr(500, 'not_saved');
  }
}

/** DELETE /api/u21/contact/requests/{id}: erases one request for good. An admin or the super user, also after the switch is off. */
export async function DELETE(request: Request, ctx: Ctx) {
  try {
    const g = await u21ContactGate(request);
    if (g.denied) return g.denied;
    const { id } = await ctx.params;
    if (!CONTACT_ID.test(id)) return contactErr(404, 'not_found');
    const { data, error } = await g.db.from(CONTACT_TABLE).delete().eq('id', id).select('id');
    if (error) {
      console.error('[u21/contact] not erased:', contactErrorCode(error));
      return contactTableMissing(error) ? contactErr(503, 'unavailable') : contactErr(500, 'not_erased');
    }
    if (!data?.length) return contactErr(404, 'not_found');
    return NextResponse.json({ ok: true }, { headers: CONTACT_NO_STORE });
  } catch (error) {
    console.error('[u21/contact] erase failed:', contactErrorCode(error));
    return contactErr(500, 'not_erased');
  }
}
