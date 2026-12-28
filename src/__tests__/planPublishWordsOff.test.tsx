// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { DeadlineCard } from '@/lib/plan-builder/deadline';

/** With `send_approval_gate` off, every word at a publish is as it was before the held words came in: this file runs the same on the commit before them. Written out, not read from messages. */

const h = vi.hoisted(() => ({ card: null as unknown }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2027-01-03') }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: (k: string | null) => ({ data: k ? { card: h.card } : undefined, mutate: async () => {} }) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: (k: string) => k === 'coach_plan_deadline' || k === 'saturday_plan_push', resetFeatureCache: () => {} }));
const { PlanDeadlineCard } = await import('@/components/plan-deadline/PlanDeadlineCard');
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');

const SAT18 = '2027-01-02T16:00:00.000Z';
let asked: string[], audience: object | null;
beforeEach(() => {
  asked = []; audience = { runners: 12, garmin: 7, academy: 3 };
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T10:00:00Z') });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/publish')) return Response.json(JSON.parse(String(init?.body)).mode === 'scheduled' ? { scheduled: true, publishAt: SAT18 } : { published: true, announceAt: '2027-01-01T11:00:00.000Z' });
    return Response.json({ week: '2027-01-03', published: null, draft: { id: 'v', version: 1, state: 'draft', publish_at: null, body: { workouts: [] } }, push: null, audience });
  }));
  window.confirm = (s?: string) => { asked.push(String(s)); return true; };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const inLang = (l: 'he' | 'en', x: React.ReactNode) => render(<NextIntlClientProvider locale={l} messages={l === 'he' ? he : en} timeZone="Asia/Jerusalem">{x}</NextIntlClientProvider>);
const bar = () => (document.body.textContent ?? '').replace(/[\u2066-\u2069]/g, '');

it.each([
  ['he', 'לתזמן', 'לפרסם עכשיו', 'ההודעה לרצים תצא בשעה העגולה הבאה, ולא בין 22:00 ל־07:00.', 'מתוזמן לפרסום יום שבת, 02.01, 18:00', 'השבוע פורסם. ההודעה תצא ב־13:00.',
    ['לפרסם את השבוע? 12 רצים פעילים, 7 מחוברים לגרמין. האימונים יישלחו לשעונים עכשיו, וההודעה לרצים תצא בשעה העגולה הבאה.', 'לפרסם את השבוע? 12 רצים פעילים, 7 מחוברים לגרמין. תישלח התראה ואימונים לשעונים.']],
  ['en', 'Schedule', 'Publish now', 'The runners are told at the next round hour, not between 22:00 and 07:00.', 'Scheduled to publish יום שבת, 02.01, 18:00', 'The week is published. The message goes out at 13:00.',
    ['Publish the week? 12 active runners, 7 connected to Garmin. The watch workouts go out now, and the runners are told at the next round hour.', 'Publish the week? 12 active runners, 7 connected to Garmin. A notification and the watch workouts go out.']],
] as const)('the week table (%s)', async (lang, time, now, hint, timed, out, asks) => {
  inLang(lang, <WeekEditor />);
  fireEvent.click(await screen.findByRole('button', { name: time }));
  expect((await screen.findByRole('status')).textContent).toBe(timed);
  expect(bar()).toContain(hint);
  expect(bar()).not.toMatch(/אישור|approval/);
  fireEvent.click(screen.getByRole('button', { name: now }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe(out));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: now }));
  await waitFor(() => expect(asked).toEqual(asks));
});

it.each([
  ['he', 'יוצא בשבת ב־18:00 עם הודעה✓', ['השבוע של הדבוקות והמתאמנים יוצא בשבת ב־18:00, עם הודעה.', 'השבוע של הדבוקות יוצא בשבת ב־18:00, עם הודעה.', 'השבוע של המתאמנים יוצא בשבת ב־18:00, עם הודעה.']],
  ['en', 'Goes out Saturday at 18:00 with a message✓', ["The packs' and the trainees' weeks go out Saturday at 18:00, with a message.", "The packs' week goes out Saturday at 18:00, with a message.", "The trainees' weeks go out Saturday at 18:00, with a message."]],
] as const)('the deadline card (%s)', (lang, club, all) => {
  const base: DeadlineCard = { week: '2027-01-03', view: 'coach', deadline: '2027-01-02T12:00:00.000Z', usual: SAT18, late: false, off: false, mayOff: false, done: false, outAt: SAT18, club: { state: 'timed', at: SAT18 }, trainees: null, coaches: [], noCoach: 0 };
  const said = (c: Partial<DeadlineCard>) => { cleanup(); h.card = { ...base, ...c }; inLang(lang, <PlanDeadlineCard enabled />); return bar(); };
  expect(said({ trainees: { done: 0, total: 1, missing: [{ id: 't', name: 'T', draft: false }] } })).toContain(club);
  const mine = { done: 1, total: 1, missing: [] };
  [{ trainees: mine }, {}, { club: null, trainees: mine }].forEach((c, i) => expect(said({ done: true, ...c }).endsWith(all[i])).toBe(true));
});
