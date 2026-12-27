// @vitest-environment happy-dom
// The coach's today: trainees with nothing connected, who missed Sunday and Monday as far as the plan knows. They are a
// group of their own, not "on plan", with no red day and no "well done". Built by the real board. Synthetic data only.
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { buildCoachBoard, type FeedbackRow } from '@/lib/academy/coach-today';
import type { AthleteAdherence } from '@/lib/academy/report';

const TODAY = '2026-12-15'; // Tuesday
const t = he.management;
const NO_WATCH = he.academyMembers.noWatch;
const session = (date: string, ran: boolean) => ({
  date, name: 'Easy', completed: ran, planned: { date, name: 'Easy', distanceMin: 8000, distanceMax: 8000, durationSec: 2400 },
  actual: ran ? { id: date, date, distance: 8000, duration: 2400 } : null,
  distance: { plannedMin: 8000, plannedMax: 8000, actual: ran ? 8000 : null }, duration: { planned: 2400, actual: null, estimated: true },
});
const person = (name: string, ran: boolean) => ({ athleteId: name, name, week: { workouts: [session('2026-12-13', ran), session('2026-12-14', ran), session(TODAY, false)] } });
let people: Array<[name: string, ran: boolean]> = [];
let bare: string[] = [];
let feedback: FeedbackRow[] = [];
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string) => {
    if (key.includes('inbox')) return { data: { rows: [] }, mutate: () => {} };
    const board = buildCoachBoard({ today: TODAY, reports: [people.map(([n, ran]) => person(n, ran))] as unknown as AthleteAdherence[][], feedback, noData: new Set(bare) });
    return { data: { today: TODAY, ...board, events: [] }, mutate: () => {} };
  },
}));
const { AcademyCoachToday } = await import('@/components/management/AcademyCoachToday');
const show = () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyCoachToday /></NextIntlClientProvider>); };
const text = () => document.body.textContent!;
const group = (title: string) => Array.from(document.querySelectorAll('section')).find((s) => s.querySelector('h2')?.textContent?.startsWith(title));
const times = (s: string) => text().split(s).length - 1;
const red = () => document.querySelectorAll('i.bg-accent-red').length;
afterEach(() => { cleanup(); feedback = []; localStorage.clear(); });

it('a group of their own: not on plan, not counted there, named once, no red day', () => {
  people = [['Bare One', false], ['Bare Two', false], ['Runner Fine', true]];
  bare = ['Bare One', 'Bare Two'];
  show();
  expect(group(t.onPlan)!.textContent).toContain(`${t.onPlan} · 1`);
  expect(group(t.onPlan)!.textContent).not.toContain('Bare');
  expect(group(NO_WATCH)!.textContent).toContain(`${NO_WATCH} · 2`);
  expect(times('Bare One')).toBe(1);
  expect(text()).not.toContain(t.allGood);
  expect(red()).toBe(0);
});

it('opens from there, says why, and the button is "message", not "well done"', () => {
  people = [['Bare One', false], ['Runner Fine', true]];
  bare = ['Bare One'];
  show();
  fireEvent.click(within(group(NO_WATCH)!).getByRole('button', { name: /Bare One/ }));
  const card = document.querySelector('article')!;
  expect(card.textContent).toContain('Bare One');
  expect(card.textContent).toContain(NO_WATCH);
  expect(card.textContent).toContain(t.message);
  expect(card.textContent).not.toContain(t.wellDone);
  expect(card.querySelector('i.bg-accent-red')).toBeNull();
  // Back to "needs attention": still in the group that counts them.
  fireEvent.click(document.querySelector('button.rounded-full')!);
  expect(group(NO_WATCH)!.textContent).toContain('Bare One');
});

it('with another reason they are only in the attention list, and it says that nothing is connected', () => {
  people = [['Bare One', false], ['Runner Fine', true]];
  bare = ['Bare One'];
  feedback = [{ athlete_id: 'Bare One', created_at: `${TODAY}T08:00:00Z`, feel: null, difficulty: null, pain: true, pain_detail: 'knee', wants_feedback: false, comment: null, coach_reply: null }];
  show();
  expect(group(NO_WATCH)).toBeUndefined();
  expect(times('Bare One')).toBe(1);
  expect(document.querySelector('article')!.textContent).toContain(NO_WATCH);
});

it('everybody connected: the streak, the red days and "well done" are as before', () => {
  people = [['Runner Late', false], ['Runner Fine', true]];
  bare = [];
  show();
  expect(text()).toContain(t.reasonMissed.replace('{n}', '3'));
  expect(red()).toBe(2);
  expect(text()).not.toContain(NO_WATCH);
  fireEvent.click(within(group(t.onPlan)!).getByRole('button', { name: /Runner Fine/ }));
  expect(text()).toContain(t.wellDone);
});
