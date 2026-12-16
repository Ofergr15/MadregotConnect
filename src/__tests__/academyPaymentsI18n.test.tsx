import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { MentorPayout, PaymentBoard, PaymentRowView, PaymentState } from '@/lib/academy/payments';

vi.mock('@/components/ui', () => ({
  Sheet: ({ title, children }: { title: string; children: React.ReactNode }) => <div><h2>{title}</h2>{children}</div>,
}));

import { PaymentsView } from '@/components/academy/AcademyPayments';

const row = (name: string, state: PaymentState, over: Partial<PaymentRowView> = {}) => ({
  athleteId: name, name, state, bandNumber: 2, coachName: 'Dana', monthlyAmountIls: 450,
  daysSinceLink: null, note: null, ...over,
}) as PaymentRowView;

const unpaid = [
  row('Avi', 'link_overdue', { daysSinceLink: 9 }),
  row('Guy', 'failed'),
  row('Noa', 'awaiting_link', { bandNumber: null }),
  row('Tal', 'unpaid'),
  row('Gil', 'link_pending'),
  row('Lee', 'cancelled'),
];
const paid = [row('Roy', 'paid')];
const board = {
  period: '2026-09-01', rows: [...unpaid, ...paid], unpaid, paid, freeRiders: unpaid.slice(0, 3), needsAttention: 4,
  kpi: { trainees: 7, collectedIls: 450, expectedIls: 3150, activeStandingOrders: 1, unpaid: 4, awaitingLink: 1 },
} as unknown as PaymentBoard;
const payouts = [{ coachId: 'd', coachName: 'Dana', trainees: 7, payoutIls: 0, rateMissing: true }] as unknown as MentorPayout[];

const html = (locale: 'he' | 'en', over: Partial<PaymentBoard> = {}) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <PaymentsView
      board={{ ...board, ...over }}
      payouts={payouts}
      economics={{ grossIls: 450, vatIls: 69, mentorIls: 120, partnersIls: 100, remainingIls: 161 } as never}
      economicsBasis={{ feesRecorded: 5, trainees: 7, mentorTotalIls: 0 }}
      ratesMissing
    />
  </NextIntlClientProvider>,
);

describe('AcademyPayments copy', () => {
  it('Hebrew reads as it did before the move, numbers still LTR-isolated', () => {
    const out = html('he');
    for (const s of [
      'ספטמבר <bdi dir="ltr">2026</bdi>',
      '<bdi dir="ltr">7</bdi> מתאמנים · נאסף ₪450 מתוך ₪3,150',
      ' — הקישור נשלח לפני <bdi dir="ltr">9</bdi> ימים ולא הוקמה הוראת קבע.',
      ' — הוראת הקבע נכשלה ולא חודשה.',
      ' — לא נשלח קישור תשלום.',
      'מתאמנים פעילים שמקבלים ליווי בחינם.',
      'כאן רק <b>מצב</b>: קישור נשלח',
      'ממוצע על <bdi dir="ltr">5</bdi> מתוך <bdi dir="ltr">7</bdi> מתאמנים',
      'חסר סכום חודשי ל<bdi dir="ltr">2</bdi> מתאמנים, ולכן ההכנסות',
      'תשלום למלווים · ספטמבר',
      '<bdi dir="ltr">4</bdi> דורשים טיפול',
      'דבוקה <bdi dir="ltr">2</bdi> · מלווה: <bdi dir="ltr">Dana</bdi>',
      'aria-label="סימון כשולם · Avi"',
    ]) expect(out).toContain(s);
    expect(html('he', { freeRiders: unpaid.slice(0, 1) })).toContain('מתאמן פעיל שמקבל ליווי בחינם.');
  });

  it('English has no Hebrew left and counts one and many', () => {
    const out = html('en');
    expect(out).not.toMatch(/[֐-׿]/);
    expect(out).not.toContain('academy.payments');
    for (const s of ['September <bdi dir="ltr">2026</bdi>', '<bdi dir="ltr">4</bdi> need attention', 'Standing order failed']) {
      expect(out).toContain(s);
    }
    expect(html('en', { needsAttention: 1 })).toContain('<bdi dir="ltr">1</bdi> needs attention');
  });
});
