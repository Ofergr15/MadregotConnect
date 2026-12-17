// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const state = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({ useApi: (url: string) => ({ data: state.data[url] }) }));

import { NewsHome } from '@/components/home/NewsHome';

const NUMBERS = {
  weeks: ['2026-11-30', '2026-12-07', '2026-12-14'],
  overview: { club: { weeklyKm: [{ km: 1000 }, { km: 1250 }], soFar: 600, lastSame: 500, projected: 1300, ranThisWeek: 21, newThisMonth: 3, members: 48 } },
  growth: { activeByWeek: [18, 20, 21], packsByWeek: { A: [7, 9] } },
};
const screen = (locale: 'he' | 'en') => render(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><NewsHome /></NextIntlClientProvider>,
).container;
const HEBREW = /[֐-׿]/;

describe('NewsHome copy', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 17, 12));
    state.data = {
      '/api/admin/needs-you': { join: 2, joinOldestDays: 4, reports: 1 },
      '/api/staff/attention': { pain: 1, wantsReply: 2, people: 3, total: 3 },
      '/api/admin/club-numbers': NUMBERS,
    };
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('reads in Hebrew exactly as it did before the move', () => {
    const el = screen('he');
    for (const s of ['מה חדש?', 'יום חמישי, 17.12', 'דורש אותך', 'הוותיק מחכה 4 ימים', 'משוב עם כאב', '1 עם כאב · 2 מבקשים תשובה', 'מה לא עובד לאנשים',
      '▲ 25% משבוע קודם', 'השבוע עד עכשיו: 600 ק״מ · צפי 1,300', '48 חברי מועדון', 'בכל דבוקה', 'לכל המספרים']) expect(el.textContent).toContain(s);
    for (const s of ['25%', '600', '1,300', '48']) expect(el.innerHTML).toContain(`<bdi dir="ltr">${s}</bdi>`);
  });

  it('the rows with nothing in pain and no old request', () => {
    state.data['/api/admin/needs-you'] = { join: 1, joinOldestDays: 1, reports: 0 };
    state.data['/api/staff/attention'] = { pain: 0, wantsReply: 2, people: 3, total: 2 };
    const text = screen('he').textContent;
    for (const s of ['מחכים לאישור שלך', 'משוב שמחכה לתשובה', '3 רצים']) expect(text).toContain(s);
  });

  it('the whole screen is English in English, the + menu included', () => {
    const el = screen('en');
    fireEvent.click(el.querySelector('button[aria-label="New action"]')!);
    expect(el.querySelectorAll('[role="menuitem"]')).toHaveLength(5);
    for (const s of ["What's new?", 'Thursday, 17.12', 'Invite a runner', 'This week so far: 600 km · projected 1,300']) expect(el.textContent).toContain(s);
    expect(el.innerHTML).not.toMatch(HEBREW);
    expect(el.innerHTML).not.toContain('newsHome.');
  });
});
