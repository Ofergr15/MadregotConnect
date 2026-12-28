import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { ORDER_STATUSES, isOrderStatus, statusEvent } from '@/lib/store/order-history';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// PATCH /api/admin/store/orders/[id] { status }
// An admin / super user manually advances an order once payment is arranged out-of-band (no
// processor connected yet) and once merchandise is handed over.
//
// Every real change also writes a store_order_status_events row (migration 231):
// who (from the session, never the body), from what, to what. The history write
// is best-effort — before 231 is applied, or if it fails, the status change still
// stands and the failure is logged.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  // MANAGER ONLY (owner 15.12), the same gate as /api/admin/finance and /api/academy/payments:
  // who ordered what and for how much is payment data, so a coach — staff — gets 403 here.
  if (!(caller.isSuperUser || caller.role === 'admin')) {
    return NextResponse.json({ error: 'Manager access required', code: 'forbidden' }, { status: 403 });
  }

  try {
    const { id } = await params;
    const { status } = await request.json();
    if (!isOrderStatus(status)) {
      return NextResponse.json({ error: `status must be one of ${ORDER_STATUSES.join(', ')}` }, { status: 400 });
    }

    const supabase = createServerClient();
    const [{ data: before }, { data: me }] = await Promise.all([
      supabase.from('store_orders').select('status').eq('id', id).maybeSingle(),
      // The verified caller carries no name; the history row shows who, so read it off the caller's own row.
      caller.athleteId
        ? supabase.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    const { data, error } = await supabase.from('store_orders').update({ status }).eq('id', id).select().single();
    if (error) throw error;

    const event = statusEvent(id, (before as { status?: string } | null)?.status ?? null, status, {
      athleteId: caller.athleteId, name: (me as { name?: string | null } | null)?.name ?? null,
    });
    if (event) {
      const { error: hErr } = await supabase.from('store_order_status_events').insert({ ...event, changed_at: new Date().toISOString() });
      if (hErr && !isMissingTable(hErr)) console.error('store order history write failed:', errorCode(hErr));
    }

    return NextResponse.json({ order: data });
  } catch (error) {
    console.error('Failed to update order:', errorCode(error));
    return NextResponse.json({ error: 'Failed to update order' }, { status: 500 });
  }
}
