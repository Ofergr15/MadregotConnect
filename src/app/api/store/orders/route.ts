import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { storeOrderCopy } from '@/lib/notifications/copy';
import { neutralStoreOrderCopy } from '@/lib/notifications/neutral-push';
import { notifyStaff } from '@/lib/notifications/staff';
import { readJsonObject } from '@/lib/api/parse-body';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

interface CartLine {
  productId: string;
  size?: string | null;
  color?: string | null;
  quantity: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const optionalText = (v: unknown) => v == null || typeof v === 'string';

function isCartLine(v: unknown): v is CartLine {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const l = v as Record<string, unknown>;
  return typeof l.productId === 'string' && UUID_RE.test(l.productId) && optionalText(l.size) && optionalText(l.color);
}

// GET /api/store/orders?athleteId=… — the athlete's own purchase history.
// ROLE-AUDIT S11: someone else's history (totals, prices, items) is money, so it is the super
// user's and a primary admin's only — the same gate as admin/finance and admin/store/orders.
// Coaches and academy staff, who passed `requireCallerForAthlete` as staff, now get 403.
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId');
    if (!athleteId) return NextResponse.json({ error: 'athleteId required' }, { status: 400 });

    const { denied, caller } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;
    if (caller.athleteId !== athleteId && !(caller.isSuperUser || caller.role === 'admin')) {
      return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
    }

    const supabase = createServerClient();
    const { data: orders, error } = await supabase
      .from('store_orders')
      .select('id, status, total, created_at')
      .eq('athlete_id', athleteId)
      .order('created_at', { ascending: false });
    if (error) {
      if ((error as { code?: string }).code === 'PGRST205') return NextResponse.json({ orders: [] });
      throw error;
    }

    const orderIds = (orders || []).map((o: { id: string }) => o.id);
    const { data: items } = orderIds.length
      ? await supabase
          .from('store_order_items')
          .select('order_id, product_name_he, product_name_en, size, color, quantity, unit_price')
          .in('order_id', orderIds)
      : { data: [] };

    const itemsByOrder = new Map<string, unknown[]>();
    for (const item of (items || []) as Array<{ order_id: string } & Record<string, unknown>>) {
      const bucket = itemsByOrder.get(item.order_id) || [];
      bucket.push({
        nameHe: item.product_name_he,
        nameEn: item.product_name_en,
        size: item.size,
        color: item.color,
        quantity: item.quantity,
        unitPrice: item.unit_price,
      });
      itemsByOrder.set(item.order_id, bucket);
    }

    const result = (orders || []).map((o: { id: string; status: string; total: number; created_at: string }) => ({
      id: o.id,
      status: o.status,
      total: o.total,
      createdAt: o.created_at,
      items: itemsByOrder.get(o.id) || [],
    }));

    return NextResponse.json({ orders: result });
  } catch (error) {
    console.error('Failed to fetch orders:', errorCode(error));
    return NextResponse.json({ error: 'Failed to fetch orders' }, { status: 500 });
  }
}

