// Store order statuses (migration 064's CHECK). Its own file so the client sheet can import it
// without pulling the mail builder (lib/email/template) into the browser bundle.

export const ORDER_STATUSES = ['pending_payment', 'paid', 'fulfilled', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export function isOrderStatus(v: unknown): v is OrderStatus {
  return typeof v === 'string' && (ORDER_STATUSES as readonly string[]).includes(v);
}

/** The statuses a member would be mailed about. A new order is `pending_payment` and gets no status mail. */
export const MAILED_STATUSES: readonly OrderStatus[] = ['paid', 'fulfilled', 'cancelled'];
