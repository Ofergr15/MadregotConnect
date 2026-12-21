// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * WEB-GAPS #5: "coach is late" on the web, behind coach_late (the native flag, so both apps turn
 * on together). The coach's control on today's session box (components/day-session/
 * CoachLateControl → POST / DELETE /api/day-session/late) and the runners' feed banner
 * (CoachLateBanner → GET …/late). Pure rules in lib/day-session/late-view, mirroring native
 * CoachLateMath.
 */

let flags: Record<string, boolean> = {};
let me: Record<string, unknown> | undefined;
let lateAnswer: unknown;
let viewingAs = false;
const asked: string[] = [];

vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => flags[k] === true }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  useApi: (key: string | null) => {
    if (key) asked.push(key);
    if (key === '/api/auth/me') return { data: me };
    if (key?.startsWith('/api/day-session/late?')) return { data: lateAnswer };
    return { data: undefined };
  },
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ 'Content-Type': 'application/json' }) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => viewingAs }));

import { CoachLateControl } from '@/components/day-session/CoachLateControl';
import { CoachLateBanner } from '@/components/day-session/CoachLateBanner';
import { FEATURES } from '@/lib/features/flags';
import {
  LATE_CHIPS, LATE_DEFAULT, clockMinutes, lateBannerVisible, lateBody, lateControlFor, lateStartsAt,
} from '@/lib/day-session/late-view';

const HEBREW = /[֐-׿]/;
const fetchMock = vi.fn();
const TODAY = '2026-12-21';
const onChange = vi.fn();

const wrap = (locale: 'he' | 'en', node: React.ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
function mountControl(late: { minutes: number; note: string | null; at: string } | null = null, locale: 'he' | 'en' = 'he') {
  return render(wrap(locale, <CoachLateControl session={{ date: TODAY, startTime: '18:30', late }} onChange={onChange} />));
}
const button = (label: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent === label);
async function click(label: string) {
  const b = button(label);
  if (!b) throw new Error(`no button ${label}; have ${[...document.body.querySelectorAll('button')].map((x) => x.textContent).join('|')}`);
  await act(async () => { fireEvent.click(b); });
}
const text = () => (document.body.textContent ?? '').replace(/\s+/g, ' ');

beforeEach(() => {
  flags = { coach_late: true };
  me = { role: 'coach', roles: ['coach'] };
  viewingAs = false;
  lateAnswer = undefined;
  asked.length = 0;
  onChange.mockReset();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ recipients: 7, notified: 6 }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the rules (native CoachLateMath)', () => {
  it('chips and the default', () => {
    expect([...LATE_CHIPS]).toEqual([5, 10, 15, 20, 30]);
    expect(LATE_DEFAULT).toBe(10);
  });

  it('the new start is the session start plus the delay, never past midnight', () => {
    expect(clockMinutes('18:30')).toBe(1110);
    expect(clockMinutes('18:30:00')).toBe(1110);
    expect(clockMinutes('25:00')).toBeNull();
    expect(clockMinutes(null)).toBeNull();
    expect(lateStartsAt('18:30', 15)).toBe('18:45');
    expect(lateStartsAt('18:50', 20)).toBe('19:10');
    expect(lateStartsAt('23:50', 20)).toBeNull();
  });

  it('the banner: today only, until the delayed start', () => {
    const late = { date: TODAY, minutes: 10, originalStartsAt: '18:30' };
    expect(lateBannerVisible(late, TODAY, 18 * 60 + 39)).toBe(true);
    expect(lateBannerVisible(late, TODAY, 18 * 60 + 40)).toBe(false);
    expect(lateBannerVisible(late, '2026-12-22', 10 * 60)).toBe(false);
    expect(lateBannerVisible({ ...late, originalStartsAt: null }, TODAY, 0)).toBe(false);
    expect(lateBannerVisible(null, TODAY, 0)).toBe(false);
  });

  it('the body trims the note and the control shows on today\'s published, timed session only', () => {
    expect(lateBody(TODAY, 10, '  ')).toEqual({ date: TODAY, minutes: 10, note: null });
    expect(lateBody(TODAY, 5, ' traffic ')).toEqual({ date: TODAY, minutes: 5, note: 'traffic' });
    const s = { date: TODAY, publishedAt: '2026-12-20T10:00:00Z', startTime: '18:30' };
    expect(lateControlFor(s, TODAY)).toBe(true);
    expect(lateControlFor({ ...s, publishedAt: null }, TODAY)).toBe(false);
    expect(lateControlFor({ ...s, startTime: null }, TODAY)).toBe(false);
    expect(lateControlFor({ ...s, date: '2026-12-22' }, TODAY)).toBe(false);
  });

  it('coach_late stays off by default', () => {
    expect(FEATURES.coach_late.defaultEnabled).toBe(false);
  });
});

