// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import type { DayPlanData, Draft } from '@/components/academy/book/types';

/**
 * Item 142 on the website's two academy sends to many: "also to N more" after a day's workout, and a week that is copied. The messages
 * of both wait for an approval, and the screens say so in the words of the club's sends. Off (no field at all) = as before.
 */

const api = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@/lib/api', async (o) => ({ ...(await o<object>()), apiHeaders: async () => ({}), useApi: () => ({ data: api.data, mutate: async () => {} }) }));
const { SendScreen } = await import('@/components/academy/book/SendScreen');
const { CopyWeekFlow } = await import('@/components/academy/tools/CopyWeekFlow');

const WAITS = he.publish.watchMessageWaits;
const UNREAD = he.webAdmin.week.send.messageUnread;
const LOST = he.publish.watchMessageLost;
const LOST_SAVED = he.publish.savedMessageLost;
const text = () => document.body.textContent ?? '';
const count = (s: string) => text().split(s).length - 1;
const press = (label: string) => act(async () => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!); });
const wrap = (node: ReactNode) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>;
const plain = (s: string) => s.replace(/<[^>]+>/g, '').split('{')[0].trim();

let sent: Array<Record<string, unknown>> = [];
let answers: Array<[number, unknown]> = [];
beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); const [status, body] = answers.shift()!; return new Response(JSON.stringify(body), { status }); });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const other = (id: string, name: string) => ({ id, name, thresholdSec: 250, hasGarmin: true, lane: 1, busy: false });
const DAY = {
  date: '2026-12-15', weekStart: '2026-12-13', dayOfWeek: 2, lanesDiffer: false, hasClubWeek: true, existing: [], checksExpected: true,
  trainee: { id: 'a1', name: 'Dana', bandNumber: null, lane: 1, bandLane: null, thresholdSec: 240, hasGarmin: true },
  others: [other('a2', 'Noa'), other('a3', 'Gil')],
};
const DRAFT = { source: 'senior', name: 'Easy 10', notes: null, entryId: null, kind: 'easy', original: null, model: null, steps: [] } as unknown as Draft;
const day = (over: object = {}) => render(wrap(<SendScreen data={{ ...DAY, ...over } as unknown as DayPlanData} draft={DRAFT} day="Tue" primary={{ athleteId: 'a1', name: 'Dana', status: 'sent' }} onBack={() => {}} onClose={() => {}} />));
const row = (athleteId: string, status: string, more: object = {}) => ({ athleteId, name: '', status, ...more });

const NEXT = '2026-12-20';
const who = (id: string, name: string) => ({ id, name, thresholdSec: 250, adjust: {}, existing: {}, weekVersions: { [NEXT]: 'v' }, hasGarmin: true });
const week = async (over: object = {}, only = ['a1', 'a2']) => {
  api.data = {
    source: { id: 'a1', name: 'Dana', weekStart: '2026-12-13', thresholdSec: 240, workouts: [{ dayOfWeek: 1, name: 'Easy', steps: [], workoutType: 'easy' }] },
    candidates: [who('a1', 'Dana'), who('a2', 'Noa')], weeks: [NEXT], today: '2026-12-14', keepsPassedDays: true, ...over,
  };
  render(wrap(<CopyWeekFlow athleteId="a1" weekStart="2026-12-13" only={only} onClose={() => {}} onDone={() => {}} />));
  await press(plain(he.academyTools.copy.continue));
};
const copy = () => press(plain(he.academyTools.copy.go));

describe('switched off', () => {
  it('the day: the same screen before and after, and the same request but for the mark', async () => {
    answers = [[409, { code: 'day-changed', athleteId: 'a2', existing: ['x'] }], [200, { results: [row('a3', 'sent')] }]];
    day();
    expect(count(WAITS) + count(UNREAD)).toBe(0);
    await press('לשלוח גם ל־2');
    expect(count(WAITS) + count(UNREAD) + count(LOST)).toBe(0);
    const body = { date: DAY.date, workout: { name: 'Easy 10', notes: null, steps: [] }, entryId: null, expected: [] };
    expect(sent.map(({ partOfMany: _mark, ...rest }) => rest)).toEqual([{ ...body, recipients: ['a2', 'a3'] }, { ...body, recipients: ['a3'] }]);
  });
  it('the week: the same screen before and after, and the very same request', async () => {
    answers = [[200, { results: [row('a1', 'sent'), row('a2', 'saved')] }]];
    await week();
    await copy();
    expect(count(WAITS) + count(UNREAD) + count(LOST)).toBe(0);
    expect(sent).toEqual([{ sourceAthleteId: 'a1', sourceWeek: '2026-12-13', weeks: 1, recipients: ['a1', 'a2'], mode: 'same', send: true, weekVersions: { a1: { [NEXT]: 'v' }, a2: { [NEXT]: 'v' } } }]);
  });
});

