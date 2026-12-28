// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { packCopies } from '@/lib/plans/pack-copies';
import { LINE_MAX, SEND_OVER_MS, linesFor, messagesOf, outcomeOf, planMove, planSend, ranOf, sendPeople } from '@/lib/web-admin/week-send';

/** The last two things of the old planner, in the week table: a workout to another day for one person, and the coach's own line in the
 *  message. Behind `web_plan_table`. Synthetic data; nothing is sent. */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2026-12-20') }));
let token: (json?: boolean) => Promise<Record<string, string>> = async () => ({});
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: (json?: boolean) => token(json) }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({ data: undefined, mutate: async () => {} }) }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const WEEK = '2026-12-20', PLAN = 'plan-1', s = he.webAdmin.week.send;
const run = (dayOfWeek: number, name: string) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetPaceMinPerKm: 5, targetPaceMaxPerKm: 5, group2Pace: { min: 5.5, max: 5.5 }, group3Pace: { min: 6, max: 6 } }] });
const asOut = { workouts: [run(0, 'sunday run'), run(3, 'wednesday run'), run(5, 'friday run')] };
const groups = [{ id: 'g1', marathonGoal: '3:00' }, { id: 'g2', marathonGoal: '3:30' }, { id: 'g3', marathonGoal: '4:00' }, { id: 'demo', marathonGoal: '5:00', testOnly: true }];
const who = (id: string, group_id: string | null, hasGarmin = true, status = 'active') => ({ id, name: `name ${id}`, group_id, hasGarmin, status });
const everybody = [who('a', 'g1'), who('b', 'g1', false), who('c', 'g2'), who('d', 'g3'), who('out', null), who('demo1', 'demo'), who('gone', 'g1', true, 'inactive')];
const none = ['none', 'none', 'none', 'none', 'none', 'none', 'none'];

let stored: { workouts: ReturnType<typeof run>[] }, athletes: ReturnType<typeof who>[];
let features: Record<string, boolean>, published: boolean, status: string, runners: object[], changes: object | null, unread: string;
let answer: (body: { batches: Array<{ athleteIds: string[] }> }) => Promise<Response>;
let runs: object[], matches: object[];
let sends: Array<Record<string, unknown>>, writes: string[];
const ok = (ids: string[], over: Record<string, object> = {}) => Response.json({ results: ids.map((id) => ({ athleteId: id, athleteName: id, status: 'success', workoutIds: ['1'], ...over[id] })) });

beforeEach(() => {
  resetFeatureCache(); sessionStorage.clear();
  features = { web_plan_table: true, web_admin: true }; published = true; status = 'pushed'; runners = []; changes = { days: [], staleAthletes: [] }; unread = 'nothing';
  sends = []; writes = []; runs = []; matches = []; stored = asOut; athletes = everybody; token = async () => ({});
  answer = async (b) => ok(b.batches.flatMap((x) => x.athleteIds));
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T10:00:00Z') }); // Tuesday
  window.confirm = vi.fn(() => true);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET' && !url.endsWith('/lock')) writes.push(`${method} ${url}`);
    if (url.includes(unread)) return Response.json({}, { status: 500 });
    if (url === '/api/features/me') return Response.json({ features });
    if (url === '/api/garmin/push-workouts') { const b = JSON.parse(String(init!.body)); sends.push(b); return answer(b); }
    if (url.startsWith('/api/plans?')) return Response.json({ plans: [{ id: PLAN, week_start_date: WEEK, status, parsed_workouts: stored }] });
    if (url.startsWith('/api/athletes')) return Response.json({ athletes });
    if (url.startsWith('/api/groups')) return Response.json({ groups });
    if (url === `/api/plans/${PLAN}/matches`) return Response.json({ activities: runs, matches, matchesAvailable: true });
    if (url.startsWith('/api/plans/watch-status')) return Response.json({ runners, noWatch: [], notSent: [] });
    if (url.startsWith('/api/watch/changes')) return changes ? Response.json(changes) : Response.json({}, { status: 500 });
    if (url.endsWith('/lock')) return Response.json({});
    return Response.json({ week: WEEK, draft: null, published: published ? { id: 'v1', version: 1, state: 'published', publish_at: null, body: stored } : null, push: null, audience: null });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const table = async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>);
  await settle();
};
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const tick = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }));
const card = () => screen.getByRole('region', { name: s.title }).textContent ?? '';
const SEND = /^לשלוח ל/;
/** Opened, Wednesday and these people ticked, and on to the confirm step. */
const upToConfirm = async (...people: RegExp[]) => {
  await table(); await press(s.open);
  tick(/wednesday run/); for (const p of people) tick(p);
  await press(s.next);
};

