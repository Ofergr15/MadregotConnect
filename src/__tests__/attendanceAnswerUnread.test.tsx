// @vitest-environment happy-dom
// The attendance question: an answer that was not read is said with a retry; it is not asked again, and nothing can be
// saved over it. Another day's answer is never shown as this day's. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
const { AttendanceRSVP } = await import('@/components/AttendanceRSVP');
const t = he.attendance;
let read: (url: string) => Promise<Response>;
let posts: unknown[];
let save: () => Promise<Response>;
const onStatus = vi.fn();
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const answer = (attending: boolean | null) => async () => json({ rsvp: attending === null ? null : { attending, groupLabel: null } });
const el = (p: object = {}) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AttendanceRSVP weekStart="2026-12-20" day={5} onStatusChange={onStatus} {...p} /></NextIntlClientProvider>;
const settle = async (f: () => void) => { await act(async () => { f(); await new Promise((r) => { setTimeout(r, 10); }); }); };
const button = (s: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes(s));
const text = () => document.body.textContent!;

beforeEach(() => {
  posts = []; save = async () => json({}); onStatus.mockClear(); localStorage.setItem('athlete_id', 'me'); read = answer(null);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method !== 'POST') return read(url);
    posts.push(JSON.parse(init.body!)); return save();
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

it.each([
  ['a server error', async () => json({ error: 'x' }, 500)],
  ['no connection', async () => { throw new TypeError('offline'); }],
  ['an answer without the reading', async () => json({})],
] as const)('%s: said, not asked, and nothing to tap over the answer', async (_n, r) => {
  for (const variant of ['card', 'inline']) {
    read = r;
    await settle(() => { render(el({ variant, hideIfAnswered: true })); });
    expect(text()).toContain(he.loadError.title);
    expect(button(t.coming)).toBeUndefined();
    expect(button(t.notComing)).toBeUndefined();
    expect(onStatus).not.toHaveBeenCalled(); // the page is not told "has not answered"
    cleanup();
  }
  expect(posts).toEqual([]);
});
it('the retry reads it: an answer that was there is shown, and nothing was saved', async () => {
  read = async () => json({}, 500);
  await settle(() => { render(el()); });
  read = answer(true);
  await settle(() => { fireEvent.click(button(he.loadError.retry)!); });
  expect(text()).toContain(t.confirmed);
  expect(text()).not.toContain(he.loadError.title);
  expect(posts).toEqual([]);
});
it('the retry finds no answer: then it asks', async () => {
  read = async () => json({}, 500);
  await settle(() => { render(el()); });
  read = answer(null);
  await settle(() => { fireEvent.click(button(he.loadError.retry)!); });
  await settle(() => { fireEvent.click(button(t.coming)!); });
  expect(posts).toMatchObject([{ day: 5, attending: true }]);
});
it('another day that was not read does not keep the last day\'s answer or its buttons', async () => {
  read = answer(true);
  let r!: ReturnType<typeof render>;
  await settle(() => { r = render(el()); });
  expect(text()).toContain(t.confirmed);
  read = async () => json({}, 500);
  await settle(() => { r.rerender(el({ day: 2 })); });
  expect(text()).toContain(he.loadError.title);
  expect(text()).not.toContain(t.confirmed);
  expect(button(t.notComing)).toBeUndefined();
});
it('another day without an answer is asked fresh; a late reading of the day that was left changes nothing', async () => {
  let late!: (r: Response) => void;
  read = () => new Promise((res) => { late = res; });
  let r!: ReturnType<typeof render>;
  await settle(() => { r = render(el()); });
  read = answer(null);
  await settle(() => { r.rerender(el({ day: 2 })); });
  await settle(() => { late(json({ rsvp: { attending: true, groupLabel: null } })); });
  expect(button(t.coming)).toBeTruthy();
  expect(text()).not.toContain(t.confirmed);
});
it('read and not answered: it asks, as before', async () => {
  await settle(() => { render(el()); });
  expect(button(t.coming)).toBeTruthy();
  expect(onStatus).toHaveBeenLastCalledWith({ answered: false, attending: null });
});
it.each([
  ['an answer', null, t.coming],
  ['a pack', true, he.attendanceRsvp.packPreset.replace('{n}', '1')],
] as const)('%s that failed to save is said on its own day, never on the next day\'s card', async (_n, saved, tap) => {
  read = answer(saved);
  let r!: ReturnType<typeof render>;
  await settle(() => { r = render(el()); });
  save = async () => json({ message: 'save failed' }, 500);
  await settle(() => { fireEvent.click(button(tap)!); });
  expect(text()).toContain('save failed');

  let fail!: (r: Response) => void;
  save = () => new Promise((res) => { fail = res; });
  await settle(() => { fireEvent.click(button(tap)!); });
  await settle(() => { r.rerender(el({ day: 2 })); });
  await settle(() => { fail(json({ message: 'save failed' }, 500)); });
  expect(posts).toHaveLength(2);
  expect(text()).not.toContain('save failed');
});
// `saved` draws no text: it holds a card that hides once answered on screen for 2 seconds. On another day's card it
// would hold open a card that should be hidden.
it.each([
  ['an answer', [t.coming]],
  ['a pack', [t.coming, he.attendanceRsvp.packPreset.replace('{n}', '1')]],
] as const)('%s that was saved holds only its own day\'s card, whether it lands before or after the move', async (_n, taps) => {
  for (const late of [false, true]) {
    read = answer(null); save = async () => json({});
    let r!: ReturnType<typeof render>;
    await settle(() => { r = render(el({ hideIfAnswered: true })); });
    for (const tap of taps.slice(0, -1)) await settle(() => { fireEvent.click(button(tap)!); });
    let land!: (r: Response) => void;
    if (late) save = () => new Promise((res) => { land = res; });
    await settle(() => { fireEvent.click(button(taps[taps.length - 1])!); });
    read = answer(true); // the next day was answered already: its card stays hidden
    if (late) {
      // Past the flash of the taps before, so only the late one is measured.
      await act(async () => { await new Promise((res) => { setTimeout(res, 2100); }); });
    }
    await settle(() => { r.rerender(el({ day: 2, hideIfAnswered: true })); });
    if (late) await settle(() => { land(json({})); });
    expect(text(), late ? 'landed after the move' : 'moved during the flash').toBe('');
    cleanup();
  }
}, 15_000);
