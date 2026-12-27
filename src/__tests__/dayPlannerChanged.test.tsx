// @vitest-environment happy-dom
/** The coach plans a day and meanwhile another workout lands on it: the server is asked to refuse, and the coach chooses. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { DayPlanData } from '@/components/academy/book/types';
import { dayChanged, namesOnDay, sendToFreeDays } from '@/lib/academy/day-expected';

let data: DayPlanData;
const mutate = vi.fn();
vi.mock('@/lib/api', () => ({ useApi: () => ({ data, error: undefined, mutate }), apiHeaders: async () => ({}) }));
vi.mock('@/lib/tour/store', () => ({ useTourPractice: () => false }));
import { DayPlanner } from '@/components/academy/book/DayPlanner';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const other = (id: string) => ({ id, name: id, thresholdSec: 270, hasGarmin: true, lane: 2 as const, busy: false });
const day = (over: Record<string, unknown> = {}) => ({
  date: '2026-12-29', weekStart: '2026-12-27', dayOfWeek: 2,
  trainee: { id: 'me', name: 'Runner One', bandNumber: 2, lane: 2, bandLane: 2, thresholdSec: 280, hasGarmin: true },
  lanesDiffer: false, hasClubWeek: true,
  senior: { today: { dayOfWeek: 2, name: 'Tempo', clubName: 'Tempo', notes: null, model: null, steps: [{ type: 'steady', durationType: 'distance', durationValue: 8000 }] }, others: [] },
  existing: [{ dayOfWeek: 2, name: 'Easy 8', steps: [] }], checksExpected: true, others: [], ...over,
}) as unknown as DayPlanData;

let root: Root | null = null;
let posts: { recipients: string[]; expected?: string[] }[] = [];
let answers: { status: number; body: unknown }[] = [];
const onDone = vi.fn();
const refusal = (existing: string[], athleteId = 'me') => ({ status: 409, body: { code: 'day-changed', athleteId, existing } });
const sent = (...ids: string[]) => ({ status: 200, body: { results: ids.map((athleteId) => ({ athleteId, name: athleteId, status: 'sent' })), workout: { name: 'Tempo', notes: null } } });

beforeEach(() => {
  posts = []; answers = []; mutate.mockClear(); onDone.mockClear(); data = day();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    posts.push(JSON.parse(init.body));
    const a = answers.shift()!;
    if (a.status === 0) throw new TypeError('offline');
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  }));
});
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const ui = (locale: 'he' | 'en') => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <DayPlanner athleteId="me" date="2026-12-29" onClose={() => {}} onDone={onDone} />
  </NextIntlClientProvider>
);
async function mount(locale: 'he' | 'en' = 'he') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(ui(locale)); });
}
const press = async (text: string) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  expect(b, text).toBeTruthy();
  await act(async () => { b!.click(); });
};
const ask = () => document.querySelector('[role="alertdialog"]');

it('the paces set by hand were not read: a line with a retry, only then, and the day still opens', async () => {
  await mount();
  expect(document.body.textContent).not.toContain(he.loadError.partial);
  act(() => root?.unmount()); document.body.innerHTML = '';
  data = day({ paceAdjustUnread: true });
  await mount();
  expect(document.body.textContent).toContain(he.loadError.partial);
  expect(document.body.textContent).toContain(he.workoutBook.take);
  await press(he.loadError.retry);
  expect(mutate).toHaveBeenCalledTimes(1);
});

describe('the day changed while the coach was planning it', () => {
  it('says what is there and that nothing was sent; "send anyway" asks about THAT, and is refused again if it changed again', async () => {
    answers = [refusal(['Hills', '']), refusal([]), sent('me')];
    await mount();
    await press(he.workoutBook.take);
    expect(posts[0].expected).toEqual(['Easy 8']);
    expect(ask()?.textContent).toContain(he.workoutBook.dayChanged.other.replace('{names}', `Hills, ${he.workoutBook.dayChanged.noName}`));
    expect(ask()?.textContent).toContain(he.workoutBook.dayChanged.replaces);
    expect(document.activeElement?.textContent).toBe(he.workoutBook.dayChanged.keep);
    await press(he.workoutBook.dayChanged.send);
    expect(posts[1].expected).toEqual(['Hills', '']);
    expect(ask()?.textContent).toContain(he.workoutBook.dayChanged.removed);
    expect(ask()?.textContent).not.toContain(he.workoutBook.dayChanged.replaces);
    await press(he.workoutBook.dayChanged.send);
    expect(posts[2].expected).toEqual([]);
    expect(ask()).toBeNull();
    expect(document.body.textContent).toContain(he.workoutBook.sendTitle);
  });

  it('"keep what is there" sends nothing more and reads the day again (English)', async () => {
    answers = [refusal(['Hills'])];
    await mount('en');
    await press(en.workoutBook.take);
    expect(ask()?.textContent).toContain('This day has changed meanwhile: Hills. Nothing was sent.');
    await press('Keep what is there');
    expect(ask()).toBeNull();
    expect(posts).toHaveLength(1);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('a change that arrives after the first screen does not pass as seen', async () => {
    answers = [refusal(['Hills'])];
    await mount();
    await press('Tempo'); // the workout's own card: on to the editor
    data = day({ existing: [{ dayOfWeek: 2, name: 'Hills', steps: [] }] });
    await act(async () => { root!.render(ui('he')); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-tour="day-send"] button')!.click(); });
    expect(posts[0].expected).toEqual(['Easy 8']);
    expect(ask()).toBeTruthy();
  });

  it('after a send, back to the first screen: another send expects the workout just sent, not the old list', async () => {
    answers = [sent('me'), sent('me')];
    await mount();
    await press(he.workoutBook.take);
    await press(he.workoutBook.back.back); // the editor
    await press(he.workoutBook.cancel); // the first screen, the day not read again yet
    await press(he.workoutBook.take);
    expect(posts.map((p) => p.expected)).toEqual([['Easy 8'], ['Tempo']]);
  });

  it('a server that does not check is not sent the field', async () => {
    data = day({ checksExpected: undefined });
    answers = [sent('me')];
    await mount();
    await press(he.workoutBook.take);
    expect(posts[0]).not.toHaveProperty('expected');
  });

  it('the same workout to others: one whose day was filled is left out and said, the rest are sent', async () => {
    data = day({ others: [other('aa'), other('bb')] });
    answers = [sent('me'), refusal(['Hills'], 'aa'), sent('bb')];
    await mount();
    await press(he.workoutBook.take);
    await press('לשלוח גם');
    expect(posts.slice(1).map((p) => [p.recipients, p.expected])).toEqual([[['aa', 'bb'], []], [['bb'], []]]);
    expect(document.body.textContent).toContain(he.workoutBook.result.skip['day-changed']);
    expect(document.body.textContent).toContain(he.workoutBook.result.sent);
  });
});

describe('a send with no answer is not called failed', () => {
  const w = he.workoutBook;
  it.each([[0, true], [504, true], [500, false]])('status %i', async (status, unclear) => {
    answers = [{ status, body: {} }];
    await mount();
    await press(w.take);
    expect(document.body.textContent?.includes(w.error.noAnswer)).toBe(unclear);
    expect(document.body.textContent?.includes(w.error.send)).toBe(!unclear);
  });
  it.each([[0, true], [504, true], [500, false]])('to the others, status %i', async (status, unclear) => {
    data = day({ others: [other('aa')] });
    answers = [sent('me'), { status, body: {} }];
    await mount();
    await press(w.take);
    await press('לשלוח גם');
    expect(document.body.textContent?.includes(w.error.noAnswer)).toBe(unclear);
    expect(document.body.textContent?.includes(w.result.failed)).toBe(!unclear);
  });
});

describe('the pure half', () => {
  it('reads names and only this refusal', () => {
    expect(namesOnDay([{ name: ' a ' }, { name: null }])).toEqual(['a', '']);
    expect(namesOnDay(undefined)).toEqual([]);
    expect(dayChanged(409, { code: 'day-changed', athleteId: 'x', existing: ['a', null] })).toEqual({ athleteId: 'x', existing: ['a', ''] });
    expect(dayChanged(409, { code: 'other' })).toBeNull();
    expect(dayChanged(200, { code: 'day-changed' })).toBeNull();
    expect(dayChanged(409, null)).toBeNull();
  });

  it('everybody’s day was filled: nobody is sent, and it ends', async () => {
    const post = vi.fn(async (ids: string[]) => ({ ok: false, ...refusal(['x'], ids[0]) }));
    expect(await sendToFreeDays(['a', 'b'], post)).toEqual({ answer: null, sentTo: [], changed: ['a', 'b'] });
    expect(post).toHaveBeenCalledTimes(2);
  });
});
