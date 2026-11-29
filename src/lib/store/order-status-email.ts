// Store order status mails (task 307) — DRY-RUN PREVIEWS ONLY. Nothing in the app sends these yet:
// staff can look at what a member would get when their order is marked paid, ready or cancelled,
// via GET /api/admin/store/orders/:id/email-preview. Wiring a real send is the owner's call.
// Pure; pinned by storeOrderStatusEmail.test.ts.

import { APP_URL } from '@/lib/constants';
import { openInAppHref } from '@/lib/open-in-app';
import { renderEmail } from '@/lib/email/template';

export const ORDER_STATUSES = ['pending_payment', 'paid', 'fulfilled', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export function isOrderStatus(v: unknown): v is OrderStatus {
  return typeof v === 'string' && (ORDER_STATUSES as readonly string[]).includes(v);
}

/** The statuses a member would be mailed about. A new order is `pending_payment` and gets no status mail. */
export const MAILED_STATUSES: readonly OrderStatus[] = ['paid', 'fulfilled', 'cancelled'];

export interface OrderMailItem {
  name: string;
  size?: string | null;
  color?: string | null;
  quantity: number;
  unitPrice: number;
}

export interface OrderMailInput {
  orderId: string;
  status: OrderStatus;
  /** The member's first name for the greeting; null = no name in the greeting. */
  name: string | null;
  items: OrderMailItem[];
  total: number;
}

/** "#1a2b3c" — the first six of the order id, the way staff read it out. */
export function orderRef(orderId: string): string {
  return `#${orderId.replace(/-/g, '').slice(0, 6)}`;
}

const shekel = (n: number) => `${Math.round(n * 100) / 100} ₪`;

const COPY: Record<'paid' | 'fulfilled' | 'cancelled', { subject: string; eyebrow: string; title: string; line: string; pre: string }> = {
  paid: {
    subject: 'התשלום על ההזמנה התקבל',
    eyebrow: 'חנות המועדון',
    title: 'התשלום התקבל',
    line: 'קיבלנו את התשלום על ההזמנה. נעדכן כשהיא מוכנה לאיסוף.',
    pre: 'התשלום התקבל, ההזמנה בהכנה.',
  },
  fulfilled: {
    subject: 'ההזמנה מוכנה',
    eyebrow: 'חנות המועדון',
    title: 'ההזמנה מוכנה',
    line: 'ההזמנה מוכנה ונמסרה או מחכה לאיסוף באימון הקרוב.',
    pre: 'ההזמנה מוכנה.',
  },
  cancelled: {
    subject: 'ההזמנה בוטלה',
    eyebrow: 'חנות המועדון',
    title: 'ההזמנה בוטלה',
    line: 'ההזמנה בוטלה. אם זו טעות או שיש שאלה, אפשר לפנות לצוות המועדון.',
    pre: 'ההזמנה בוטלה.',
  },
};

/** The mail for one order at one status, or null for a status nobody is mailed about. */
export function orderStatusEmail(o: OrderMailInput): { subject: string; html: string } | null {
  if (o.status === 'pending_payment') return null;
  const c = COPY[o.status];
  const ref = orderRef(o.orderId);
  const first = (o.name ?? '').trim().split(/\s+/)[0] || '';
  const items: Array<[string, string]> = o.items.map((it) => {
    const variant = [it.size, it.color].filter(Boolean).join(' · ');
    return [`${it.quantity} × ${it.name}${variant ? ` (${variant})` : ''}`, shekel(it.quantity * it.unitPrice)];
  });
  return {
    subject: `🛒 ${c.subject} · ${ref}`,
    html: renderEmail({
      eyebrow: c.eyebrow,
      title: c.title,
      preheader: `${c.pre} ${ref}`,
      paragraphs: [first ? `היי ${first},` : 'היי,', c.line],
      rows: [...items, ['סה״כ', shekel(o.total)], ['מספר הזמנה', ref]],
      cta: { label: 'לחנות ←', href: openInAppHref(APP_URL, '/dashboard/store') },
    }),
  };
}