const m = s.move, l = s.lines;
const option = (box: string, text: RegExp) => ([...(screen.getByRole('combobox', { name: box }) as HTMLSelectElement).options].find((o) => text.test(o.text))!);
const choose = (box: string, text: RegExp) => fireEvent.change(screen.getByRole('combobox', { name: box }), { target: { value: option(box, text).value } });
const day = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement;
const form = async () => { await table(); await press(s.open); await press(m.open); };
/** One person's Wednesday to this day, up to the confirm step. */
const upToMove = async (to: RegExp, who = /name a/) => { await form(); choose(m.who, who); choose(m.which, /wednesday/); fireEvent.click(day(to)); await press(s.next); };
type Sent = Array<{ athleteIds: string[]; workouts: Array<{ dayOfWeek: number; name: string; originalKey?: string }> }>;
const batches = (i: number) => sends[i].batches as Sent;
const THURSDAY = /חמישי/, FRIDAY = /שישי/;
const has = (cells: Record<number, string>, at = '2026-12-19T10:00:00Z') => [{ athleteId: 'a', state: 'ok', at, days: none.map((c, i) => cells[i] ?? c) }];
const line = (name: RegExp) => screen.getByRole('textbox', { name }) as HTMLInputElement;
const noLines = () => !card().includes(l.title);
const type = (name: RegExp, value: string) => fireEvent.change(line(name), { target: { value } });

