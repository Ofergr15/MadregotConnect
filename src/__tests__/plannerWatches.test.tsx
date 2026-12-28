// @vitest-environment happy-dom
// A fresh planner page: the runners and packs are read with the week, so publishing and "update the watches" reach the
// watches; not read, nothing is sent and it is said. And a file read over a published week keeps it published. Synthetic data only.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { ParsedWorkout } from '@/lib/ai/types';

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const changes = vi.hoisted(() => ({ now: undefined as undefined | { days: Array<{ key: string; dayOfWeek: number; date: string; stale: string[] }>; staleAthletes: string[]; messageApproval?: 'needed' | 'unread' } }));
const track = vi.hoisted(() => ({ data: undefined as unknown, error: undefined as unknown, asked: 0 }));
vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => (key?.startsWith('/api/plans/watch-status') ? { data: track.data, error: track.error, mutate: async () => { track.asked += 1; } }
    : { data: key?.startsWith('/api/watch/changes') ? changes.now : undefined, mutate: async () => {} }), apiHeaders: async () => ({}),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => nav, useSearchParams: () => new URLSearchParams('') }));
vi.mock('@/components/WeekView', () => ({
  WeekView: ({ workouts, onWorkoutChange }: { workouts: ParsedWorkout[]; onWorkoutChange: (i: number, w: ParsedWorkout) => void }) => (
    <div><output data-testid="week">{workouts.map((w) => w.name).join(', ')}</output>
      <button type="button" onClick={() => onWorkoutChange(0, { ...workouts[0], name: 'edited' })}>edit</button></div>
  ),
}));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanNamesCard', () => ({ PlanNamesCard: () => null }));
vi.setConfig({ testTimeout: 60_000 });
const { default: Page } = await import('@/app/(app)/dashboard/plan/new/page');

const run = (name: string) => ({ dayOfWeek: 0, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] }) as ParsedWorkout;
const packs = (name: string) => {
  const week = splitIntoGroups({ workouts: [run(name)] } as never);
  // Each pack's own week, to see who is sent what.
  for (const n of [1, 2, 3] as const) week[`group${n}`].workouts[0].name = `${name} ${n}`;
  return week;
};
const RUNNERS = [
  { id: 'a', name: 'Runner a', status: 'active', hasGarmin: true, group_id: 'g1' },
  { id: 'b', name: 'Runner b', status: 'active', hasGarmin: true, group_id: 'g2' },
  { id: 'c', name: 'Runner c', status: 'active', hasGarmin: true, group_id: 'g3' },
  { id: 'd', name: 'Runner d', status: 'active', hasGarmin: false, group_id: 'g1' },
];
const PACKS = [{ id: 'g1', marathonGoal: 'SUB 2:30' }, { id: 'g2', marathonGoal: 'SUB 2:35' }, { id: 'g3', marathonGoal: 'SUB 2:45' }];

type Put = { plan_id?: string; status?: string; onlyWhileDraft?: boolean; parsed_workouts?: ReturnType<typeof packs> };
type Sent = { wholeWeek: boolean; resend?: boolean; notifyAthletes: boolean; batches: Array<{ workouts: ParsedWorkout[]; athleteIds: string[] }> };
let status: string, puts: Put[], sent: Sent[], published: number, first: string | null;
let packsAnswer: () => Promise<Response> | Response, runnersAnswer: () => Promise<Response> | Response;
let reading: Promise<void> | null, publishing: Promise<void> | null;
/** The first week as somebody else published it meanwhile; and a page that was told of no week. */
let refuse: (b: Sent) => Response | null;
let elsewhere: boolean, unknown: boolean, posts: number, postedTo: string[], postAnswer: () => Response;
const theirs = () => ({ id: 'p', week_start_date: first, status: 'pushed', created_at: '2026-12-01T00:00:00Z', parsed_workouts: packs('theirs') });
const t = he.planner, r = he.publishReview;
const none = { runners: [], notSent: [], noWatch: [], planDays: [0], given: false };
const badge = () => document.querySelector('span.rounded-full.text-3xs')?.textContent;
const answer = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code });

