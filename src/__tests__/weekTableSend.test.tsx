// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { openStoredWeek } from '@/lib/ai/splitGroups';
import { packCopies } from '@/lib/plans/pack-copies';
import { plannerGaps } from '@/lib/web-admin/planner-door';
import { SEND_OVER_MS, cutBatches, outcomeOf, planSend, sendDays, sendPeople, type SendMark } from '@/lib/web-admin/week-send';

/** 139d-N20: some days of a week that is out, or some people, sent to the watches from the week table (behind `web_plan_table`).
 *  The old page's route; nothing here publishes. Synthetic data; nothing is sent. */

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
let sends: Array<Record<string, unknown>>, writes: string[];
const ok = (ids: string[], over: Record<string, object> = {}) => Response.json({ results: ids.map((id) => ({ athleteId: id, athleteName: id, status: 'success', workoutIds: ['1'], ...over[id] })) });

beforeEach(() => {
  resetFeatureCache(); sessionStorage.clear();
  features = { web_plan_table: true, web_admin: true }; published = true; status = 'pushed'; runners = []; changes = { days: [], staleAthletes: [] }; unread = 'nothing';
  sends = []; writes = []; stored = asOut; athletes = everybody; token = async () => ({});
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
    if (url.startsWith('/api/plans/watch-status')) return Response.json({ runners, noWatch: [], notSent: [] });
    if (url.startsWith('/api/watch/changes')) return changes ? Response.json(changes) : Response.json({}, { status: 500 });
    if (url.endsWith('/lock')) return Response.json({});
    return Response.json({ week: WEEK, draft: null, published: published ? { id: 'v1', version: 1, state: 'published', publish_at: null, body: stored } : null, push: null, audience: null });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const table = async (locale: 'he' | 'en' = 'he') => {
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>);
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

describe('what is offered', () => {
  it('nothing is chosen to begin with, a day that is over can not be, and there is no "everyone"', async () => {
    await table(); await press(s.open);
    const boxes = screen.getAllByRole('checkbox').filter((b) => b.closest('section')) as HTMLInputElement[];
    expect(boxes.length).toBe(3 + 3 + 4); // days, packs, people
    expect(boxes.some((b) => b.checked)).toBe(false);
    expect((screen.getByRole('checkbox', { name: /sunday run/ }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: s.next }) as HTMLButtonElement).disabled).toBe(true);
    tick(/wednesday run/);
    expect((screen.getByRole('button', { name: s.next }) as HTMLButtonElement).disabled).toBe(true);
    expect(card()).toContain('name out');
    expect(card()).not.toContain('name gone');
    expect(writes).toEqual([]);
  });
  it.each([['a week that is not out', () => { published = false; }], ['the table switch is off', () => { features.web_plan_table = false; }]])('%s: not there at all', async (_n, set) => {
    set(); await table();
    expect(screen.queryByRole('region', { name: s.title })).toBeNull();
  });
  it.each([['/api/athletes'], ['/api/groups'], ['/api/plans?'], ['watch-status']])('%s was not read: said, and nothing can be chosen', async (url) => {
    unread = url; await table(); await press(s.open);
    expect(card()).toContain(s.notRead);
    expect(screen.queryByRole('button', { name: s.next })).toBeNull();
  });
  it('the week was taken back meanwhile: said', async () => {
    status = 'draft'; await table(); await press(s.open);
    expect(card()).toContain(s.notOut);
  });
});

describe('the confirm step', () => {
  it('says how many, which days, which watches and the message, names who has no watch, and sends nothing yet', async () => {
    runners = [{ athleteId: 'a', state: 'ok', at: '2026-12-19T10:00:00Z', days: ['ok', 'none', 'none', 'ok', 'none', 'none', 'none'] }];
    await upToConfirm(/דבוקה 1/, /name c/);
    expect(card()).toContain('2 רצים: name a, name c');
    expect(card()).toMatch(/הימים: יום רביעי[^:]*23\.12/);
    expect(card()).not.toContain('שישי');
    for (const words of [s.toWatches, s.leftOut, s.messageGoes, 'ולא יישלח אליהם: name b', 'אצל רץ אחד כבר יש אימון']) expect(card()).toContain(words);
    expect(sends).toEqual([]);
  });
  it('only people without a watch: nobody to send to, and no button that sends', async () => {
    await upToConfirm(/name b/);
    expect(card()).toContain('אין למי לשלוח');
    expect(screen.queryByRole('button', { name: SEND })).toBeNull();
  });
  it.each([
    ['needed', [/name a/, /name c/], s.messageWaits], ['unread', [/name a/, /name c/], s.messageUnread], ['needed', [/name a/], s.messageGoes], [undefined, [/name a/, /name c/], s.messageGoes],
  ] as const)('messages need an approval (%s): the words of it, for more than one runner', async (messageApproval, people, words) => {
    changes = { days: [], staleAthletes: [], ...(messageApproval ? { messageApproval } : {}) };
    await upToConfirm(...people);
    expect(card()).toContain(words);
  });
  it('in English too', async () => {
    await table('en'); await press(en.webAdmin.week.send.open);
    tick(/wednesday run/); tick(/name a/);
    await press(en.webAdmin.week.send.next);
    expect(screen.getByRole('button', { name: 'Send to one watch' })).toBeTruthy();
    expect(screen.getByText(/^Days: Wednesday/)).toBeTruthy();
  });
});

describe('the request', () => {
  it('goes to the old page\'s route once, with the chosen days and people alone, and nothing is published', async () => {
    await upToConfirm(/name a/, /name c/);
    const send = screen.getByRole('button', { name: SEND });
    act(() => { send.click(); send.click(); });
    await settle();
    expect(writes).toEqual(['POST /api/garmin/push-workouts']);
    expect(sends[0]).toMatchObject({ planId: PLAN, weekStartDate: WEEK, notifyAthletes: true, wholeWeek: false });
    expect(sends[0]).not.toHaveProperty('resend');
    const batches = sends[0].batches as Array<{ athleteIds: string[]; workouts: Array<{ dayOfWeek: number; steps: Array<{ targetPaceMinPerKm: number }> }> }>;
    expect(batches.map((b) => [b.athleteIds, b.workouts.map((x) => x.dayOfWeek), b.workouts[0].steps[0].targetPaceMinPerKm])).toEqual([[['a'], [3], 5], [['c'], [3], 5.5]]);
    expect(card()).toContain('נשלח: 2 · נכשל: 0');
  });
  it('quiet, when the message is taken off', async () => {
    await upToConfirm(/name a/); tick(new RegExp(s.notify)); expect(card()).toContain(s.messageNone);
    await press(SEND);
    expect(sends[0].notifyAthletes).toBe(false);
  });
  it('is what the old page makes of the same week', () => {
    const copies = packCopies(asOut)!, old = openStoredWeek(asOut as never).grouped;
    const p = planSend(copies, sendPeople(everybody, groups), new Set(['a', 'c', 'd']), [3, 5]);
    const bare = (ws: Array<{ dayOfWeek: number; name: string; steps: unknown }>) => ws.map((x) => [x.dayOfWeek, x.name, x.steps]);
    expect(p.batches.map((b) => bare(b.workouts))).toEqual((['group1', 'group2', 'group3'] as const).map((g) => bare(old[g].workouts.filter((x) => x.dayOfWeek !== 0))));
  });
});

describe('after it', () => {
  it('says it per person; again only to those that failed', async () => {
    answer = async () => ok(['a', 'c', 'd'], { c: { status: 'failed', error: 'boom' }, d: { status: 'skipped', skipped: 'monitor-only' } });
    await upToConfirm(/דבוקה 1/, /name c/, /name d/); await press(SEND);
    const rows = screen.getAllByRole('listitem').map((l) => l.textContent);
    expect(rows).toEqual([`name a · ${s.kind.sent}`, expect.stringContaining(`name c · ${s.kind.failed}: `), `name d · ${s.kind.left}: ${s.left['monitor-only']}`, `name b · ${s.noWatchTag}`]);
    answer = async () => ok(['c']);
    await press('לשלוח שוב למי שנכשל');
    expect(sends).toHaveLength(2);
    expect(sends[1]).toMatchObject({ resend: true, wholeWeek: false, batches: [{ athleteIds: ['c'] }] });
    expect(card()).toContain('נשלח: 2 · נכשל: 0');
    expect(screen.queryByRole('button', { name: /שוב/ })).toBeNull();
  });
  it('a message that waits for an approval is said', async () => {
    answer = async () => ok(['a', 'c'], { a: { messageWaits: true }, c: { messageWaits: true } });
    await upToConfirm(/name a/, /name c/); await press(SEND);
    expect(card().split(s.messageWaits)).toHaveLength(2);
  });
  it('refused: the server\'s words, and nothing is called sent', async () => {
    answer = async () => Response.json({ error: 'not now', code: 'draft_not_sent' }, { status: 409 });
    await upToConfirm(/name a/); await press(SEND);
    expect(card()).toContain('not now');
    expect(card()).not.toContain('נשלח: ');
  });
});

describe('an answer that was lost', () => {
  const lost: Array<[string, () => Promise<Response>]> = [['no connection', async () => { throw new TypeError('x'); }], ['504', async () => new Response('', { status: 504 })], ['500', async () => Response.json({ error: 'Failed to push workouts' }, { status: 500 })], ['an empty 200', async () => new Response('', { status: 200 })]];
  it.each(lost)('%s: not sent again; what arrived is looked up', async (_n, how) => {
    answer = how;
    await upToConfirm(/name a/, /name c/); await press(SEND);
    expect(card()).toContain(s.doubt);
    expect(screen.queryByRole('button', { name: SEND })).toBeNull();
    await press(s.look);
    expect(card()).toContain(s.doubt); // it may still be running
    runners = [{ athleteId: 'a', state: 'ok', at: '2026-12-22T10:00:05Z', days: none.map((c, i) => (i === 3 ? 'ok' : c)) }];
    vi.setSystemTime(Date.now() + SEND_OVER_MS);
    await press(s.look);
    expect(card()).toContain('נשלח: 1 · נכשל: 1');
    expect(sends).toHaveLength(1);
    answer = async () => ok(['c']);
    await press('לשלוח שוב למי שנכשל');
    expect(sends[1]).toMatchObject({ resend: true, batches: [{ athleteIds: ['c'] }] });
  });
  it('the page loaded again in the middle: the send is found, and not offered anew', async () => {
    answer = () => new Promise(() => {});
    await upToConfirm(/name a/); await press(SEND);
    cleanup(); await table(); await press(s.open);
    expect(card()).toContain(s.doubt);
    expect(screen.queryByRole('button', { name: s.next })).toBeNull();
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('name a');
  });
  it('is read by what changed since, never by an earlier copy', () => {
    const mark: SendMark = { planId: PLAN, startedAt: 0, notify: true, people: [{ id: 'a', days: [3], was: 't1' }] };
    const r = (at: string, cell: string, state = 'ok') => [{ athleteId: 'a', at, state, days: none.map((c, i) => (i === 3 ? cell : c)) }] as never;
    expect(outcomeOf(mark, 'a', r('t1', 'ok'), 1000)).toBe('sending');
    expect(outcomeOf(mark, 'a', r('t1', 'ok'), SEND_OVER_MS)).toBe('unsure');
    expect(outcomeOf(mark, 'a', r('t2', 'ok'), 1000)).toBe('sent');
    expect(outcomeOf(mark, 'a', r('t2', 'failed', 'failed'), 1000)).toBe('failed');
    expect(outcomeOf(mark, 'a', r('t2', 'none'), 1000)).toBe('sending');
    expect(outcomeOf(mark, 'a', [], SEND_OVER_MS)).toBe('failed');
  });
  it('two days: the second may still hold its earlier copy, so it is never called sent', () => {
    const mark: SendMark = { planId: PLAN, startedAt: 0, notify: true, people: [{ id: 'a', days: [3, 5], was: 't1' }] };
    const r = (friday: string) => [{ athleteId: 'a', at: 't2', state: 'ok', days: none.map((c, i) => (i === 3 ? 'ok' : i === 5 ? friday : c)) }] as never;
    expect(outcomeOf(mark, 'a', r('ok'), 1000)).toBe('sending');
    expect(outcomeOf(mark, 'a', r('ok'), SEND_OVER_MS)).toBe('unsure');
    expect(outcomeOf(mark, 'a', r('none'), SEND_OVER_MS)).toBe('failed');
  });
});

describe('what goes out is what was confirmed', () => {
  const edited = () => ({ workouts: asOut.workouts.map((w) => (w.dayOfWeek === 3 ? run(3, 'wednesday hills') : w)) });
  const batch = (i: number) => (sends[i].batches as Array<{ athleteIds: string[]; workouts: Array<{ name: string; dayOfWeek: number; steps: Array<{ targetPaceMinPerKm: number }> }> }>)[0];
  const failC = async () => { answer = async () => ok(['a', 'c'], { c: { status: 'failed', error: 'boom' } }); await upToConfirm(/name a/, /name c/); await press(SEND); answer = async () => ok(['c']); };
  const again = 'לשלוח שוב למי שנכשל';

  it('the week was published again while the confirm step was open: shown again, and only then sent, as it is now', async () => {
    await upToConfirm(/name a/);
    stored = edited();
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.changed);
    await press(SEND);
    expect(batch(0).workouts.map((w) => w.name)).toEqual(['wednesday hills']);
    expect(sends).toHaveLength(1);
    expect(card()).not.toContain(s.changed);
  });
  it('a runner was moved to another pack: shown again, then the new pack\'s paces', async () => {
    await upToConfirm(/name a/);
    athletes = everybody.map((p) => (p.id === 'a' ? { ...p, group_id: 'g3' } : p));
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.changed);
    await press(SEND);
    expect(batch(0).workouts[0].steps[0].targetPaceMinPerKm).toBe(6);
  });
  it('a runner who left is said by name', async () => {
    await upToConfirm(/name a/, /name c/);
    athletes = everybody.filter((p) => p.id !== 'c');
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.gone.replace('{names}', 'name c'));
    await press(SEND);
    expect(sends[0].batches).toHaveLength(1);
  });
  it('midnight passed: the day that is over is taken off, and it is shown again', async () => {
    await table(); await press(s.open); tick(/wednesday run/); tick(/friday run/); tick(/name a/); await press(s.next);
    vi.setSystemTime(new Date('2026-12-24T00:30:00+02:00')); // Thursday
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.changed);
    expect(card()).not.toContain('רביעי');
    await press(SEND);
    expect(batch(0).workouts.map((w) => w.dayOfWeek)).toEqual([5]);
  });
  it('midnight passed and no day is left: nobody to send to', async () => {
    await upToConfirm(/name a/);
    vi.setSystemTime(new Date('2026-12-24T00:30:00+02:00'));
    await press(SEND);
    expect(sends).toEqual([]);
    expect(screen.queryByRole('button', { name: SEND })).toBeNull();
  });
  it('the approval of messages went away meanwhile: shown again', async () => {
    changes = { days: [], staleAthletes: [], messageApproval: 'needed' };
    await upToConfirm(/name a/, /name c/);
    changes = { days: [], staleAthletes: [] };
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.changed);
  });
  it('the week could not be read again: nothing goes', async () => {
    await upToConfirm(/name a/); unread = '/api/plans?';
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.notRead);
  });
  it.each([
    ['the week', () => { stored = edited(); }], ['the pack', () => { athletes = everybody.map((p) => (p.id === 'c' ? { ...p, group_id: 'g3' } : p)); }],
  ])('sending again after %s changed: confirmed first, and still only to those that failed', async (_n, change) => {
    await failC(); change();
    await press(again);
    expect(sends).toHaveLength(1);
    expect(card()).toContain(s.changed);
    expect(card()).toContain('רץ אחד: name c');
    await press(SEND);
    expect(sends[1]).toMatchObject({ resend: true, batches: [{ athleteIds: ['c'] }] });
    expect(card()).toContain('נשלח: 2 · נכשל: 0');
  });
  it('sending again, and back: the results are still there', async () => {
    await failC(); stored = edited();
    await press(again); await press(s.backToResult);
    expect(card()).toContain('נשלח: 1 · נכשל: 1');
  });
  it('sending again twice in one tap: once', async () => {
    await failC();
    const b = screen.getByRole('button', { name: again });
    act(() => { b.click(); b.click(); });
    await settle();
    expect(sends).toHaveLength(2);
  });
  it('sending again after the page was loaded again: what was sent is not known here, so it is confirmed first', async () => {
    answer = () => new Promise(() => {});
    await upToConfirm(/name a/); await press(SEND);
    cleanup(); vi.setSystemTime(Date.now() + SEND_OVER_MS); await table(); await press(s.open);
    answer = async () => ok(['a']);
    await press(again);
    expect(sends).toHaveLength(1);
    expect(card()).not.toContain(s.changed);
    await press(SEND);
    expect(sends[1]).toMatchObject({ resend: true, batches: [{ athleteIds: ['a'] }] });
  });
  it('packs with other days: each pack\'s own', async () => {
    const copies = packCopies(asOut)!;
    stored = { group1: copies.group1, group2: { ...copies.group2, workouts: copies.group2.workouts.filter((w) => w.dayOfWeek === 3) }, group3: copies.group3 } as never;
    await table(); await press(s.open); tick(/wednesday run/); tick(/friday run/); tick(/name a/); tick(/name c/); await press(s.next);
    const of = (n: number) => screen.getByText(new RegExp(`^הימים של דבוקה ${n}`)).textContent;
    expect(of(1)).toMatch(/רביעי.*שישי/);
    expect(of(2)).toContain('רביעי');
    expect(of(2)).not.toContain('שישי');
  });
  it('the sign-in could not be read: "nothing was sent", nothing is kept, and it can be sent', async () => {
    await upToConfirm(/name a/);
    token = async (json) => { if (json !== false) throw new Error('x'); return {}; };
    await press(SEND);
    expect(sends).toEqual([]);
    expect(card()).toContain(s.refused);
    expect(Object.keys({ ...sessionStorage })).toEqual([]);
    token = async () => ({});
    await press(SEND);
    expect(sends).toHaveLength(1);
  });
  it('the sign-in could not be read when it opens: said, not stuck', async () => {
    await table(); token = async () => { throw new Error('x'); };
    await press(s.open);
    expect(card()).toContain(s.notRead);
    expect(card()).not.toContain(s.reading);
    token = async () => ({}); // the page asks once more as it closes
  });
  it('what was sent, cut to some people and days', () => {
    const w = (d: number) => ({ dayOfWeek: d }) as never;
    expect(cutBatches([{ workouts: [w(3), w(5)], athleteIds: ['a', 'c'] }, { workouts: [w(3)], athleteIds: ['d'] }], new Set(['c', 'd']), [5])).toEqual([{ workouts: [w(5)], athleteIds: ['c'] }]);
  });
});

it('a person outside the packs is never in a send, and a day that is over is marked', () => {
  const people = sendPeople(everybody, groups);
  expect(planSend(packCopies(asOut)!, people, new Set(['out', 'demo1', 'gone']), [3])).toEqual({ goes: [], noWatch: [], noWorkout: [], batches: [] });
  expect(sendDays(packCopies(asOut)!, WEEK, '2026-12-23').map((d) => [d.day, d.past])).toEqual([[0, true], [3, false], [5, false]]);
});
it('the line under the table does not send anybody to the old page for this', () => {
  expect(Object.values(plannerGaps({}, true)).flat()).not.toContain('chosen');
  expect(he.webAdmin.week.gaps).not.toHaveProperty('chosen');
});