// POST /api/store/orders { athleteId, items: [{productId, size?, quantity}], contactPhone?, notes? }
//
// Checkout — creates the order + line items. No payment is processed here:
// a payment processor isn't connected yet (product decision, roadmap #9), so
// every order lands as 'pending_payment' and staff arranges payment
// out-of-band, then marks it paid via the admin order manager. Price/name are
// always re-read from the current product row server-side, never trusted
// from the client, and snapshotted onto the line item so a later product
// edit can't rewrite a past order's history.
export async function POST(request: Request) {
  try {
    // A body that is not JSON, a cart line that is not an object (`[null]`), a product id
    // that is not a uuid (Postgres refuses the cast, 22P02) and a phone or note that is not
    // a string (`.trim()`) all used to reach the code below and come back as a 500.
    const body = await readJsonObject(request);
    const { athleteId, items, contactPhone, notes } = body as {
      athleteId?: unknown;
      items?: unknown;
      contactPhone?: unknown;
      notes?: unknown;
    };
    if (!athleteId || typeof athleteId !== 'string') return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'At least one item is required' }, { status: 400 });
    }
    if (!items.every(isCartLine)) {
      return NextResponse.json({ error: 'Invalid cart item' }, { status: 400 });
    }
    if ((contactPhone != null && typeof contactPhone !== 'string') || (notes != null && typeof notes !== 'string')) {
      return NextResponse.json({ error: 'contactPhone and notes must be text' }, { status: 400 });
    }

    // An order is a real-world commitment with a phone number attached — only
    // the athlete themselves (or staff ordering on their behalf) may place it.
    const { denied } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    const productIds = Array.from(new Set(items.map((i) => i.productId)));
    const { data: products, error: productsError } = await supabase
      .from('store_products')
      .select('id, name_he, name_en, price, active')
      .in('id', productIds);
    if (productsError) throw productsError;

    const productById = new Map(
      ((products || []) as Array<{ id: string; name_he: string; name_en: string; price: number; active: boolean }>).map(
        (p) => [p.id, p],
      ),
    );

    const lineItems: Array<{
      product_id: string; product_name_he: string; product_name_en: string;
      size: string | null; color: string | null; quantity: number; unit_price: number;
    }> = [];
    let total = 0;
    for (const line of items) {
      const product = productById.get(line.productId);
      if (!product || !product.active) {
        return NextResponse.json({ error: 'One of the items is no longer available' }, { status: 400 });
      }
      const quantity = Math.max(1, Math.floor(Number(line.quantity) || 1));
      lineItems.push({
        product_id: product.id,
        product_name_he: product.name_he,
        product_name_en: product.name_en,
        size: line.size || null,
        color: line.color || null,
        quantity,
        unit_price: product.price,
      });
      total += product.price * quantity;
    }

    const { data: order, error: orderError } = await supabase
      .from('store_orders')
      .insert({
        athlete_id: athleteId,
        status: 'pending_payment',
        total,
        contact_phone: typeof contactPhone === 'string' ? contactPhone.trim() || null : null,
        notes: typeof notes === 'string' ? notes.trim() || null : null,
      })
      .select('id, created_at')
      .single();
    if (orderError) throw orderError;

    const { error: itemsError } = await supabase
      .from('store_order_items')
      .insert(lineItems.map((li) => ({ ...li, order_id: order.id })));
    if (itemsError) {
      await supabase.from('store_orders').delete().eq('id', order.id);
      throw itemsError;
    }

    // Previously a coach only learned of a new order by manually opening the
    // Store admin panel — nothing ever surfaced it.
    //
    // This was a hand-rolled fan-out resolved off APPROVER_EMAILS, which misses
    // the club's own admin (a Strava-only login has a synthetic address that
    // matches no literal on that list) — so the one person who fulfils orders was
    // the one person not told about them. notifyStaff resolves recipients by flag
    // and role as well as email, and is shared with the other three management
    // alerts so they can't drift apart again.
    const { data: athlete } = await supabase.from('athletes').select('name').eq('id', athleteId).maybeSingle();
    await notifyStaff({
      kind: 'store_order',
      url: '/dashboard/store',
      tag: `store-order-${order.id}`,
      category: 'management',
      actorAthleteId: athleteId,
      copy: (locale) => storeOrderCopy(locale, { athleteName: athlete?.name, itemCount: lineItems.length, total }),
      pushCopy: (locale) => neutralStoreOrderCopy(locale, { name: athlete?.name, items: lineItems.length }),
    });

    return NextResponse.json({ orderId: order.id, total, createdAt: order.created_at });
  } catch (error) {
    console.error('Failed to place order:', errorCode(error));
    return NextResponse.json({ error: 'Failed to place order' }, { status: 500 });
  }
}
