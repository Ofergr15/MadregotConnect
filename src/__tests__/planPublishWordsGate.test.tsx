// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { DeadlineCard } from '@/lib/plan-builder/deadline';

/** With `send_approval_gate` on, a timed week goes out at its hour and its message only after an approval: no screen promises the message. Not read = no promise, and no word about an approval. Off: planPublishWordsOff.test.tsx. */

const h = vi.hoisted(() => ({ card: null as unknown }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2027-01-03') }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: (k: string | null) => ({ data: k ? { card: h.card } : undefined, mutate: async () => {} }) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => k === 'coach_plan_deadline' || k === 'saturday_plan_push', resetFeatureCache: () => {} }));
const { PlanDeadlineCard } = await import('@/components/plan-deadline/PlanDeadlineCard');
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');

const SAT18 = '2027-01-02T16:00:00.000Z';
let notTold = false;
let asked: string[], audience: object | null, gate: { messageApproval?: 'needed' | 'unread' };
beforeEach(() => {
  notTold = false;
  asked = []; gate = { messageApproval: 'needed' }; audience = { runners: 12, garmin: 7, academy: 3 };
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T10:00:00Z') });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/publish')) return Response.json(JSON.parse(String(init?.body)).mode === 'scheduled' ? { scheduled: true, publishAt: SAT18, ...gate } : { published: true, announceAt: notTold ? null : '2027-01-01T11:00:00.000Z', ...(notTold ? { notTold } : {}), ...gate });
    return Response.json({ week: '2027-01-03', published: null, draft: { id: 'v', version: 1, state: 'draft', publish_at: null, body: { workouts: [] } }, push: null, audience, ...gate });
  }));
  window.confirm = (s?: string) => { asked.push(String(s)); return true; };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const inLang = (l: 'he' | 'en', x: React.ReactNode) => render(<NextIntlClientProvider locale={l} messages={l === 'he' ? he : en} timeZone="Asia/Jerusalem">{x}</NextIntlClientProvider>);
const bar = () => (document.body.textContent ?? '').replace(/[\u2066-\u2069]/g, '');

const PROMISE = /תישלח התראה|וההודעה לרצים תצא|תצא ב־|עם הודעה|A notification|told at|goes out at \d|with a message/;

it.each([
  ['he', 'לתזמן', 'לפרסם עכשיו', 'התוכנית יוצאת בשעה שנקבעה. ההודעה תצא רק אחרי אישור, ובלי אישור היא לא תישלח.', 'ההודעה תצא רק אחרי אישור.', 'השבוע פורסם. ההודעה תצא רק אחרי אישור.'],
  ['en', 'Schedule', 'Publish now', 'The plan goes out at the hour that was set. The message goes out only after approval; without it, it is not sent.', 'The message goes out only after approval.', 'The week is published. The message goes out only after approval.'],
] as const)('on: the week table says so before, in the question and after (%s)', async (lang, time, now, line, held, out) => {
  const approval = lang === 'he' ? 'רק אחרי אישור' : 'only after approval';
  inLang(lang, <WeekEditor />);
  fireEvent.click(await screen.findByRole('button', { name: time }));
  const said = (await screen.findByRole('status')).textContent;
  expect(said).toContain('18:00'); expect(said).not.toContain(held); // the line at the button says it, once
  expect(bar()).toContain(line); expect(bar()).not.toMatch(PROMISE);
  expect(document.body.textContent?.split(approval).length).toBe(2);
  fireEvent.click(screen.getByRole('button', { name: now }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe(out));
  expect(asked[0].endsWith(` ${held}`)).toBe(true); expect(asked[0]).toContain('12'); expect(asked[0]).not.toMatch(PROMISE);
});
it.each(['he', 'en'] as const)('not read: no promise, and nothing about an approval (%s)', async (lang) => {
  gate = { messageApproval: 'unread' }; audience = null;
  const w = (lang === 'he' ? he : en).webAdmin.week;
  inLang(lang, <WeekEditor />);
  fireEvent.click(await screen.findByRole('button', { name: w.timeIt }));
  await screen.findByRole('status');
  expect(bar()).not.toMatch(PROMISE);
  fireEvent.click(screen.getByRole('button', { name: w.publishNowShort }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe(w.publishedOk));
  expect(asked).toEqual([w.publishConfirmHeldUnread]);
  expect(bar()).not.toMatch(PROMISE); expect(bar()).not.toMatch(/אישור|approval/);
});
it.each([
  ['he', 'needed', 'יוצא בשבת ב־18:00. ההודעה תצא רק אחרי אישור✓', 'יוצא בשבת ב־18:00. ההודעה תצא רק אחרי אישור.'],
  ['he', 'unread', 'יוצא בשבת ב־18:00✓', 'יוצא בשבת ב־18:00.'],
  ['en', 'needed', 'Saturday at 18:00. The message goes out only after approval✓', 'Saturday at 18:00. The message goes out only after approval.'],
  ['en', 'unread', 'Goes out Saturday at 18:00✓', 'Saturday at 18:00.'],
] as const)('the deadline card (%s, %s)', (lang, messageApproval, club, all) => {
  const base: DeadlineCard = { week: '2027-01-03', view: 'coach', deadline: '2027-01-02T12:00:00.000Z', usual: SAT18, late: false, off: false, mayOff: false, done: false, outAt: SAT18, club: { state: 'timed', at: SAT18 }, trainees: null, coaches: [], noCoach: 0, messageApproval };
  const said = (c: Partial<DeadlineCard>) => { cleanup(); h.card = { ...base, ...c }; inLang(lang, <PlanDeadlineCard enabled />); return bar(); };
  expect(said({ trainees: { done: 0, total: 1, missing: [{ id: 't', name: 'T', draft: false }] } })).toContain(club);
  const mine = { done: 1, total: 1, missing: [] };
  for (const c of [{ trainees: mine }, {}, { club: null, trainees: mine }]) expect(said({ done: true, ...c }).endsWith(all)).toBe(true);
});

it.each(['needed', 'unread', undefined] as const)('some were not told: the message has not gone out, and not "some runners" while it is held (%s)', async (answer) => {
  notTold = true; gate = answer ? { messageApproval: answer } : {};
  const w = he.webAdmin.week;
  inLang('he', <WeekEditor />);
  fireEvent.click(await screen.findByRole('button', { name: w.publishNowShort }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe(answer ? 'השבוע פורסם. ההודעה עוד לא יצאה.' : w.publishedNotTold));
});
