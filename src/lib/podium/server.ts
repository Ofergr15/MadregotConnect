import type { SupabaseClient } from '@supabase/supabase-js';
import {
  audienceAllows, cleanItems, orderTotal,
  type Approval, type Audience, type PodiumOrder, type PodiumProduct, type PodiumRound, type Viewer,
} from '@/lib/podium/model';
import { isCoreRunner } from '@/lib/core-runner';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { isStaffRole } from '@/lib/auth/self-or-staff';
import { findByBarcode, readItem, type SiteProduct } from '@/lib/podium/site';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Db = SupabaseClient<any, any, any>;

/**
 * No discounts for the club (Ofer 10-26): the site's sale prices and deals don't apply, so a
 * product costs the site's REGULAR price (the struck-through one when on sale), and has no deal.
 * The site's raw sale price and deal stay stored, unused.
 */
export const clubPrice = (r: { price?: unknown; regular_price?: unknown }): number | null =>
  r.regular_price != null ? Number(r.regular_price) : r.price != null ? Number(r.price) : null;

const toProduct = (r: any): PodiumProduct => ({
  id: r.id, sku: r.sku, barcode: r.barcode, name: r.name, dept: r.dept, url: r.url ?? null, imageUrl: r.image_url ?? null,
  price: clubPrice(r), regularPrice: null,
  deal: null, hidden: !!r.hidden, unavailable: !!r.unavailable, checkedAt: r.checked_at ?? null, sort: r.sort ?? 0,
});
export const toRound = (r: any): PodiumRound => ({
  id: r.id, title: r.title, audience: (r.audience ?? 'core') as Audience, audienceIds: r.audience_ids ?? [], createdBy: r.created_by ?? null, opensAt: r.opens_at, locksAt: r.locks_at, budget: Number(r.budget), sentAt: r.sent_at ?? null, receivedAt: r.received_at ?? null,
  autoNotify: r.auto_notify !== false, notifyTitle: r.notify_title ?? null, notifyBody: r.notify_body ?? null, notifiedCount: (r.notified_open_ids ?? []).length, notifiedIds: r.notified_open_ids ?? [],
  budgets: r.budgets && typeof r.budgets === 'object' ? Object.fromEntries(Object.entries(r.budgets).map(([k, v]) => [k, Number(v)]).filter(([, v]) => Number.isFinite(v as number))) : {},
  expectedCount: r.expected_count == null ? null : Number(r.expected_count),
});

export async function loadProducts(db: Db): Promise<PodiumProduct[]> {
  const { data, error } = await db.from('podium_products').select('*').order('sort');
  if (error) throw error;
  return (data ?? []).map(toProduct);
}

/** The round this person sees: the newest one open to them that hasn't been sent, else the newest open to them. */
export async function currentRound(db: Db, viewer: Viewer): Promise<PodiumRound | null> {
  const { data, error } = await db.from('podium_rounds').select('*').order('opens_at', { ascending: false }).limit(10);
  if (error) throw error;
  const rows = (data ?? []).map(toRound).filter((r) => audienceAllows(r, viewer));
  return rows.find((r) => !r.sentAt) ?? rows[0] ?? null;
}

export async function loadRound(db: Db, id: string): Promise<PodiumRound | null> {
  const { data, error } = await db.from('podium_rounds').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? toRound(data) : null;
}

