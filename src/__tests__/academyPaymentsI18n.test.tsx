// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { PaymentsView } from '@/components/academy/AcademyPayments';
import type { PaymentBoard, PaymentRowView } from '@/lib/academy/payments';

const row = (over: Partial<PaymentRowView>): PaymentRowView => ({
  athleteId: 'a1',
  name: 'Dana',
  bandNumber: 2,
  coachId: 'c1',
  coachName: 'Avi',
  state: 'unpaid',
  status: 'active' as PaymentRowView['status'],
  monthlyAmountIls: 400,
  paidAmountIls: null,
  paidSource: null,
  daysSinceLink: null,
  coachedForFree: false,
  needsAttention: true,
  note: null,
  ...over,
});

const unpaid = row({ athleteId: 'a1', name: 'Dana', state: 'link_overdue', daysSinceLink: 9, coachedForFree: true });
const paid = row({ athleteId: 'a2', name: 'Uri', state: 'paid', bandNumber: null, coachName: null, needsAttention: false });

const board: PaymentBoard = {
  period: '2026-09-01',
  rows: [unpaid, paid],
  unpaid: [unpaid],
  paid: [paid],
  kpi: { trainees: 2, activeStandingOrders: 1, unpaid: 1, awaitingLink: 0, coachedForFree: 1, collectedIls: 400, expectedIls: 800 },
  freeRiders: [unpaid],
  needsAttention: 1,
};

const show = (locale: 'he' | 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PaymentsView
        board={board}
        payouts={[{ coachId: 'c1', coachName: 'Avi', trainees: 1, payoutIls: 0, perTraineeIls: 0, storedPerTraineeIls: null, storedMonthlyFlatIls: null, rateMissing: true }]}
        economics={{ grossIls: 400, vatIls: 61, mentorIls: 150, partnersIls: 20, remainingIls: 169, remainingShare: 0.42 }}
        economicsBasis={{ feesRecorded: 1, trainees: 2, mentorTotalIls: 150 }}
        ratesMissing
      />
    </NextIntlClientProvider>,
  );

afterEach(() => cleanup());

describe('AcademyPayments copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.academyPayments).sort()).toEqual(Object.keys(he.academyPayments).sort());
  });

  it('renders the Hebrew copy unchanged', () => {
    const text = show('he').container.textContent ?? '';
    expect(text).toContain('ספטמבר 2026');
    expect(text).toContain('2 מתאמנים · נאסף ₪400 מתוך ₪800');
    expect(text).toContain('Dana — הקישור נשלח לפני 9 ימים ולא הוקמה הוראת קבע.');
    expect(text).toContain('מתאמן פעיל שמקבל ליווי בחינם.');
    expect(text).toContain('קישור ללא מענה');
    expect(text).toContain('דבוקה 2 · מלווה: Avi');
    expect(text).toContain('ללא דבוקה');
    expect(text).toContain('הכסף עצמו נשאר ב-GO');
    expect(text).toContain('תשלום למלווים · ספטמבר');
    expect(text).toContain('לא הוגדר');
    expect(text).toContain('חסר סכום חודשי ל1 מתאמנים');
    expect(text).toContain('1 דורשים טיפול');
  });

  it('speaks English with no Hebrew left on the screen', () => {
    const { container } = show('en');
    const text = container.textContent ?? '';
    expect(text).toContain('September 2026');
    expect(text).toContain('2 trainees · collected ₪400 of ₪800');
    expect(text).toContain('Link unanswered');
    expect(text).toContain('Pack 2 · Mentor: Avi');
    expect(text).toContain('Not set');
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Previous month');
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
  });
});