describe('the coach control', () => {
  it('nothing while the flag is off, for a runner, or while viewing as', () => {
    flags = {};
    mountControl();
    expect(text()).toBe('');
    cleanup();
    flags = { coach_late: true };
    me = { role: 'runner', roles: ['runner'] };
    mountControl();
    expect(text()).toBe('');
    cleanup();
    me = { role: 'coach' };
    viewingAs = true;
    mountControl();
    expect(text()).toBe('');
  });

  it('pick, see the new start, confirm, POST, and tell the list', async () => {
    mountControl();
    await click('הודעת איחור');
    expect(text()).toContain('האימון יתחיל ב־18:40 במקום 18:30');
    await click('15 דק׳');
    expect(text()).toContain('האימון יתחיל ב־18:45 במקום 18:30');
    const input = document.body.querySelector('input')!;
    await act(async () => { fireEvent.change(input, { target: { value: ' traffic ' } }); });
    await click('המשך');
    expect(text()).toContain('לשלוח לכל הרשומים לאימון: מתחיל ב־18:45?');
    expect(fetchMock).not.toHaveBeenCalled();
    await click('לשלוח');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/day-session/late');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ date: TODAY, minutes: 15, note: 'traffic' });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('a sent notice: the delay, then "הגעתי" clears it with a DELETE', async () => {
    mountControl({ minutes: 10, note: 'traffic', at: '2026-12-21T15:00:00Z' });
    expect(text()).toContain('איחור של 10 דקות · מתחיל ב־18:40');
    expect(text()).toContain('traffic');
    await click('הגעתי');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`/api/day-session/late?date=${TODAY}`);
    expect(init.method).toBe('DELETE');
    expect(onChange).toHaveBeenCalled();
  });

  it('"עדכון הזמן" reopens on the sent delay; a failure says so and keeps the picker', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 404 }));
    mountControl({ minutes: 20, note: null, at: '' });
    await click('עדכון הזמן');
    expect(document.body.querySelector('[aria-checked="true"]')?.textContent).toBe('20 דק׳');
    await click('המשך');
    await click('לשלוח');
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('לא הצליח. אפשר לנסות שוב.');
    expect(button('המשך')).toBeDefined();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('English renders with no Hebrew', async () => {
    mountControl(null, 'en');
    await click('Running late');
    expect(text()).toContain('The session will start at 18:40 instead of 18:30');
    expect(text()).not.toMatch(HEBREW);
  });
});

describe('the runners\' banner', () => {
  const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }); vi.setSystemTime(new Date(iso)); };
  const notice = { date: TODAY, minutes: 10, note: 'parking', at: '', originalStartsAt: '18:30', startsAt: '18:40' };

  it('off: no read at all', () => {
    flags = {};
    render(wrap('he', <CoachLateBanner />));
    expect(text()).toBe('');
    expect(asked.some((k) => k.startsWith('/api/day-session/late'))).toBe(false);
  });

  it('shows today\'s notice before the new start, reading today\'s date', () => {
    at('2026-12-21T16:00:00+02:00');
    lateAnswer = { late: notice };
    render(wrap('he', <CoachLateBanner />));
    expect(asked).toContain(`/api/day-session/late?date=${TODAY}`);
    expect(document.body.querySelector('[data-testid="coach-late-banner"]')?.textContent?.replace(/\s+/g, ' '))
      .toBe('האימון של היום מתעכב ב־10 דקות · מתחיל ב־18:40parking');
  });

  it('gone once the delayed start has passed, or with no notice', () => {
    at('2026-12-21T18:41:00+02:00');
    lateAnswer = { late: notice };
    render(wrap('he', <CoachLateBanner />));
    expect(text()).toBe('');
    cleanup();
    at('2026-12-21T16:00:00+02:00');
    lateAnswer = { late: null };
    render(wrap('he', <CoachLateBanner />));
    expect(text()).toBe('');
  });

  it('English', () => {
    at('2026-12-21T16:00:00+02:00');
    lateAnswer = { late: { ...notice, note: null } };
    render(wrap('en', <CoachLateBanner />));
    expect(text()).toBe("Today's session is running 10 minutes late · starts at 18:40");
  });
});

describe('copy', () => {
  const heNs = (he as any).coachLate as Record<string, string>;
  const enNs = (en as any).coachLate as Record<string, string>;
  it('he/en parity, no Hebrew in English, no slash forms', () => {
    expect(Object.keys(enNs).sort()).toEqual(Object.keys(heNs).sort());
    for (const k of Object.keys(heNs)) {
      expect(enNs[k]).not.toMatch(HEBREW);
      expect(heNs[k]).not.toMatch(/\/ת|\/ה\b|\/י\b/);
    }
  });
});