beforeEach(() => {
  status = 'draft'; puts = []; sent = []; published = 0; first = null; reading = null; publishing = null; changes.now = undefined;
  refuse = () => null; track.data = undefined; track.error = undefined; track.asked = 0;
  elsewhere = false; unknown = false; posts = 0; postedTo = []; postAnswer = () => answer(409, { code: 'week_sent', plan: theirs() });
  runnersAnswer = () => answer(200, { athletes: RUNNERS }); packsAnswer = () => answer(200, { groups: PACKS });
  nav.push.mockClear(); nav.replace.mockClear();
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (url.startsWith('/api/plans?')) { const week = new URLSearchParams(url.split('?')[1]).get('week_start_date')!; first ??= week; return answer(200, { plans: unknown && week === first ? [] : [{ id: week === first ? 'p' : 'q', week_start_date: week, status, created_at: '2026-12-01T00:00:00Z', parsed_workouts: week === first ? packs('old') : splitIntoGroups({ workouts: [run('other 1')] } as never) }] }); }
    if (url === '/api/program-weeks' && unknown) return answer(200, [{ week_start_date: first, training_pdf_url: 'week.pdf' }]);
    if (url.startsWith('/api/athletes?')) return runnersAnswer();
    if (url.startsWith('/api/groups?')) return packsAnswer();
    if (url === '/api/plans/sync-from-program') { await reading; return answer(200, { workouts: [run('new text')] }); }
    if (url === '/api/plans' && init?.method === 'PUT') {
      const put = JSON.parse(init.body!) as Put;
      if (elsewhere && put.onlyWhileDraft) return answer(409, { code: 'week_sent', plan: theirs() });
      puts.push(put); return answer(200, { plan: {} });
    }
    if (url === '/api/plans' && init?.method === 'POST') { posts += 1; postedTo.push((JSON.parse(init.body!) as { week_start_date: string }).week_start_date); return postAnswer(); }
    if (url === '/api/parse-workout') { await reading; return answer(200, { workouts: [run('new text')] }); }
    if (url === '/api/plans/p/clipboards') {
      if ((JSON.parse(init?.body ?? '{}') as { action?: string }).action !== 'publish') return answer(404, {});
      await publishing; published += 1; return answer(200, { plan: { parsed_workouts: packs('published') } });
    }
    if (url === '/api/garmin/push-workouts') { const b = JSON.parse(init!.body!) as Sent; sent.push(b); const no = refuse(b); if (no) return no; return answer(200, { results: b.batches.flatMap((x) => x.athleteIds).map((id) => ({ athleteId: id, athleteName: id, status: 'success' })) }); }
    return answer(404, {});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((ok) => setTimeout(ok, 0)); });
const body = () => document.body.textContent!;
const buttons = (text: string) => Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.trim() === text);
const press = async (text: string) => { const all = buttons(text); expect(all.length, text).toBeGreaterThan(0); fireEvent.click(all.at(-1)!); await settle(); };
const week = () => document.querySelector('[data-testid="week"]')?.textContent;
const open = async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  await waitFor(() => expect(week()).toBe('old 1'), { timeout: 20_000 });
  await settle();
};
/** To the end of the review, with the seven days approved. */
const review = async () => {
  await press(t.reviewAndPublishShort + t.reviewAndPublish);
  await waitFor(() => expect(body()).toContain(r.railSummary), { timeout: 20_000 });
  for (let i = 0; i < 7; i += 1) {
    const next = Array.from(document.querySelectorAll('button')).filter((b) => /^לאשר את .* (ולהמשיך|ולסיים)$/.test(b.textContent!.trim())).at(-1)!;
    fireEvent.click(next); await settle();
  }
};
/** "Also to the watches" is off until it is ticked. */
const tick = async () => { expect(box()?.checked).toBe(false); fireEvent.click(box()!); await settle(); };
const box = () => document.querySelector<HTMLInputElement>('input[type="checkbox"].accent-brand-600');
const who = (s: Sent) => s.batches.map((b) => [b.athleteIds, b.workouts.map((w) => w.name)]);
const names = (p: Put) => p.parsed_workouts?.group1.workouts.map((w) => w.name);
const updateButton = () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes('לעדכן בשעונים'))!;