export async function listRounds(db: Db): Promise<PodiumRound[]> {
  const { data, error } = await db.from('podium_rounds').select('*').order('opens_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(toRound);
}

export interface OrderRow extends PodiumOrder {
  approvedTotal: number | null; updatedBy: string | null;
  /** After receiving (lib/podium/receive): the admin's hand-set share, and when it was handed over. */
  allocation: Record<string, number> | null; deliveredAt: string | null;
}

const toOrder = (r: any): OrderRow => ({
  id: r.id, roundId: r.round_id, athleteId: r.athlete_id ?? null, label: r.label ?? null, budget: r.budget == null ? null : Number(r.budget),
  submittedAt: r.submitted_at ?? null, approval: r.approval as Approval,
  updatedAt: r.updated_at, approvedTotal: r.approved_total == null ? null : Number(r.approved_total), updatedBy: r.updated_by ?? null,
  allocation: r.allocation ?? null, deliveredAt: r.delivered_at ?? null,
  items: Object.fromEntries(((r.podium_order_items ?? []) as Array<{ product_id: string; quantity: number }>).map((i) => [i.product_id, i.quantity])),
});

export async function loadOrders(db: Db, roundId: string): Promise<OrderRow[]> {
  const { data, error } = await db.from('podium_orders').select('*, podium_order_items(product_id, quantity)').eq('round_id', roundId);
  if (error) throw error;
  return (data ?? []).map(toOrder);
}

/** null = there is no order. A failed read throws: an empty cart is what the next tap would save over the real one. */
export async function loadOrder(db: Db, roundId: string, athleteId: string): Promise<OrderRow | null> {
  const { data, error } = await db.from('podium_orders').select('*, podium_order_items(product_id, quantity)').eq('round_id', roundId).eq('athlete_id', athleteId).maybeSingle();
  if (error) throw error;
  return data ? toOrder(data) : null;
}

/** The same, by its id. */
export async function loadOrderById(db: Db, id: string): Promise<OrderRow | null> {
  const { data, error } = await db.from('podium_orders').select('*, podium_order_items(product_id, quantity)').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? toOrder(data) : null;
}

/** An order that WAS written, read back; when that read fails, as it was written: it is saved, so not an error. */
async function writtenOrder(db: Db, id: string, asWritten: () => OrderRow): Promise<OrderRow> {
  try { return (await loadOrderById(db, id)) ?? asWritten(); } catch (err) { noteSwallowed('podium.order.readBack', err); return asWritten(); }
}

/** The order's items become these: written first, then what left is removed, so an order with items is never without. Returns the error. */
async function writeItems(db: Db, orderId: string, items: Record<string, number>): Promise<{ message: string; code?: string } | null> {
  const lines = Object.entries(items).map(([product_id, quantity]) => ({ order_id: orderId, product_id, quantity }));
  if (lines.length) {
    const { error } = await db.from('podium_order_items').upsert(lines, { onConflict: 'order_id,product_id' });
    if (error) return error;
  }
  const removeLeft = () => {
    const q = db.from('podium_order_items').delete().eq('order_id', orderId);
    return lines.length ? q.not('product_id', 'in', `(${lines.map((l) => l.product_id).join(',')})`) : q;
  };
  // Twice: a removal that failed leaves more in the order than was asked for.
  const first = await removeLeft();
  return first.error ? (await removeLeft()).error : null;
}

/**
 * Write an order's quantities (replacing them) and recompute its approval. `submit` stamps
 * the send; an edit after the send keeps it sent. Returns the saved row.
 */
export async function saveOrder(db: Db, opts: {
  round: PodiumRound; athleteId: string | null; items: unknown; products: PodiumProduct[]; by: string | null;
  submit?: boolean; admin?: boolean; unsubmit?: boolean;
  /** A group order (no runner): saved by its id (lib/podium, migration 175). */
  orderId?: string;
}): Promise<OrderRow> {
  const items = cleanItems(opts.items, opts.products, { allowUnorderable: opts.admin });
  const total = orderTotal(items, opts.products);
  const prev = opts.orderId ? await loadOrderById(db, opts.orderId) : opts.athleteId ? await loadOrder(db, opts.round.id, opts.athleteId) : null;
  if (!prev && !opts.athleteId) throw new Error('no order');
  // No approval step any more (Ofer 10-28): over the budget is shown to the admin, not approved.
  const approval: Approval = 'none';
  const now = new Date().toISOString();
  const row = {
    round_id: opts.round.id, athlete_id: prev ? prev.athleteId : opts.athleteId, approval, updated_at: now, updated_by: opts.by,
    submitted_at: opts.submit ? now : opts.unsubmit ? null : prev?.submittedAt ?? null,
  };
  let id = prev?.id;
  if (!id) {
    const { data, error } = await db.from('podium_orders').insert(row).select('id').single();
    if (error) throw error;
    id = (data as { id: string }).id;
  }
  const orderId = id;
  const failed = await writeItems(db, orderId, items);
  if (failed) {
    // A first order that got no items does not stay behind empty (unless another save has taken it up since).
    if (!prev) await db.from('podium_orders').delete().eq('id', orderId).eq('updated_at', now);
    throw failed;
  }
  // Marked (sent, by whom) only once its items are the ones that were asked for.
  if (prev) {
    const { error } = await db.from('podium_orders').update(row).eq('id', orderId).select('id').single();
    if (error) throw error;
  }
  return writtenOrder(db, orderId, () => ({ ...(prev ?? toOrder({ ...row, id: orderId })), submittedAt: row.submitted_at, approval, updatedAt: now, updatedBy: opts.by, items }));
}

/**
 * A group order ("אקסטרות", Ofer 10-29: "I have orders for 17 people — 15 of the core, and group
 * ones"): a named order that belongs to no runner, filled by the admin or whoever may order for
 * others. Needs migration 175 (athlete_id nullable, label, budget).
 */
export async function createGroupOrder(db: Db, round: PodiumRound, label: string, budget: number | null, by: string | null): Promise<OrderRow> {
  const row = { round_id: round.id, athlete_id: null, label: label.trim().slice(0, 80), budget, approval: 'none', updated_by: by, updated_at: new Date().toISOString() };
  const { data, error } = await db.from('podium_orders').insert(row).select('id').single();
  if (error) throw error;
  const id = (data as { id: string }).id;
  return writtenOrder(db, id, () => toOrder({ ...row, id }));
}

export interface Member { id: string; name: string; avatarUrl: string | null; isCore: boolean; isStaff: boolean }

/** Every member who could be in a round's audience (removed ones out). A failed read throws: "nobody" is who a reminder would go to. */
export async function members(db: Db): Promise<Member[]> {
  const { data, error } = await db.from('athletes').select('id, name, avatar_url, role, is_core_runner, is_super_user, status');
  if (error) throw error;
  return ((data ?? []) as any[])
    .filter((a) => a.status !== 'removed')
    .map((a) => ({ id: a.id, name: a.name ?? '', avatarUrl: a.avatar_url ?? null, isCore: isCoreRunner(a), isStaff: isStaffRole(a.role) || a.is_super_user === true }));
}

/** The people a round is for — who gets "it's open", the reminder, and is counted as "not ordered yet". */
export async function audienceOf(db: Db, round: PodiumRound): Promise<Member[]> {
  return (await members(db)).filter((m) => audienceAllows(round, { athleteId: m.id, isCore: m.isCore, isStaff: m.isStaff }));
}

const siteRow = (s: SiteProduct) => ({
  url: s.url, image_url: s.imageUrl, price: s.price, regular_price: s.regularPrice, deal: s.deal, checked_at: new Date().toISOString(),
});

/**
 * "בדיקת מחירים ומבצעים מול האתר": every product again, by its saved link when it has one
 * (a link the admin pasted wins over the barcode search), else by barcode. A product the
 * site no longer has keeps its last values and is reported. Four at a time.
 */
export async function checkPrices(db: Db, products: PodiumProduct[]): Promise<{ updated: number; missing: string[]; changed: Array<{ name: string; from: number | null; to: number | null }> }> {
  let updated = 0;
  const missing: string[] = [];
  const changed: Array<{ name: string; from: number | null; to: number | null }> = [];
  const queue = [...products];
  const work = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      try {
        const s = p.url ? await readItem(p.url) : await findByBarcode(p.barcode);
        if (!s || s.price == null) { missing.push(p.name); continue; }
        await db.from('podium_products').update(siteRow(s)).eq('id', p.id);
        updated++;
        const now = s.regularPrice ?? s.price;
        if (now !== p.price) changed.push({ name: p.name, from: p.price, to: now });
      } catch { missing.push(p.name); }
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  return { updated, missing, changed };
}

/** "הוספת קישור": the admin found the product on the site — read it and save it on the product. */
export async function linkProduct(db: Db, id: string, url: string): Promise<PodiumProduct> {
  const s = await readItem(url);
  if (s.price == null) throw new Error('no price on that page');
  const { data, error } = await db.from('podium_products').update(siteRow(s)).eq('id', id).select('*').single();
  if (error) throw error;
  return toProduct(data);
}

/** How many of each product arrived for a round; a product with no row arrived in full. */
export async function loadReceived(db: Db, roundId: string, ordered: Map<string, number>): Promise<{ received: Record<string, number>; recorded: boolean }> {
  const { data, error } = await db.from('podium_received').select('product_id, quantity').eq('round_id', roundId);
  if (error) return { received: Object.fromEntries(ordered), recorded: false };
  const rows = (data ?? []) as Array<{ product_id: string; quantity: number }>;
  const received: Record<string, number> = Object.fromEntries(ordered);
  for (const r of rows) received[r.product_id] = r.quantity;
  return { received, recorded: rows.length > 0 };
}