describe('a workout to another day, for one person', () => {
  it('only people with a watch, only days ahead, and each day says what it has', async () => {
    await form();
    expect([...(screen.getByRole('combobox', { name: m.who }) as HTMLSelectElement).options].map((o) => o.text)).toEqual([m.choose, 'name a', 'name c', 'name d']);
    choose(m.who, /name a/);
    expect(option(m.which, /sunday/).disabled).toBe(true);
    choose(m.which, /wednesday/);
    expect(day(/ראשון/).disabled).toBe(true);
    expect(day(/שני/).disabled).toBe(true);
    expect(screen.queryByRole('radio', { name: /רביעי/ })).toBeNull();
    expect(day(FRIDAY).closest('label')!.textContent).toContain('friday run');
    expect(day(THURSDAY).closest('label')!.textContent).toContain(m.free);
    expect((screen.getByRole('button', { name: s.next }) as HTMLButtonElement).disabled).toBe(true);
    expect(writes).toEqual([]);
  });
  it('says who, from which day to which, and what is there; then one request, with that workout alone, under its own key', async () => {
    await upToMove(FRIDAY);
    for (const words of ['name a', 'wednesday run', 'friday run', m.watch, 'נשאר']) expect(card()).toContain(words);
    expect(card()).toMatch(/עובר: מ־יום רביעי[^:]*23\.12[^:]*אל יום שישי[^:]*25\.12/);
    expect(sends).toEqual([]);
    const send = screen.getByRole('button', { name: SEND });
    act(() => { send.click(); send.click(); });
    await settle();
    expect(writes).toEqual(['POST /api/garmin/push-workouts']);
    expect(sends[0]).toMatchObject({ planId: PLAN, wholeWeek: false });
    expect(batches(0).map((b) => [b.athleteIds, b.workouts.map((w) => [w.dayOfWeek, w.name, w.originalKey])])).toEqual([[['a'], [[5, 'wednesday run', 'day-3-part-1-single']]]]);
    expect(card()).toContain('נשלח: 1 · נכשל: 0');
  });
  it('a workout that was run, by its match or by a run of its day, and a day that was run, are not offered', async () => {
    runs = [{ id: 'r1', athlete_id: 'a', start_time: '2026-12-21T06:00:00Z' }, { id: 'r2', athlete_id: 'c', start_time: '2026-12-22T06:00:00Z' }];
    matches = [{ athlete_id: 'a', activity_id: 'r1', workout_key: 'day-3-part-1-single' }];
    await form();
    choose(m.who, /name a/);
    expect(option(m.which, /wednesday/).disabled).toBe(true);
    expect(option(m.which, /wednesday/).text).toContain(m.ran);
    choose(m.who, /name c/); choose(m.which, /wednesday/);
    expect(day(/שלישי/).disabled).toBe(true); // today, and they ran
    expect(day(THURSDAY).disabled).toBe(false);
  });
  it('what was run is not known: nothing is moved', async () => {
    unread = '/matches'; await form();
    expect(card()).toContain(m.ranUnread);
    expect(screen.queryByRole('combobox', { name: m.who })).toBeNull();
  });
  it.each([
    ['it was run', () => { runs = [{ id: 'r1', athlete_id: 'a', start_time: '2026-12-22T09:00:00Z' }]; matches = [{ athlete_id: 'a', activity_id: 'r1', workout_key: 'day-3-part-1-single' }]; }],
    ['its day is over', () => { vi.setSystemTime(new Date('2026-12-24T00:30:00+02:00')); }],
    ['it left the week', () => { stored = { workouts: asOut.workouts.filter((w) => w.dayOfWeek !== 3) }; }],
  ])('while the confirm step is open %s: nothing goes, and it can not be sent', async (_n, change) => {
    await upToMove(FRIDAY); change();
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.changed);
    expect(card()).toContain(m.cannot);
    expect(screen.queryByRole('button', { name: SEND })).toBeNull();
  });
  it('the day it goes to got a workout meanwhile: shown again, then sent', async () => {
    await upToMove(THURSDAY);
    expect(card()).toContain(m.holdsNone);
    stored = { workouts: [...asOut.workouts, run(4, 'thursday run')] };
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain('thursday run');
    await press(SEND);
    expect(batches(0)[0].workouts.map((w) => [w.dayOfWeek, w.name])).toEqual([[4, 'wednesday run']]);
  });
  it('what was run could not be read again: nothing goes', async () => {
    await upToMove(FRIDAY); unread = '/matches';
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(m.ranUnread);
  });
  it('something was moved to that day before: said', async () => {
    runners = has({ 4: 'ok' });
    await upToMove(THURSDAY);
    expect(card()).toContain(m.holdsOther);
    expect(card()).toContain(l.either); // it may be this very workout
  });
  it('the answer was lost: looked up, also after the page was loaded again; sending again moves the same workout, not the day\'s own', async () => {
    answer = async () => { throw new TypeError('x'); };
    await upToMove(FRIDAY); await press(SEND);
    expect(card()).toContain(s.doubt);
    cleanup(); await table(); await press(s.open);
    expect(card()).toContain(s.doubt);
    vi.setSystemTime(Date.now() + SEND_OVER_MS); await press(s.look);
    expect(card()).toContain('נשלח: 0 · נכשל: 1');
    expect(sends).toHaveLength(1);
    answer = async () => ok(['a']);
    await press('לשלוח שוב למי שנכשל');
    expect(sends).toHaveLength(1);
    expect(card()).toContain('wednesday run');
    await press(SEND);
    expect(sends[1]).toMatchObject({ resend: true });
    expect(batches(1)[0].workouts.map((w) => [w.dayOfWeek, w.name])).toEqual([[5, 'wednesday run']]);
  });
  it('failed: again at once, the same', async () => {
    answer = async () => ok(['a'], { a: { status: 'failed', error: 'boom' } });
    await upToMove(FRIDAY); await press(SEND);
    answer = async () => ok(['a']);
    await press('לשלוח שוב למי שנכשל');
    expect(batches(1)).toEqual(batches(0));
  });
  it('back, and to days and people: no move is left in the send', async () => {
    await upToMove(FRIDAY); await press(s.back); await press(s.back);
    tick(/wednesday run/); tick(/name c/); await press(s.next); await press(SEND);
    expect(batches(0)).toMatchObject([{ athleteIds: ['c'], workouts: [{ dayOfWeek: 3 }] }]);
  });
  it('the answer was lost and the move failed, on a day whose own workout is on the watch: never called sent', () => {
    const mark = { planId: PLAN, startedAt: 0, notify: true, people: [{ id: 'a', days: [5], was: 't1' }] };
    const runner = [{ athleteId: 'a', state: 'failed', at: 't2', days: none.map((c, i) => (i === 5 ? 'ok' : c)) }] as never;
    expect(outcomeOf({ ...mark, move: { id: 'a', key: 'day-3-part-1-single', to: 5 } }, 'a', runner, 1000)).toBe('unsure');
    expect(outcomeOf(mark, 'a', runner, 1000)).toBe('sent');
  });
  it('the runs: without the matches nothing is known', () => {
    expect(ranOf(null)).toBeNull();
    expect(ranOf({ activities: [], matches: [], matchesAvailable: false })).toBeNull();
    expect(ranOf({ activities: [], matches: [], matchesAvailable: true })).not.toBeNull();
  });
});

