// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const h = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));

vi.mock('@/lib/api', () => ({ useApi: (url: string) => ({ data: h.data[url] }) }));
vi.mock('@/components/club-numbers/charts', () => ({
  WeekColumns: ({ nowLabel }: { nowLabel: string }) => <span>[{nowLabel}]</span>,
  Spark: () => null,
}));

import { NewsHome } from '@/components/home/NewsHome';

const NUMS = {
  overview: {
    club: {
      weeklyKm: [{ km: 1000 }, { km: 1100 }],
      soFar: 420, lastSame: 400, projected: 1200,
      ranThisWeek: 31, newThisMonth: 4, members: 57,
    },
  },
  growth: { activeByWeek: [10, 20, 30], packsByWeek: { A: [3, 5] } },
  weeks: ['w1', 'w2', 'w3'],
};

function show(locale: 'he' | 'en') {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <NewsHome />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  return document.body.textContent ?? '';
}

describe('NewsHome copy', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12)); // Friday 18.12
    h.data = {
      '/api/admin/needs-you': { join: 2, joinOldestDays: 3, reports: 1 },
      '/api/staff/attention': { pain: 1, wantsReply: 2, people: 3, total: 3 },
      '/api/admin/club-numbers': NUMS,
    };
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('reads in Hebrew exactly as before the strings moved', () => {
    const text = show('he');
    for (const s of [
      'מה חדש?', 'יום שישי, 18.12', 'דורש אותך', 'בקשות הצטרפות', 'הוותיק מחכה 3 ימים',
      'משוב עם כאב', '1 עם כאב · 2 מבקשים תשובה', 'דיווחים חדשים', 'מה לא עובד לאנשים',
      'המועדון', 'ק״מ בשבוע שעבר', '▲ 10% משבוע קודם', '[השבוע]', 'השבוע עד עכשיו: 420 ק״מ · צפי 1,200',
      'רצו השבוע', 'הצטרפו החודש', '57 חברי מועדון', 'בכל דבוקה', 'לכל המספרים',
      'הזמנת רץ', 'שם, מייל ודבוקה — והקישור יוצא', 'פרסום השבוע', 'טקסט לאימון מחר', 'עדכון למועדון', 'תמונות מהאימון',
    ]) expect(text).toContain(s);
  });

  it('falls back to the reply and runner-count lines', () => {
    h.data['/api/admin/needs-you'] = { join: 1, joinOldestDays: 0, reports: 0 };
    h.data['/api/staff/attention'] = { pain: 0, wantsReply: 2, people: 1, total: 1 };
    expect(show('he')).toContain('משוב שמחכה לתשובה1 רצים');
    cleanup();
    const text = show('en');
    expect(text).toContain('Waiting for your approval');
    expect(text).toContain('Feedback awaiting a reply1 runner');
  });

  it('reads in English', () => {
    const text = show('en');
    for (const s of [
      "What's new?", 'Friday, 18.12', 'Needs you', 'The oldest has waited 3 days', '1 with pain · 2 want a reply',
      '▲ 10% vs the week before', 'This week so far: 420 km · projected 1,200', '57 club members', 'Invite a runner',
    ]) expect(text).toContain(s);
    expect(text).not.toMatch(/[֐-׿]/);
  });
});