describe('a day, also to more', () => {
  it('every request says that it is a part of a send to many, also the one after a day that was filled meanwhile, and one to a single trainee', async () => {
    answers = [[409, { code: 'day-changed', athleteId: 'a2', existing: ['x'] }], [200, { results: [row('a3', 'sent')] }]];
    day();
    await press('לשלוח גם ל־2');
    expect(sent.map((b) => [b.recipients, b.partOfMany])).toEqual([[['a2', 'a3'], true], [['a3'], true]]);
  });
  it('says before that the message waits, or that it is not known, and nothing when nobody is chosen', async () => {
    day({ messageApproval: 'needed' });
    expect([count(WAITS), count(UNREAD)]).toEqual([1, 0]);
    for (const box of document.querySelectorAll('[role="checkbox"]')) await act(async () => { fireEvent.click(box); });
    expect(count(WAITS)).toBe(0);
    cleanup();
    day({ messageApproval: 'unread' });
    expect([count(WAITS), count(UNREAD)]).toEqual([0, 1]);
  });
  it.each([
    ['all wait', [row('a2', 'sent', { messageWaits: true }), row('a3', 'saved', { messageWaits: true })], [1, 0, 0]],
    ['one was not asked about', [row('a2', 'sent', { messageWaits: true }), row('a3', 'sent', { messageLost: true })], [1, 1, 0]],
    ['not asked about, and on no watch', [row('a2', 'sent', { messageLost: true }), row('a3', 'saved', { messageLost: true })], [0, 0, 1]],
    ['nothing to tell', [row('a2', 'skipped', { reason: 'has-workout' }), row('a3', 'failed')], [0, 0, 0]],
  ])('after: %s', async (_n, results, said) => {
    answers = [[200, { results }]];
    day({ messageApproval: 'needed' });
    await press('לשלוח גם ל־2');
    expect([count(WAITS), count(LOST), count(LOST_SAVED)]).toEqual(said);
  });
});

describe('a week that is copied', () => {
  it('says before that the message waits, or that it is not known; to one trainee it does not wait', async () => {
    await week({ messageApproval: 'needed' });
    expect([count(WAITS), count(UNREAD)]).toEqual([1, 0]);
    cleanup();
    await week({ messageApproval: 'unread' });
    expect([count(WAITS), count(UNREAD)]).toEqual([0, 1]);
    cleanup();
    await week({ messageApproval: 'needed' }, ['a2']);
    expect(count(WAITS)).toBe(0);
  });
  it('those a copy to many left out: the next request is a part of it, also to one trainee and once more, and the message waits', async () => {
    const changed = [409, { error: 'x', code: 'week_changed', results: [row('a2', 'failed', { code: 'week_changed' })] }] as [number, unknown];
    answers = [[200, { results: [row('a1', 'sent', { messageWaits: true }), row('a2', 'failed', { code: 'week_changed' })] }], changed, [200, { results: [row('a2', 'sent', { messageWaits: true })] }]];
    await week({ messageApproval: 'needed' });
    await copy();
    for (let again = 0; again < 2; again++) {
      await press(he.academyTools.copy.readAgain);
      await press(plain(he.academyTools.copy.continue));
      expect(count(WAITS)).toBe(1);
      await copy();
    }
    expect(sent.map((b) => [b.recipients, b.partOfMany])).toEqual([[['a1', 'a2'], undefined], [['a2'], true], [['a2'], true]]);
    expect(count(WAITS)).toBe(1);
  });
  it('a copy to one trainee that is made again is no part of many', async () => {
    answers = [[409, { error: 'x', code: 'week_changed', results: [row('a2', 'failed', { code: 'week_changed' })] }], [200, { results: [row('a2', 'sent')] }]];
    await week({ messageApproval: 'needed' }, ['a2']);
    await copy();
    await press(he.academyTools.copy.readAgain);
    await press(plain(he.academyTools.copy.continue));
    expect(count(WAITS)).toBe(0);
    await copy();
    expect(sent.map((b) => 'partOfMany' in b)).toEqual([false, false]);
  });
  it.each([
    ['waits', [row('a1', 'sent', { messageWaits: true }), row('a2', 'saved', { messageWaits: true })], [1, 0, 0]],
    ['not asked about', [row('a1', 'sent', { messageLost: true }), row('a2', 'sent', { messageWaits: true })], [1, 1, 0]],
    ['not asked about, only saved', [row('a1', 'saved', { messageLost: true }), row('a2', 'saved', { messageLost: true })], [0, 0, 1]],
    ['nothing was written', [row('a1', 'failed'), row('a2', 'failed')], [0, 0, 0]],
  ])('after: %s', async (_n, results, said) => {
    answers = [[200, { results }]];
    await week({ messageApproval: 'needed' });
    await copy();
    expect([count(WAITS), count(LOST), count(LOST_SAVED)]).toEqual(said);
  });
});
