import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { MAILED_STATUSES, isOrderStatus, orderStatusEmail } from '@/lib/store/order-status-email';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/store/orders/:id/email-preview?status=paid — admin + super user only (the same gate as
 * PATCH on the order). DRY RUN (task 307): builds the status mail this order's member would get and returns it;
 * nothing is sent and nothing is written (storeOrderStatusEmail.test.ts pins both). `status` defaults
 * to the order's current one. The member's address is never returned, only whether there is one.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  // MANAGER ONLY (owner 15.12), the same gate as /api/admin/finance and /api/academy/payments:
  // who ordered what and for how much is payment data, so a coach — staff — gets 403 here.
  if (!(caller.isSuperUser || caller.role === 'admin')) {
    return NextResponse.json({ error: 'Manager access required', code: 'forbidden' }, { status: 403 });
  }

  try {
    const { id } = await params;
    const supabase = createServerClient();
    const { data: order, error } = await supabase
      .from('store_orders').select('id, athlete_id, status, total').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!order) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });

    const asked = new URL(request.url).searchParams.get('status');
    const status = asked == null || asked === '' ? order.status : asked;
    if (!isOrderStatus(status)) return NextResponse.json({ error: 'unknown status', code: 'bad_request' }, { status: 400 });

    const [{ data: items }, { data: athlete }] = await Promise.all([
      supabase.from('store_order_items').select('product_name_he, size, color, quantity, unit_price').eq('order_id', id),
      supabase.from('athletes').select('name, email').eq('id', order.athlete_id).maybeSingle(),
    ]);
    const mail = orderStatusEmail({
      orderId: order.id,
      status,
      name: athlete?.name ?? null,
      total: Number(order.total) || 0,
      items: ((items || []) as Array<Record<string, unknown>>).map((it) => ({
        name: String(it.product_name_he ?? ''),
        size: (it.size as string | null) ?? null,
        color: (it.color as string | null) ?? null,
        quantity: Number(it.quantity) || 1,
        unitPrice: Number(it.unit_price) || 0,
      })),
    });
    return NextResponse.json({
      dryRun: true,
      orderId: order.id,
      status,
      currentStatus: order.status,
      mailedStatuses: MAILED_STATUSES,
      wouldEmail: !!mail,
      // A synthetic Strava login address (…@strava.madregot.local) is not a mailbox.
      memberHasEmail: typeof athlete?.email === 'string' && athlete.email.includes('@') && !/\.madregot\.local$/i.test(athlete.email),
      subject: mail?.subject ?? null,
      html: mail?.html ?? null,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('GET /api/admin/store/orders/[id]/email-preview error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to build preview', code: 'internal' }, { status: 500 });
  }
}
