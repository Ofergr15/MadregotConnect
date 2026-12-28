'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { quietLine, type QuietLineMember } from '@/lib/academy/quiet-line';

const num = (chunks: ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

/** The one sentence of lib/academy/quiet-line.ts. It wraps: the date and the plan are never cut off. */
export function QuietLineText({ member, today }: { member: QuietLineMember; today: string }) {
  const t = useTranslations('quietLine');
  const td = useTranslations('weekSetupDays');
  const { last, notConnected, plan } = quietLine(member, today);
  const day = (date: string) => ({
    weekday: td(`short${new Date(`${date}T12:00:00Z`).getUTCDay()}`),
    date: `${Number(date.slice(8, 10))}.${Number(date.slice(5, 7))}`,
  });
  return (
    <span data-quiet={last.kind}>
      {last.kind === 'days'
        ? last.date ? t.rich('daysSince', { n: last.days, ...day(last.date), num }) : t('days', { n: last.days })
        : t(last.kind)}
      {notConnected && <> · {t('notConnected')}</>}
      {plan && <> · {t.rich('plan', { done: plan.done, planned: plan.planned, num })}</>}
    </span>
  );
}
