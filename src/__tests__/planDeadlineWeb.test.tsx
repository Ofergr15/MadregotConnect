// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { DeadlineCard } from '@/lib/plan-builder/deadline';

/** Item 145 on the website: the card on the staff's home, and the day and hour in the week table. Off = neither. Synthetic people. */

const h = vi.hoisted(() => ({ card: null as unknown, asked: [] as unknown[], on: true }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2027-01-03') }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: (k: string | null) => { h.asked.push(k); return { data: k ? { card: h.card } : undefined, mutate: async () => {} }; } }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => k === 'coach_plan_deadline' && h.on, resetFeatureCache: () => {} }));
const { PlanDeadlineCard } = await import('@/components/plan-deadline/PlanDeadlineCard');
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');
const { hourChoices, startHour } = await import('@/lib/plan-builder/hour-choice');

const SAT18 = '2027-01-02T16:00:00.000Z';
const base: DeadlineCard = { week: '2027-01-03', view: 'coach', deadline: '2027-01-02T12:00:00.000Z', usual: SAT18, late: false, off: false, mayOff: false, done: false, outAt: null, club: null, trainees: null, coaches: [], noCoach: 0 };
const miss = (...names: string[]) => names.map((name, i) => ({ id: `t${i}`, name, draft: false }));
const text = (card: Partial<DeadlineCard> | null, locale: 'he' | 'en' = 'he') => {
  h.card = card && { ...base, ...card };
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><PlanDeadlineCard enabled /></NextIntlClientProvider>);
  return (document.body.textContent ?? '').replace(/[\u2066-\u2069]/g, '');
};
beforeEach(() => { h.on = true; h.asked = []; vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T10:00:00Z') }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the card', () => {
  it('off: nothing is asked and nothing is shown', () => {
    h.on = false;
    expect(text({ club: { state: 'none', at: null } })).toBe('');
    expect(h.asked.every((k) => k === null)).toBe(true);
  });
  it('a coach: what is missing, until when, and one black button to it', () => {
    const s = text({ club: { state: 'none', at: null }, trainees: { done: 3, total: 8, missing: miss('א', 'ב', 'ג', 'ד', 'ה') } });
    for (const x of ['רק לצוות', 'התוכנית לשבוע של 3.1', 'להזין עד שבת ב־14:00', 'נשארו 26 שעות', 'השבוע של הדבוקות', 'עוד לא הוזן', 'ועוד 2', '3 מתוך 8 הוזנו']) expect(s).toContain(x);
    expect(screen.getByText('להזנת השבוע של הדבוקות').getAttribute('href')).toBe('/dashboard/plan/new?week=1');
  });
  it('timed says when; one left is named, and the button opens theirs', () => {
    const s = text({ club: { state: 'timed', at: SAT18 }, trainees: { done: 7, total: 8, missing: [{ id: 't9', name: 'ט', draft: true }] } });
    expect(s).toContain('יוצא בשבת ב־18:00 עם הודעה'); expect(s).toContain('ט (טיוטה)');
    expect(screen.getByText('להזנת התוכנית של ט').getAttribute('href')).toContain('athleteId=t9');
  });
  it('a week that lost its timing says so, and is not just a draft', () => {
    const s = text({ club: { state: 'draft', at: null, lost: true }, trainees: { done: 7, total: 8, missing: [{ id: 't9', name: 'ט', draft: true, lost: true }] } });
    expect(s).toContain('התזמון בוטל. צריך לתזמן שוב.'); expect(s).toContain('ט (התזמון בוטל)');
  });
  it('after 14:00', () => {
    expect(text({ late: true, trainees: { done: 0, total: 1, missing: miss('א') } })).toContain('השעה 14:00 עברה, ועדיין אפשר להזיןתוכנית שתוזן עכשיו תצא בשעה שתיבחר.');
    cleanup();
    const s = text({ late: true, view: 'manager', mayOff: true, club: { state: 'out', at: null }, coaches: [{ id: 'a', name: 'מא', done: 6, total: 8, missing: miss('א', 'ב') }, { id: 'b', name: 'מב', done: 1, total: 1, missing: [] }] });
    expect(s).toContain('השעה 14:00 עברה, ועדיין אפשר להזיןחסר אצל מאמן אחד.תוכנית שתוזן עכשיו תצא בשעה שתיבחר.'); expect(s).not.toContain('מב'); expect(s).not.toContain('להזנת התוכנית');
  });
  it('a manager on Friday: how many are left at each coach, and who has none', () => {
    const s = text({ view: 'manager', coaches: [{ id: 'a', name: 'מא', done: 3, total: 8 }, { id: 'b', name: 'מב', done: 6, total: 6 }, { id: 'c', name: 'מג', done: 1, total: 2 }], noCoach: 1 });
    for (const x of ['נשארו 26 שעות.', 'חסרים 5 מתאמנים', 'לא חסר אף מתאמן', 'חסר מתאמן אחד', 'אף מאמן לא קיבל תזכורתמתאמן אחד']) expect(s).toContain(x);
  });
  it('taking the reminder back fails: it says that, and not "not saved"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 500 })));
    expect(text({ off: true, view: 'manager', mayOff: true })).toContain('סומן שאין תוכנית לשבוע הזה.המאמנים לא יקבלו תזכורת.');
    fireEvent.click(screen.getByText('להחזיר את התזכורת למאמנים'));
    expect((await screen.findByRole('alert')).textContent).toBe('התזכורת לא הוחזרה. אפשר לנסות שוב.');
  });
  it('all in, and a week with no plan', () => {
    expect(text({ done: true, outAt: SAT18, club: { state: 'timed', at: SAT18 }, trainees: { done: 2, total: 2, missing: [] } })).toContain('השבוע של הדבוקות והמתאמנים יוצא בשבת ב־18:00, עם הודעה.');
    cleanup();
    expect(text({ off: true, view: 'manager', mayOff: true })).toContain('להחזיר את התזכורת');
  });
  it('in English there is no Hebrew left', () => {
    expect(text({ club: { state: 'draft', at: null }, trainees: { done: 0, total: 5, missing: miss('A', 'B', 'C', 'D', 'E') } }, 'en')).not.toMatch(/[֐-׿]/);
    expect(Object.keys(en.planDeadline).sort()).toEqual(Object.keys(he.planDeadline).sort());
  });
});

describe('the hours to choose from', () => {
  const now = new Date('2027-01-02T10:20:00Z'); // Saturday 12:20
  it('as it is timed, else Saturday 18:00, else the next round hour', () => {
    expect(startHour('2027-01-03', null, now)).toEqual({ day: '2027-01-02', hour: 18 });
    expect(startHour('2027-01-03', '2027-01-02T18:00:00Z', now)).toEqual({ day: '2027-01-02', hour: 20 });
    expect(startHour('2027-01-03', null, new Date('2027-01-02T16:30:00Z'))).toEqual({ day: '2027-01-02', hour: 19 });
    expect(startHour('2027-01-03', null, new Date('2027-01-02T21:30:00Z'))).toEqual({ day: '2027-01-03', hour: 0 });
  });
  it('today only what is ahead', () => {
    expect(hourChoices('2027-01-02', now).hours[0]).toBe(13);
    expect(hourChoices('2027-01-03', now).hours).toHaveLength(23);
  });
});

describe('the week table', () => {
  const w = he.webAdmin.week;
  let sent: unknown[];
  let state: string;
  beforeEach(() => {
    sent = []; state = 'draft';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/publish')) { const b = JSON.parse(String(init?.body)); delete b.publishedId; sent.push(b); return Response.json({ scheduled: true, publishAt: b.publishAt ?? SAT18 }); }
      return Response.json({ week: '2027-01-03', published: null, draft: { id: 'v', version: 1, state, publish_at: state === 'scheduled' ? SAT18 : null, body: { workouts: [] } }, push: null, audience: { runners: 12, garmin: 7, academy: 3 } });
    }));
    window.confirm = () => true;
  });
  const open = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>);

  it('the hour is on the page and goes with the request', async () => {
    open();
    const day = await screen.findByLabelText(w.outDay) as HTMLSelectElement, hour = screen.getByLabelText(w.outHour) as HTMLSelectElement;
    expect([day.value, hour.value]).toEqual(['2027-01-02', '18']);
    fireEvent.change(hour, { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: w.timeIt }));
    await waitFor(() => expect(sent).toEqual([{ mode: 'scheduled', now: false, publishAt: '2027-01-02T18:00:00.000Z' }]));
  });
  it.each([['back in the academy', 200], ['still out of it', 403]])('a week that did not go out because the trainee was not there says so: %s', async (_n, status) => {
    h.on = false;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(status === 403 ? { error: 'not an academy trainee', code: 'not_academy', notSentAt: SAT18 }
      : { week: '2027-01-03', published: null, notSentAt: SAT18, draft: { id: 'v', version: 1, state: 'draft', publish_at: null, body: { workouts: [] } }, push: null, audience: { runners: 1, garmin: 0, academy: 1 } }, { status })));
    open();
    expect((await screen.findByText(/ולא פורסם, כי המתאמן לא היה אז באקדמיה/)).textContent).toContain('18:00');
    expect(document.body.textContent).not.toContain('not an academy trainee');
  });
  it('off: the page and the request as before', async () => {
    h.on = false; open();
    fireEvent.click(await screen.findByRole('button', { name: w.publishScheduled }));
    await waitFor(() => expect(sent).toEqual([{ mode: 'scheduled', now: false }]));
    expect(screen.queryByLabelText(w.outHour)).toBeNull();
  });
});