describe("the coach's own line", () => {
  it('is in the message as it will be read, and goes with the send', async () => {
    await upToConfirm(/name a/);
    expect(card()).toContain(l.read);
    type(/wednesday run/, '  Meeting at the bridge ');
    expect(card()).toContain('Meeting at the bridge');
    expect(line(/wednesday run/).maxLength).toBe(LINE_MAX);
    await press(SEND);
    expect(sends[0].notifyLines).toEqual({ '3:1': 'Meeting at the bridge' });
  });
  it('none, or no message: nothing about it in the request', async () => {
    await upToConfirm(/name a/); type(/wednesday run/, '  '); await press(SEND);
    expect(sends[0]).not.toHaveProperty('notifyLines');
    cleanup(); await upToConfirm(/name a/); type(/wednesday run/, 'x'); tick(new RegExp(s.notify));
    expect(noLines()).toBe(true);
    await press(SEND);
    expect(sends[1]).not.toHaveProperty('notifyLines');
  });
  it.each([['needed', l.read], ['unread', l.readIfWaits]])('a message to many that waits for an approval (%s): the line is taken, shown as it will be approved, and goes', async (messageApproval, read) => {
    changes = { days: [], staleAthletes: [], messageApproval };
    await upToConfirm(/name a/, /name c/);
    expect(card()).toContain(l.hintWaits.replace('{max}', '80'));
    expect(card()).toContain(read);
    expect(card()).toContain('השבוע שמתחיל ב-20.12');
    type(/wednesday run/, 'at the bridge');
    expect(card()).toContain('השבוע שמתחיל ב-20.12 · רביעי: ״at the bridge״');
    expect(card()).not.toContain('נשלח לשעון');
    await press(SEND);
    expect(sends[0].notifyLines).toEqual({ '3:1': 'at the bridge' });
  });
  it('a message that waits, without a line: nothing of it in the request', async () => {
    changes = { days: [], staleAthletes: [], messageApproval: 'needed' };
    await upToConfirm(/name a/, /name c/); await press(SEND);
    expect(sends[0]).not.toHaveProperty('notifyLines');
  });
  it('one person hears without an approval: the line is theirs', async () => {
    changes = { days: [], staleAthletes: [], messageApproval: 'needed' };
    await upToConfirm(/name a/); type(/wednesday run/, 'x'); await press(SEND);
    expect(sends[0].notifyLines).toEqual({ '3:1': 'x' });
  });
  it('an approval came while it was typed: shown again as it will be approved, and only then the line goes', async () => {
    await upToConfirm(/name a/, /name c/); type(/wednesday run/, 'x');
    changes = { days: [], staleAthletes: [], messageApproval: 'needed' };
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain('רביעי: ״x״');
    await press(SEND);
    expect(sends[0].notifyLines).toEqual({ '3:1': 'x' });
  });
  it('sending again to who failed: the same line', async () => {
    answer = async () => ok(['a', 'c'], { c: { status: 'failed', error: 'boom' } });
    await upToConfirm(/name a/, /name c/); type(/wednesday run/, 'x'); await press(SEND);
    await press('לשלוח שוב למי שנכשל');
    expect(sends[1]).toMatchObject({ resend: true, notifyLines: { '3:1': 'x' } });
  });
  it('sending again to many, and their message waits for an approval by now: confirmed first, with the line as it will be approved; the next time it is known', async () => {
    answer = async () => ok(['a', 'c'], { a: { status: 'failed', error: 'boom' }, c: { status: 'failed', error: 'boom' } });
    await upToConfirm(/name a/, /name c/); type(/wednesday run/, 'x'); await press(SEND);
    changes = { days: [], staleAthletes: [], messageApproval: 'needed' };
    await press('לשלוח שוב רק ל־2 שנכשלו');
    expect(sends).toHaveLength(1);
    expect(card()).toContain('עדכון בתוכנית');
    expect(card()).toContain('רביעי: ״x״');
    await press(SEND);
    expect(sends[1].notifyLines).toEqual({ '3:1': 'x' });
    await press('לשלוח שוב רק ל־2 שנכשלו');
    expect(sends[2].notifyLines).toEqual({ '3:1': 'x' });
  });
  it('back, and somebody else or a pack: the line of the first one is gone', async () => {
    await upToConfirm(/name a/); type(/wednesday run/, 'only for a');
    await press(s.back); tick(/name a/); tick(/name c/); await press(s.next);
    expect(line(/wednesday run/).value).toBe('');
    await press(SEND);
    expect(batches(0)[0].athleteIds).toEqual(['c']);
    expect(sends[0]).not.toHaveProperty('notifyLines');
  });
  it('back from a move, and another person: gone too', async () => {
    await upToMove(FRIDAY); type(/wednesday run/, 'only for a'); await press(s.back);
    choose(m.who, /name c/); choose(m.which, /wednesday/); fireEvent.click(day(FRIDAY)); await press(s.next); await press(SEND);
    expect(batches(0)[0].athleteIds).toEqual(['c']);
    expect(sends[0]).not.toHaveProperty('notifyLines');
  });
  it('an earlier copy came while the step was open: the other words are shown first', async () => {
    await upToConfirm(/name a/);
    expect(card()).not.toContain('עודכן');
    runners = has({ 3: 'ok' }); await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.changed);
    expect(card()).toContain('עודכן');
    await press(SEND);
    expect(sends).toHaveLength(1);
  });
  it('of a workout that moves: under the day it goes to', async () => {
    await upToMove(FRIDAY); type(/wednesday run/, 'moved for you'); await press(SEND);
    expect(sends[0].notifyLines).toEqual({ '5:1': 'moved for you' });
  });
  it('whoever has an earlier copy reads other words: both are shown, each with its people', async () => {
    runners = has({ 3: 'ok' });
    await upToConfirm(/name a/, /name c/);
    expect(card()).toContain('עודכן');
    expect(card()).toContain('נשלח לשעון');
  });
  it('is cut as the server cuts it', () => {
    const p = planSend(packCopies(asOut)!, sendPeople(everybody, groups), new Set(['a']), [3]);
    expect(linesFor(p.batches, { '3:1': 'x'.repeat(200), '5:1': 'not in this send' })).toEqual({ '3:1': 'x'.repeat(80) });
    const [said] = messagesOf(p, { yes: new Set(), maybe: new Set() }, { '3:1': 'my line' }, { week: WEEK, today: '2026-12-22', qualityDows: [] });
    expect(said).toMatchObject({ body: 'my line', names: ['name a'] });
  });
});

it('a person outside the packs, or without a watch, is not moved', () => {
  const people = sendPeople(everybody, groups), ran = ranOf({ activities: [], matches: [], matchesAvailable: true })!;
  const plan = (id: string) => planMove(packCopies(asOut)!, people, { id, key: 'day-3-part-1-single', to: 5 }, WEEK, '2026-12-22', ran, []);
  expect(plan('out').goes).toEqual([]);
  expect(plan('b')).toMatchObject({ goes: [], batches: [], noWatch: [{ id: 'b' }] });
  expect(plan('a').goes).toHaveLength(1);
});
it('the table switch is off: no card, and none of its reads', async () => {
  features.web_plan_table = false; await table();
  expect(screen.queryByRole('region', { name: s.title })).toBeNull();
  const asked = vi.mocked(fetch).mock.calls.map(([u]) => String(u));
  expect(asked.filter((u) => /matches|plan-days|watch-status/.test(u))).toEqual([]);
});