describe('publishing on a fresh page', () => {
  it('shows "also to the watches" with the number, and sends each pack its own week', async () => {
    await open(); await review(); await tick();
    expect(box()?.checked).toBe(true);
    expect(body()).toContain(r.alsoWatches.replace('{n}', '3'));
    await press(r.publishAndWatches);
    expect(published).toBe(1);
    expect(sent.map(who)).toEqual([[[['a'], ['published 1']], [['b'], ['published 2']], [['c'], ['published 3']]]]);
    expect(sent[0].wholeWeek).toBe(true);
  });

  it.each(['needed', 'unread', undefined] as const)('messages need an approval (%s): no message is promised, at the publish or at the send', async (messageApproval) => {
    changes.now = { days: [], staleAthletes: [], messageApproval }; track.data = { ...none, delivered: false };
    await open(); await review();
    expect(body().includes(r.publishNoteHeld)).toBe(!!messageApproval);
    expect(body().includes(r.publishNote)).toBe(!messageApproval);
    await press(t.publishAllClipboards);
    fireEvent.click(Array.from(document.querySelector('[role="status"] button.underline')!.parentElement!.querySelectorAll('button'))[0]); await settle();
    await waitFor(() => expect(body()).toContain('Runner a'), { timeout: 20_000 });
    expect(body()).toContain(t.notifyAthletesLabel);
    const said = () => [t.notifyAthletesOn, t.notifyAthletesHeld, t.notifyLinesTitle].map((x) => body().includes(x));
    const held = [false, messageApproval === 'needed', false];
    expect(said().slice(0, 2)).toEqual(messageApproval ? held.slice(0, 2) : [true, false]);
    const pick = async (name: string) => { fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(name))!); await settle(); };
    await pick('Runner a'); // one runner alone hears as before, in the words of the preview
    expect(said()).toEqual([true, false, true]);
    await pick('Runner b');
    expect(said()).toEqual(messageApproval ? held : [true, false, true]);
  });

  it('not ticked, as it opens: published, and nothing goes to a watch', async () => {
    await open(); await review();
    expect(box()?.checked).toBe(false);
    await press(t.publishAllClipboards);
    expect([published, sent.length]).toEqual([1, 0]);
  });

  it('published to the app alone: it is said, the week is "published" and not "sent", and the button opens the send with nobody chosen', async () => {
    track.data = { ...none, delivered: false };
    await open(); await review(); await press(t.publishAllClipboards);
    expect(body()).toContain(t.publishedNotSent);
    expect(badge()).toBe(t.published);
    fireEvent.click(Array.from(document.querySelector('[role="status"] button.underline')!.parentElement!.querySelectorAll('button'))[0]); await settle();
    await waitFor(() => expect(body()).toContain('Runner a'), { timeout: 20_000 });
    expect(buttons(t.pushWorkouts).at(-1)!.disabled).toBe(true);
    expect(body()).not.toContain(t.publishedNotSent);
    expect(sent).toEqual([]);
  });

  it('a week the watches had before: only that this publish did not go to them', async () => {
    status = 'pushed'; track.data = { ...none, delivered: true };
    await open(); await review(); await press(t.publishAllClipboards);
    expect(body()).toContain(t.publishedNotSentNow);
    expect(body()).not.toContain(t.publishedNotSent);
  });

  it.each([
    ['delivered', { delivered: true }, undefined, 'pushed', t.pushed], ['delivered to some', { delivered: true }, undefined, 'partial', t.partial],
    ['nothing arrived', { delivered: false }, undefined, 'pushed', t.published], ['not read', null, new Error('500'), 'pushed', t.publishedUnknown],
    ['a draft', null, new Error('500'), 'draft', t.draft], ['still being read', null, undefined, 'pushed', undefined],
  ])('the badge, %s', async (_n, data, error, st, said) => {
    status = st; track.data = data ? { ...none, ...data } : undefined; track.error = error;
    await open();
    expect(badge()).toBe(said);
  });

  it('waits while the runners are being read', async () => {
    let end: (r: Response) => void = () => {};
    runnersAnswer = () => new Promise<Response>((ok) => { end = ok; });
    await open(); await review();
    expect(body()).toContain(r.runnersReading);
    expect(buttons(t.publishAllClipboards).at(-1)!.disabled).toBe(true);
    await act(async () => { end(answer(200, { athletes: RUNNERS })); });
    await settle();
    expect(body()).not.toContain(r.runnersReading);
    await tick();
    expect(buttons(r.publishAndWatches).at(-1)!.disabled).toBe(false);
  });

  it('waits as well while they are read again, with the list from before', async () => {
    await open();
    let end: (r: Response) => void = () => {};
    runnersAnswer = () => new Promise<Response>((ok) => { end = ok; });
    await review(); await tick();
    expect(body()).toContain(r.runnersReading);
    expect(buttons(r.publishAndWatches).at(-1)!.disabled).toBe(true);
    await act(async () => { end(answer(200, { athletes: RUNNERS })); });
    await settle();
    expect(buttons(r.publishAndWatches).at(-1)!.disabled).toBe(false);
  });

  it('a read that never ends stops counting after 20 seconds, and publishing opens', async () => {
    const real = globalThis.setTimeout;
    const limits: Array<() => void> = []; // the page's own, not the one of waitFor (`handleTimeout`)
    vi.stubGlobal('setTimeout', ((f: () => void, ms?: number, ...rest: unknown[]) => (ms === 20_000 && f.name !== 'handleTimeout' ? limits.push(f) : real(f, ms, ...rest))) as never);
    runnersAnswer = () => new Promise<Response>(() => {});
    await open(); await review();
    expect(buttons(t.publishAllClipboards).at(-1)!.disabled).toBe(true);
    expect(limits).toHaveLength(1);
    await act(async () => { limits[0](); });
    await settle();
    expect(body()).toContain(r.runnersNotRead);
    await press(t.publishAllClipboards);
    expect([published, sent.length]).toEqual([1, 0]);
  });

  it('nobody on the list has a watch: it is said, and publishing goes to the app', async () => {
    runnersAnswer = () => answer(200, { athletes: RUNNERS.map((x) => ({ ...x, hasGarmin: false })) });
    await open(); await review();
    expect(body()).toContain(r.nobodyHasWatch);
    expect(box()).toBeNull();
    await press(t.publishAllClipboards);
    expect([published, sent.length]).toEqual([1, 0]);
  });

  it('another week is on the screen when it ends: that week is not drawn over, and its edits stay its own', async () => {
    let end: () => void = () => {};
    publishing = new Promise((ok) => { end = ok; });
    await open(); await review();
    await press(t.publishAllClipboards);
    fireEvent.click(document.querySelector(`button[aria-label="${t.nextWeek}"]`)!);
    await waitFor(() => expect(week()).toBe('other 1'), { timeout: 20_000 });
    puts = [];
    await act(async () => { end(); }); await settle();
    expect(published).toBe(1);
    expect(week()).toBe('other 1');
    await press('edit');
    expect(puts.map((p) => [p.plan_id, names(p)])).toEqual([['q', ['edited']]]);
  });

  it.each([
    ['the runners failed', () => { runnersAnswer = () => answer(500, {}); }],
    ['the packs failed', () => { packsAnswer = () => answer(500, {}); }],
    ['no packs came', () => { packsAnswer = () => answer(200, { groups: [] }); }],
    ['no connection', () => { packsAnswer = () => Promise.reject(new TypeError('offline')); }],
  ])('%s: it is said, publishing goes to the app only, and "try again" brings the choice back', async (_name, breakIt) => {
    breakIt();
    await open(); await review();
    expect(body()).toContain(r.runnersNotRead);
    expect(box()).toBeNull();
    await press(t.publishAllClipboards);
    expect([published, sent.length]).toEqual([1, 0]);
    runnersAnswer = () => answer(200, { athletes: RUNNERS }); packsAnswer = () => answer(200, { groups: PACKS });
    await press(t.readRunnersAgain);
    expect(body()).not.toContain(r.runnersNotRead);
    expect(box()?.checked).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('"update the watches" on a fresh page', () => {
  beforeEach(() => { status = 'pushed'; changes.now = { days: [{ key: 'k', dayOfWeek: 0, date: '2026-12-20', stale: ['a', 'c'] }], staleAthletes: ['a', 'c'] }; });

  it('sends the changed day to whoever holds the previous version, by pack', async () => {
    await open();
    fireEvent.click(updateButton()); await settle();
    expect(sent.map(who)).toEqual([[[['a'], ['old 1']], [['c'], ['old 3']]]]);
    expect(sent[0].wholeWeek).toBe(false);
  });

  it('packs not read: nothing is sent, it is said, and works after "try again"', async () => {
    packsAnswer = () => answer(500, {});
    await open();
    expect(body()).toContain(t.errors.runnersNotRead);
    expect(updateButton().disabled).toBe(true);
    packsAnswer = () => answer(200, { groups: PACKS });
    await press(t.readRunnersAgain);
    expect(body()).not.toContain(t.errors.runnersNotRead);
    fireEvent.click(updateButton()); await settle();
    expect(sent).toHaveLength(1);
  });

  it('nobody of them has a watch any more: it is said', async () => {
    changes.now!.staleAthletes = ['d'];
    await open();
    fireEvent.click(updateButton()); await settle();
    expect(sent).toEqual([]);
    expect(body()).toContain(t.errors.nobodyToUpdate);
  });
});

describe('"send to who did not get it"', () => {
  const line = (id: string, state: 'ok' | 'failed') => ({ athleteId: id, name: id, pack: 0, days: Array(7).fill(state), state, error: null, ok: 1, total: 1, at: null });
  /** Two sessions in the week, and the first day alone is chosen in the picker. */
  const twoDays = () => {
    const both = splitIntoGroups({ workouts: [run('sun'), { ...run('mon'), dayOfWeek: 1 }] } as never);
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      const res = await real(url, init as never);
      if (!url.startsWith('/api/plans?')) return res;
      const json = await res.json(); json.plans[0].parsed_workouts = both;
      return answer(200, json);
    });
  };
  const openTrack = async () => {
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    await waitFor(() => expect(week()).toContain('sun'), { timeout: 20_000 });
    await settle();
  };
  const again = async () => {
    fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes(t.onWatches))!); await settle();
    fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes('רק למי שלא קיבל'))!); await settle();
  };
  const sentTo = (s: Sent) => s.batches.flatMap((b) => b.athleteIds.map((id) => [id, b.workouts.map((x) => x.dayOfWeek)]));
  beforeEach(() => {
    status = 'pushed'; twoDays();
    track.data = { planDays: [0, 1], runners: [line('a', 'ok'), line('b', 'failed')], noWatch: [], notSent: [{ athleteId: 'c', name: 'c', pack: 2 }] };
  });

  it('the whole week, as a resend: the record of the others is kept', async () => {
    await openTrack(); await again();
    expect(sent.map(sentTo)).toEqual([[['b', [0, 1]], ['c', [0, 1]]]]);
    expect(sent[0]).toMatchObject({ resend: true, wholeWeek: true });
  });

  /** Monday is taken off in the picker: Sunday stays. */
  const sundayOnly = async () => {
    await press(t.pushToAthletesShort + t.pushToAthletes);
    fireEvent.click(document.querySelector(`button[title="${he.activities.dayMon}"]`)!); await settle();
  };

  it('one day is chosen in the picker: who never got the week gets all of it, who failed that day, each in a request of its own', async () => {
    await openTrack(); await sundayOnly(); await again();
    expect(sent.map(sentTo)).toEqual([[['c', [0, 1]]], [['b', [0]]]]);
    expect(sent.map((s) => [s.wholeWeek, s.resend])).toEqual([[true, true], [false, true]]);
    for (const s of ['reachedNobody', 'onlyWholeWeek', 'onlyPickedDays'] as const) expect(body()).not.toContain(t.errors[s].split('{')[0]);
  });

  it.each([
    ['the whole week', true, 'onlyPickedDays'], ['the picked days', false, 'onlyWholeWeek'],
  ] as const)('%s did not go through: the other did, and both are said', async (_what, wholeWeek, key) => {
    refuse = (b) => (b.wholeWeek === wholeWeek ? answer(409, { error: 'refused' }) : null);
    await openTrack(); await sundayOnly(); await again();
    expect(sent).toHaveLength(2);
    expect(body()).toContain(t.errors[key].replace('{reason}', 'refused'));
  });

  it('answered, and nobody of them got it: said as well', async () => {
    refuse = (b) => (b.wholeWeek ? null : answer(200, { results: [{ athleteId: 'b', athleteName: 'b', status: 'failed' }] }));
    await openTrack(); await sundayOnly(); await again();
    expect(body()).toContain(t.errors.onlyWholeWeek.replace('{reason}', t.errors.reachedNobody));
  });

  it.each([['one reason', 'refused', 'refused'], ['two reasons', 'other', 'refused · other']])('both were refused, %s: said once each', async (_n, second, said) => {
    refuse = (b) => answer(409, { error: b.wholeWeek ? 'refused' : second });
    await openTrack(); await sundayOnly(); await again();
    expect(body()).toContain(said);
    expect(body().split('refused')).toHaveLength(body().split(said).length);
    expect(body()).not.toContain('refused · refused');
    for (const k of ['onlyWholeWeek', 'onlyPickedDays'] as const) expect(body()).not.toContain(t.errors[k].split('{')[0]);
  });

  it('the server skipped everybody of one request, or of the only one: nobody got it, and it is said', async () => {
    refuse = (b) => (b.wholeWeek ? null : answer(200, { results: [] }));
    await openTrack(); await sundayOnly(); await again();
    expect(body()).toContain(t.errors.onlyWholeWeek.replace('{reason}', t.errors.reachedNobody));
    cleanup(); refuse = () => answer(200, { results: [] });
    await openTrack(); await again();
    expect(body()).toContain(t.errors.reachedNobody);
  });

  it('a first send nobody got left a draft: the button is that send, and only the next one is a resend', async () => {
    status = 'draft';
    await openTrack(); await sundayOnly(); await again();
    expect(sent.map(sentTo)).toEqual([[['b', [0]], ['c', [0]]]]);
    expect(sent[0]).not.toHaveProperty('resend');
    fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes('רק למי שלא קיבל'))!); await settle();
    expect(sent.slice(1).map((s) => s.resend)).toEqual([true, true]);
  });
});

it('the tracking that was not read on a first open: it is said, with a retry, and no spinner', async () => {
  status = 'pushed'; changes.now = { days: [{ key: 'k', dayOfWeek: 0, date: '2026-12-20', stale: ['a'] }], staleAthletes: ['a'] };
  track.error = new Error('500');
  await open();
  fireEvent.click(updateButton()); await settle();
  expect(body()).toContain(he.planWatch.notRead);
  await press(he.planWatch.readAgain);
  expect(track.asked).toBe(1);
  // Read, or still being read: no such line.
  cleanup(); track.error = undefined;
  await open();
  fireEvent.click(updateButton()); await settle();
  expect(body()).not.toContain(he.planWatch.notRead);
});

it('the send sheet: packs not read, so it says so and has nobody to send to', async () => {
  packsAnswer = () => answer(500, {});
  await open();
  await press(t.pushToAthletesShort + t.pushToAthletes);
  await waitFor(() => expect(body()).toContain(t.errors.runnersNotRead), { timeout: 20_000 });
  expect(buttons(t.pushWorkouts).at(-1)!.disabled).toBe(true);
  expect(body()).not.toContain('Runner a');
});

describe('the send sheet', () => {
  const w = he.watchSend;
  const sheet = async () => { await open(); await press(t.pushToAthletesShort + t.pushToAthletes); await waitFor(() => expect(body()).toContain('Runner a'), { timeout: 20_000 }); };
  const send = () => buttons(t.pushWorkouts).at(-1)!;
  const tab = async (text: string) => { const b = Array.from(document.querySelectorAll('button')).filter((x) => x.textContent!.includes(text)).at(-1)!; expect(b, text).toBeTruthy(); fireEvent.click(b); await settle(); };
  const asked = () => document.querySelector('[role="alertdialog"]');
  beforeEach(() => { status = 'pushed'; });

  it('opens with nobody chosen, so there is nothing to send', async () => {
    await sheet();
    expect(send().disabled).toBe(true);
  });

  it('everyone: asked first; "cancel" sends nothing, and yes sends', async () => {
    await sheet(); await tab(w.mode_all);
    fireEvent.click(send()); await settle();
    expect(asked()?.textContent).toContain('3 אנשים יקבלו');
    expect(sent).toEqual([]);
    fireEvent.click(asked()!.querySelectorAll('button')[1]); await settle();
    expect([asked(), sent.length]).toEqual([null, 0]);
    fireEvent.click(send()); await settle();
    fireEvent.click(asked()!.querySelectorAll('button')[0]); await settle();
    expect(sent.flatMap((s) => s.batches.flatMap((b) => b.athleteIds)).sort()).toEqual(['a', 'b', 'c']);
  });

  it('people picked by name: they were chosen one by one, and it goes', async () => {
    await sheet(); await tab('Runner b');
    fireEvent.click(send()); await settle();
    expect(asked()).toBeNull();
    expect(sent.flatMap((s) => s.batches.flatMap((b) => b.athleteIds))).toEqual(['b']);
  });

  it('a draft: it is said that the week is published first, and a published week has no such line', async () => {
    await sheet();
    expect(body()).not.toContain(t.draftBeforeWatches);
    cleanup(); status = 'draft'; track.data = { ...none, delivered: false };
    await sheet();
    expect(body()).toContain(t.draftBeforeWatches);
  });

  it.each([['given already, and saved as a draft since', true], ['not known', null]])('a draft %s: no such line', async (_n, given) => {
    status = 'draft'; track.data = { ...none, delivered: true, given };
    await sheet();
    expect(body()).not.toContain(t.draftBeforeWatches);
  });

  it('the server refuses a draft: said in the language of the screen, not in the server\'s', async () => {
    refuse = () => answer(409, { code: 'draft_not_sent', error: 'server words' });
    await sheet(); await tab('Runner b');
    fireEvent.click(send()); await settle();
    expect(body()).toContain(t.errors.draftNotSent);
    expect(body()).not.toContain('server words');
  });
});

it('a later read that fails keeps the list there is', async () => {
  await open();
  packsAnswer = () => answer(500, {});
  await review(); await tick();
  await press(r.publishAndWatches);
  expect(sent.map(who)).toEqual([[[['a'], ['published 1']], [['b'], ['published 2']], [['c'], ['published 3']]]]);
});

// As in package 24: the new text is on the coach's screen only until it is saved or published by hand.
describe('the file read again over a week', () => {
  const askSync = async () => { const before = buttons(t.sync).length; await press(t.sync); await waitFor(() => expect(buttons(t.sync).length).toBeGreaterThan(before), { timeout: 20_000 }); await press(t.sync); };
  const read = async () => { await open(); await askSync(); await waitFor(() => expect(week()).toBe('new text'), { timeout: 20_000 }); await settle(); };
  const said = () => body().includes(t.textNotSaved);
  const text = () => document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${t.pastePlanLabel}"]`);
  /** A week with no plan: the text goes into the form, and is sent to be read. */
  const paste = async () => {
    await waitFor(() => expect(buttons(t.syncFromProgram).length + buttons(t.parsePlan).length).toBeGreaterThan(0), { timeout: 20_000 });
    await settle();
    if (!buttons(t.parsePlan).length) await press(t.createManually); // on a Saturday the form is open already
    fireEvent.change(text()!, { target: { value: 'my text' } }); await settle();
    await press(t.parsePlan);
  };

  it.each(['pushed', 'partial'])('%s: nothing is written, an edit neither, and nothing can go to a watch', async (st) => {
    status = st; changes.now = { days: [{ key: 'k', dayOfWeek: 0, date: '2026-12-20', stale: ['a'] }], staleAthletes: ['a'] };
    await read();
    await press('edit');
    expect(week()).toBe('edited');
    expect(said()).toBe(true);
    fireEvent.click(updateButton()); await settle();
    expect(puts).toEqual([]);
    expect(sent).toEqual([]);
    expect(body()).toContain(t.errors.weekNotSaved);
  });

  it('saved by hand: goes with no status, and edits are saved at once again', async () => {
    status = 'pushed';
    await read(); await press('edit'); await press(t.saveChanges);
    expect(puts.map((p) => [names(p), p.status])).toEqual([[['edited'], undefined]]);
    expect(said()).toBe(false);
    await press('edit');
    expect(puts).toHaveLength(2);
  });

  it('published by hand: saved first, and the watches get what was published', async () => {
    status = 'pushed';
    await read(); await review(); await tick(); await press(r.publishAndWatches);
    expect(puts[0].status).toBeUndefined();
    expect(names(puts[0])).toEqual(['new text']);
    expect(said()).toBe(false);
    expect(who(sent[0])[0]).toEqual([['a'], ['published 1']]);
  });

  it('a draft week is replaced at once, as before', async () => {
    await read();
    expect(puts.map((p) => [names(p), p.status])).toEqual([[['new text'], undefined]]);
    expect(said()).toBe(false);
  });

  it('a draft that somebody else published meanwhile: the new text is on this screen only, an edit too', async () => {
    elsewhere = true;
    await read();
    expect(said()).toBe(true);
    await press('edit');
    expect(week()).toBe('edited');
    expect(puts).toEqual([]);
    await press(t.saveChanges);
    expect(puts.map((p) => [names(p), p.status])).toEqual([[['edited'], undefined]]);
  });

  // On a Saturday the page opens on next week with the form open, and the same button is in it, under another name.
  it.each([
    ['a weekday', '2026-12-23T10:00:00Z', t.syncFromProgram],
    ['a Saturday', '2026-12-26T10:00:00Z', t.parseProgramAutomatically],
  ])('a week this page did not know of, published meanwhile: it is shown, and it is said that nothing was saved (%s)', async (_day, now, sync) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
    unknown = true;
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    await waitFor(() => expect(buttons(sync).length).toBeGreaterThan(0), { timeout: 20_000 });
    await settle();
    await press(sync);
    await waitFor(() => expect(body()).toContain(t.errors.weekSentMeanwhile), { timeout: 20_000 });
    expect(week()).toBe('theirs 1');
    expect([posts, puts.length]).toEqual([1, 0]);
  });

  it('a pasted text that could not be saved: it is said, and the form stays with the text', async () => {
    unknown = true; postAnswer = () => answer(500, { error: 'x' });
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    await paste();
    await waitFor(() => expect(body()).toContain(t.errors.failedToSaveDraft), { timeout: 20_000 });
    expect(posts).toBe(1);
    expect(text()?.value).toBe('my text');
  });

  it.each([
    ['saved', () => answer(201, { plan: { id: 'p', week_start_date: first, status: 'draft', created_at: '2026-12-01T00:00:00Z', parsed_workouts: packs('new text') } })],
    ['not saved', () => answer(500, { error: 'x' })],
  ])('a pasted text, and another week is on the screen when it was read (%s): that week and its edits stay its own', async (how, saved) => {
    let end: () => void = () => {};
    unknown = true; postAnswer = saved; reading = new Promise((ok) => { end = ok; });
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    await paste();
    fireEvent.click(document.querySelector(`button[aria-label="${t.nextWeek}"]`)!);
    await waitFor(() => expect(week()).toBe('other 1'), { timeout: 20_000 });
    end(); await settle();
    expect(postedTo).toEqual([first]);
    expect(week()).toBe('other 1');
    expect(body().includes(t.errors.weekMoved.split('{week}')[1])).toBe(how === 'not saved');
    await press('edit');
    expect(puts.map((p) => [p.plan_id, names(p)])).toEqual([['q', ['edited']]]);
  });

  it('leaving asks; "stay" stays', async () => {
    status = 'pushed';
    await read();
    fireEvent.click(document.querySelector(`button[aria-label="${t.nextWeek}"]`)!); await settle();
    await waitFor(() => expect(body()).toContain(t.leaveText), { timeout: 20_000 });
    await press(t.leaveTextNo);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(week()).toBe('new text');
  });

  it('another week is on the screen when it ends: that week is not touched, and it is said', async () => {
    let end: () => void = () => {};
    status = 'pushed'; reading = new Promise((ok) => { end = ok; });
    await open(); await askSync();
    fireEvent.click(document.querySelector(`button[aria-label="${t.nextWeek}"]`)!);
    await waitFor(() => expect(week()).toBe('other 1'), { timeout: 20_000 });
    end(); await settle();
    expect(week()).toBe('other 1');
    expect(body()).toContain(t.errors.weekMoved.split('{week}')[1]);
    expect(puts).toEqual([]);
  });
});
