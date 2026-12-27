// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** The week table says which draft its save was made on, and a refused save (409 draft_changed) keeps what was typed and asks. Synthetic data. */

let search = 'week=2026-12-20';
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }), useSearchParams: () => new URLSearchParams(search) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({ data: undefined, mutate: async () => {} }) }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const w = he.webAdmin.week;
const run = (name: string) => ({ dayOfWeek: 0, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] });
type Draft = { id: string | null; version: number; state: string; publish_at: null; draftVersion?: string | null; body: { workouts: ReturnType<typeof run>[] } };
let n: number, draft: Draft | null, agree: boolean, getFails: boolean;
/** Runs as a PUT arrives: a save that lands just before it. */
let before: (() => void) | null;
let puts: Array<{ draftVersion?: string; publishedId?: string; body: Draft['body'] }>;
let posts: Array<{ mode?: string; draftVersion?: string; publishedId?: string }>;
let features: Record<string, boolean>;
/** The publishing hour is over; `onLate` runs while that is being answered. */
let hourOver: boolean, onLate: (() => void) | null;
/** Runs while the week is being read. */
let onGet: (() => void) | null;
let published: number;
let out: Draft | null;

/** A save, from here or elsewhere: a new version each time, as on the server. */
const standing = (...names: string[]) => { n += 1; draft = { id: 'd1', version: 1, state: 'draft', publish_at: null, draftVersion: `d1.${n}`, body: { workouts: names.map(run) } }; };

beforeEach(() => {
  resetFeatureCache(); push.mockReset(); n = 0; draft = null; agree = true; getFails = false; before = null; puts = []; published = 0; out = null; posts = []; onGet = null; features = {}; hourOver = false; onLate = null; search = 'week=2026-12-20';
  window.confirm = vi.fn(() => agree);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/features/me') return Response.json({ features });
    if (url === '/api/plans/sync-from-program') return Response.json({ error: 'No training program', code: 'no_program' }, { status: 404 });
    if (url.startsWith('/api/plans?')) return Response.json({ plans: [] });
    if (url.endsWith('/unpublish')) { before?.(); out = null; return Response.json({}); }
    if (url.endsWith('/lock')) return Response.json({});
    if (url.endsWith('/publish') || url.endsWith('/copy-last')) {
      const asked = JSON.parse(String(init?.body));
      posts.push(asked);
      before?.();
      if (asked.draftVersion !== undefined && asked.draftVersion !== (draft?.draftVersion ?? 'none')) return Response.json({ error: 'server words', code: 'draft_changed' }, { status: 409 });
      if (url.endsWith('/publish') && out && asked.publishedId !== undefined && asked.publishedId !== out.id) return Response.json({ error: 'server words', code: 'draft_changed' }, { status: 409 });
      if (url.endsWith('/copy-last')) { standing('last week'); return Response.json({ draft }); }
      if (asked.mode === 'scheduled' && hourOver) { onLate?.(); return Response.json({ code: 'schedule_passed', error: 'x', publishAt: '2026-12-20T05:00:00Z' }, { status: 409 }); }
      if (asked.mode === 'scheduled') { published += 1; draft = { ...draft!, state: 'scheduled' }; return Response.json({ scheduled: true, publishAt: '2026-12-26T18:00:00Z' }); }
      published += 1; out = { ...draft!, state: 'published' }; draft = null;
      return Response.json({ published: true });
    }
    if (init?.method === 'PUT') {
      const sent = JSON.parse(String(init.body));
      puts.push(sent);
      before?.();
      if (sent.draftVersion !== undefined && sent.draftVersion !== (draft?.draftVersion ?? 'none')) return Response.json({ error: 'server words', code: 'draft_changed' }, { status: 409 });
      standing(...sent.body.workouts.map((x: { name: string }) => x.name));
      return Response.json({ draft });
    }
    if (getFails) return Response.json({}, { status: 500 });
    onGet?.();
    return Response.json({ week: '2026-12-20', draft, published: out, push: null, audience: null });
  }));
});
afterEach(async () => { cleanup(); await new Promise((r) => setTimeout(r, 0)); vi.unstubAllGlobals(); }); // the lock is given back on leave

const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const open = async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>);
  await screen.findByRole('button', { name: w.save });
  await settle();
};
const names = () => screen.queryAllByLabelText(w.cols.name).map((i) => (i as HTMLInputElement).value);
const type = (name: string) => fireEvent.change(screen.getAllByLabelText(w.cols.name)[0], { target: { value: name } });
const click = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const sent = () => puts.map((p) => p.draftVersion);
const stands = () => draft?.body.workouts.map((x) => x.name);

describe('which draft a save was made on', () => {
  it("'none' on a week with no draft, then the version of every answer", async () => {
    await open();
    await click(w.addSession); type('one');
    fireEvent.change(screen.getAllByLabelText(w.cols.duration)[0], { target: { value: '8 km' } });
    await click(w.save);
    type('two');
    await click(w.save);
    expect(sent()).toEqual(['none', 'd1.1']);
    expect([stands(), names()]).toEqual([['two'], ['two']]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it("a week that was only prepared, not stored, is 'none' too; a stored draft with no version sends none", async () => {
    standing('seed'); draft = { ...draft!, id: null, draftVersion: null };
    await open();
    type('mine'); await click(w.save);
    expect(sent()).toEqual(['none']);
    cleanup();
    draft = { ...draft!, draftVersion: undefined };
    await open();
    type('again'); await click(w.save);
    expect(puts[1]).not.toHaveProperty('draftVersion');
  });
});

describe('one save at a time', () => {
  it('two clicks at once are one save, and the next is made on its answer', async () => {
    standing('first');
    await open();
    type('mine');
    const button = screen.getByRole('button', { name: w.save });
    act(() => { button.click(); button.click(); });
    await settle();
    type('next'); await click(w.save);
    expect([sent(), stands()]).toEqual([['d1.1', 'd1.2'], ['next']]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('typed while a save is on its way: it stays, not saved, and goes with the next one; a publish that waited stops', async () => {
    standing('first');
    await open();
    type('mine');
    before = () => { before = null; type('mine, more'); };
    await click(w.publishScheduled);
    expect([names(), stands(), published]).toEqual([['mine, more'], ['mine'], 0]);
    expect(screen.getByText(w.unsaved)).toBeTruthy();
    await click(w.save);
    expect([sent(), stands()]).toEqual([['d1.1', 'd1.2'], ['mine, more']]);
  });
  it('says which published week it was made beside', async () => {
    out = { id: 'p1', version: 1, state: 'published', publish_at: null, body: { workouts: [run('out')] } };
    await open();
    type('mine'); await click(w.save);
    expect(puts[0]).toMatchObject({ draftVersion: 'none', publishedId: 'p1' });
  });
});

describe('saved somewhere else since', () => {
  const refused = async () => {
    standing('first');
    await open();
    type('mine');
    standing('theirs');
    await click(w.save);
  };
  it('says so, keeps what was typed, and sends nothing more by itself', async () => {
    await refused();
    expect(screen.getByRole('alert').textContent).toContain(w.conflict.text);
    expect(screen.queryByText('server words')).toBeNull();
    expect([names(), stands(), puts.length]).toEqual([['mine'], ['theirs'], 1]);
    type('mine, more'); // typing goes on, and the choice stays
    await click(w.save); // the plain save is refused again: never a silent overwrite
    expect([names(), stands(), sent()]).toEqual([['mine, more'], ['theirs'], ['d1.1', 'd1.1']]);
    expect(screen.getByRole('alert')).toBeTruthy();
  });
  it('load the new version: asks first; a no changes nothing', async () => {
    await refused();
    agree = false;
    await click(w.conflict.load);
    expect(window.confirm).toHaveBeenCalledWith(w.conflict.loadConfirm);
    expect(names()).toEqual(['mine']);
    agree = true;
    await click(w.conflict.load);
    expect(names()).toEqual(['theirs']);
    expect(screen.queryByRole('alert')).toBeNull();
    type('on theirs'); await click(w.save);
    expect([sent()[1], stands()]).toEqual(['d1.2', ['on theirs']]);
  });
  it('save anyway: reads the new version and sends once with it', async () => {
    await refused();
    await click(w.conflict.keep);
    expect([sent(), stands(), names()]).toEqual([['d1.1', 'd1.2'], ['mine'], ['mine']]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(w.saved)).toBeTruthy();
  });
  it('save anyway, and saved elsewhere once more: said, one send for one click', async () => {
    await refused();
    before = () => standing('theirs again');
    await click(w.conflict.keep);
    expect([puts.length, stands(), names()]).toEqual([2, ['theirs again'], ['mine']]);
    expect(screen.getByText(w.conflict.again)).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
  });
  it.each([['load', w.conflict.load], ['keep', w.conflict.keep]])('the new version can not be read (%s): the table and the choice stay, nothing is sent', async (_n, button) => {
    standing('first');
    await open();
    type('mine');
    standing('theirs'); getFails = true;
    await click(w.save);
    await click(button);
    expect([names(), puts.length]).toEqual([['mine'], 1]);
    expect(screen.getByText(w.source.weekNotRead)).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
  });
  it('a publish that saves first stops there', async () => {
    standing('first');
    await open();
    type('mine');
    standing('theirs');
    await click(w.publishScheduled);
    expect([published, stands(), names()]).toEqual([0, ['theirs'], ['mine']]);
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

describe('a second tab', () => {
  const back = async () => { document.dispatchEvent(new Event('visibilitychange')); await settle(); };
  it('come back to with nothing typed, it shows what was saved in the first', async () => {
    standing('first');
    await open();
    standing('from the other tab');
    await back();
    await waitFor(() => expect(names()).toEqual(['from the other tab']));
    type('next'); await click(w.save);
    expect([sent(), stands()]).toEqual([['d1.2'], ['next']]);
  });
  it('with something typed, it keeps it', async () => {
    standing('first');
    await open();
    type('mine');
    standing('from the other tab');
    await back();
    expect(names()).toEqual(['mine']);
  });
});

describe('publish says which draft it was looking at', () => {
  const asked = () => (window.confirm as ReturnType<typeof vi.fn>).mock.calls.length;
  const stale = async () => { standing('first'); await open(); standing('theirs', 'theirs too'); };
  it('the draft on the screen goes out', async () => {
    standing('first');
    await open();
    await click(w.publishNow);
    expect([posts, published]).toEqual([[{ mode: 'now', draftVersion: 'd1.1', publishedId: 'none' }], 1]);
  });
  it('with something typed: the save it just made', async () => {
    standing('first');
    await open();
    type('mine'); await click(w.publishNow);
    expect([sent(), posts[0].draftVersion, out?.body.workouts[0].name]).toEqual([['d1.1'], 'd1.2', 'mine']);
  });
  it('saved elsewhere right after that save: it does not go out', async () => {
    standing('first');
    await open();
    type('mine');
    before = () => { if (posts.length) { before = null; standing('theirs'); } };
    await click(w.publishNow);
    expect([published, stands()]).toEqual([0, ['theirs']]);
    expect(screen.getByRole('alert').textContent).toContain(w.conflict.textPublish);
  });
  it.each([['now', w.publishNow], ['scheduled', w.publishScheduled]])('%s, from a stale page: nothing goes out; anyway shows the new week first, then asks', async (mode, button) => {
    await stale();
    await click(button);
    expect(published).toBe(0);
    expect(screen.getByRole('alert').textContent).toContain(w.conflict.textPublish);
    await click(w.conflict.publishAnyway);
    expect([published, posts.length, names()]).toEqual([0, 1, ['theirs', 'theirs too']]);
    const text = screen.getByRole('alert').textContent!;
    for (const word of [mode === 'now' ? w.conflict.goesNow : w.conflict.goesTimed, 'theirs', 'theirs too']) expect(text).toContain(word);
    const before = asked();
    await click(w.conflict.publishThis);
    expect(asked() - before).toBe(mode === 'now' ? 1 : 0); // the usual question, with how many it reaches
    expect([published, posts[1]]).toEqual([1, { mode, ...(mode === 'scheduled' ? { now: false } : {}), draftVersion: 'd1.2', publishedId: 'none' }]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('"not now", or a change in the table: nothing goes out and the question is gone', async () => {
    await stale();
    await click(w.publishNow); await click(w.conflict.publishAnyway); await click(w.conflict.notNow);
    expect(screen.queryByRole('alert')).toBeNull();
    standing('newer'); await click(w.publishNow); await click(w.conflict.publishAnyway);
    type('mine');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(published).toBe(0);
  });
  it('saved once more while it is asked: refused again, and shown again', async () => {
    await stale();
    await click(w.publishNow); await click(w.conflict.publishAnyway);
    standing('third');
    await click(w.conflict.publishThis);
    expect([published, posts.length]).toEqual([0, 2]);
    await click(w.conflict.publishAnyway);
    expect(names()).toEqual(['third']);
  });
  it('typed after the refusal: asked before it goes; a no keeps it', async () => {
    await stale();
    await click(w.publishNow);
    type('mine'); agree = false;
    await click(w.conflict.publishAnyway);
    expect(window.confirm).toHaveBeenLastCalledWith(w.conflict.loadConfirm);
    expect([names(), published]).toEqual([['mine'], 0]);
  });
  it('the draft is gone by now: said, nothing is sent', async () => {
    await stale();
    await click(w.publishNow);
    draft = null;
    await click(w.conflict.publishAnyway);
    expect(screen.getByText(w.conflict.noDraft)).toBeTruthy();
    expect(posts).toHaveLength(1);
  });
  it('a week that was only prepared: nothing to publish; one that was stored meanwhile is not sent unseen', async () => {
    standing('seed'); draft = { ...draft!, id: null, draftVersion: null };
    await open();
    await click(w.publishNow);
    expect(screen.getByText(w.conflict.noDraft)).toBeTruthy();
    standing('theirs');
    await click(w.publishNow);
    expect(screen.getByRole('alert').textContent).toContain(w.conflict.textPublish);
    expect(posts).toEqual([]);
  });
});

describe('copy last week says what it was looking at', () => {
  it('goes over the draft on the screen', async () => {
    standing('first');
    await open();
    await click(w.copyLast);
    expect([posts, names()]).toEqual([[{ draftVersion: 'd1.1', publishedId: 'none' }], ['last week']]);
  });
  it('from a stale page: refused, what is in the table stays; anyway is one more send, on the new version', async () => {
    standing('first');
    await open();
    type('mine'); standing('theirs');
    await click(w.copyLast);
    expect(screen.getByRole('alert').textContent).toContain(w.conflict.textCopy);
    expect([names(), stands()]).toEqual([['mine'], ['theirs']]);
    await click(w.conflict.copyAnyway);
    expect([posts.map((p) => p.draftVersion), names()]).toEqual([['d1.1', 'd1.2'], ['last week']]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('load the new version with nothing typed: no question', async () => {
    standing('first');
    await open();
    standing('theirs');
    await click(w.copyLast);
    const n0 = (window.confirm as ReturnType<typeof vi.fn>).mock.calls.length;
    await click(w.conflict.load);
    expect([names(), (window.confirm as ReturnType<typeof vi.fn>).mock.calls.length]).toEqual([['theirs'], n0]);
  });
});

describe('typed while an answer is awaited: it stays, as not saved', () => {
  /** Types once, in the next read of the week. */
  const typeInGet = (name: string) => { onGet = () => { onGet = null; type(name); }; };
  const kept = (name: string) => { expect(names()).toEqual([name]); expect(screen.getByText(w.unsaved)).toBeTruthy(); };
  const start = async () => { standing('first'); await open(); };

  it('in the read of "save anyway"', async () => {
    await start();
    type('mine'); standing('theirs'); getFails = true;
    await click(w.save); // the week could not be read at the refusal, so "anyway" reads it
    getFails = false; typeInGet('mine, more');
    await click(w.conflict.keep);
    kept('mine, more');
    expect([stands(), puts.length]).toEqual([['theirs'], 1]); // read, and nothing is written on this tap
    await click(w.conflict.keep);
    expect([stands(), screen.queryByRole('alert')]).toEqual([['mine, more'], null]);
  });
  it.each([['now', w.publishNow], ['scheduled', w.publishScheduled]])('in the read after a publish (%s)', async (_n, button) => {
    await start();
    typeInGet('more');
    await click(button);
    kept('more');
    expect(published).toBe(1);
    await click(w.save); // made beside what just went out: no question
    expect([stands(), puts[0].draftVersion, screen.queryByRole('alert')]).toEqual([['more'], button === w.publishNow ? 'none' : 'd1.1', null]);
  });
  it('in the read after a copy: said, and a save asks before it goes over the copy', async () => {
    await start();
    typeInGet('more');
    await click(w.copyLast);
    kept('more');
    expect(screen.getByText(w.copiedTyped)).toBeTruthy();
    await click(w.save);
    expect([stands(), names()]).toEqual([['last week'], ['more']]);
    expect(screen.getByRole('alert')).toBeTruthy();
  });
  it('in the read of "load the new version"', async () => {
    await start();
    standing('theirs');
    await click(w.copyLast);
    typeInGet('mine');
    await click(w.conflict.load);
    kept('mine');
    expect(screen.getByRole('alert')).toBeTruthy();
  });
  it('in the read after the week was taken down', async () => {
    features = { web_plan_table: true };
    out = { id: 'p1', version: 1, state: 'published', publish_at: null, body: { workouts: [run('out')] } };
    await open();
    typeInGet('more');
    await click(w.takeDown);
    kept('more');
    const n0 = (window.confirm as ReturnType<typeof vi.fn>).mock.calls.length;
    await click(w.save);
    expect([stands(), puts[0], (window.confirm as ReturnType<typeof vi.fn>).mock.calls.length]).toEqual([['more'], expect.objectContaining({ draftVersion: 'none', publishedId: 'none' }), n0]);
  });
});

describe('"anyway" goes over the version of the refusal only', () => {
  it.each([['save', w.save, w.conflict.keep], ['copy', w.copyLast, w.conflict.copyAnyway]])('%s: another save before the tap is refused again', async (_n, button, anyway) => {
    standing('first');
    await open();
    type('mine'); standing('theirs');
    await click(button);
    standing('a third');
    await click(anyway);
    expect([stands(), names()]).toEqual([['a third'], ['mine']]);
    expect(screen.getByText(w.conflict.again)).toBeTruthy();
    await click(anyway);
    expect(stands()).toEqual([button === w.save ? 'mine' : 'last week']);
  });
  it('a file that was agreed to and not read leaves the week as it was seen', async () => {
    features = { web_plan_table: true };
    standing('first');
    await open();
    type('mine'); standing('theirs');
    await click(w.source.program); // yes to the question, and there is no file
    expect(names()).toEqual(['mine']);
    await click(w.save);
    expect([stands(), sent()]).toEqual([['theirs'], ['d1.1']]);
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

describe('to be scheduled, and its hour is over', () => {
  const late = async (meanwhile?: string) => {
    standing('first');
    await open();
    hourOver = true;
    if (meanwhile) onLate = () => type(meanwhile);
    type('mine');
    await click(w.publishScheduled);
  };
  it('a yes: one save, and that save goes out now', async () => {
    await late();
    expect([sent(), posts]).toEqual([['d1.1'], [{ mode: 'scheduled', now: false, draftVersion: 'd1.2', publishedId: 'none' }, { mode: 'now', draftVersion: 'd1.2', publishedId: 'none' }]]);
    expect([published, out?.body.workouts[0].name, puts.length]).toEqual([1, 'mine', 1]);
  });
  it('typed while the first was answered: it stays, not saved, and does not go out', async () => {
    await late('mine, more');
    expect([published, out?.body.workouts[0].name, puts.length, posts[1].draftVersion]).toEqual([1, 'mine', 1, 'd1.2']);
    expect(names()).toEqual(['mine, more']);
    expect(screen.getByText(w.unsaved)).toBeTruthy();
  });
  it('saved elsewhere before the yes: it does not go out', async () => {
    standing('first');
    await open();
    hourOver = true;
    onLate = () => standing('theirs');
    await click(w.publishScheduled);
    expect([published, posts.length]).toEqual([0, 2]);
    expect(screen.getByRole('alert').textContent).toContain(w.conflict.textPublish);
  });
  it('a no: saved, and nothing goes out', async () => {
    agree = false;
    await late();
    expect([published, posts.length, puts.length]).toEqual([0, 1, 1]);
  });
});

it('"copy anyway" with something typed asks first; a no keeps it', async () => {
  standing('first');
  await open();
  standing('theirs');
  await click(w.copyLast);
  type('mine'); agree = false;
  await click(w.conflict.copyAnyway);
  expect(window.confirm).toHaveBeenLastCalledWith(w.copyConfirm);
  expect([names(), stands(), posts.length]).toEqual([['mine'], ['theirs'], 1]);
});

it('a late answer of another week is not shown in the week that is open', async () => {
  const plain = globalThis.fetch;
  let answer: (r: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (url.endsWith('/weeks/2026-12-20') ? new Promise<Response>((r) => { answer = r; }) : plain(url, init))));
  const page = () => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>;
  standing('this week');
  const { rerender } = render(page());
  await settle();
  search = 'week=2026-12-27';
  rerender(page());
  await settle();
  expect(names()).toEqual(['this week']);
  await act(async () => { answer(Response.json({ week: '2026-12-20', draft: { ...draft!, body: { workouts: [run('last week')] } }, published: null, push: null })); });
  await settle();
  expect(names()).toEqual(['this week']);
});

it.each([['publish', w.publishNow], ['take down', w.takeDown]])('another week opened while the week is read again after %s: nothing is said or changed there', async (_n, button) => {
  features = { web_plan_table: true };
  if (button === w.takeDown) out = { id: 'p1', version: 1, state: 'published', publish_at: null, body: { workouts: [run('this week')] } };
  else standing('this week');
  const page = () => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>;
  const { rerender } = render(page());
  await settle();
  const plain = globalThis.fetch;
  let answer: (r: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (url.endsWith('/weeks/2026-12-20') ? new Promise<Response>((r) => { answer = r; }) : plain(url, init))));
  await click(button);
  search = 'week=2026-12-27';
  out = null; standing('next week');
  rerender(page());
  await settle();
  await act(async () => { answer(Response.json({ week: '2026-12-20', draft: null, published: null, push: null })); });
  await settle();
  expect(names()).toEqual(['next week']);
  for (const said of [w.publishedOk, w.takenDown, w.takenDownRows]) expect(screen.queryByText(said)).toBeNull();
});

describe('the week could not be read at the refusal', () => {
  it.each([['save', w.save, w.conflict.keep, 'mine'], ['copy', w.copyLast, w.conflict.copyAnyway, 'last week']])('%s: said; "anyway" reads it first, and only the next tap writes, on what was read', async (_n: string, button: string, anyway: string, written: string) => {
    standing('first');
    await open();
    type('mine'); standing('theirs'); getFails = true;
    await click(button);
    expect(screen.getByText(w.source.weekNotRead)).toBeTruthy();
    getFails = false; standing('a third');
    await click(anyway);
    expect([stands(), names()]).toEqual([['a third'], ['mine']]);
    expect(screen.getByText(w.conflict.readNow)).toBeTruthy();
    standing('a fourth'); // saved after it was read: refused again
    await click(anyway);
    expect(stands()).toEqual(['a fourth']);
    await click(anyway);
    expect(stands()).toEqual([written]);
  });
});

it('a newer week is out beside the same draft: a publish stops, shows, and goes out only after a yes', async () => {
  const published1: Draft = { id: 'p1', version: 1, state: 'published', publish_at: null, body: { workouts: [run('out')] } };
  standing('mine'); out = published1;
  await open();
  out = { ...published1, id: 'p2', body: { workouts: [run('newer')] } };
  await click(w.publishNow);
  expect(published).toBe(0);
  expect(screen.getByRole('alert').textContent).toContain(w.conflict.textPublish);
  await click(w.conflict.publishAnyway);
  await click(w.conflict.publishThis);
  expect([published, posts.map((p) => p.publishedId)]).toEqual([1, ['p1', 'p2']]);
});

describe('leaving with something not saved', () => {
  const closes = (): boolean => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return !e.defaultPrevented; };
  it('closing the tab is asked about while something is not saved, and only then', async () => {
    standing('first');
    await open();
    expect(closes()).toBe(true);
    type('mine');
    expect(closes()).toBe(false);
    await click(w.save);
    expect(closes()).toBe(true);
  });
  it.each([['staying keeps it', w.leaveNo, 0], ['leaving goes', w.leaveYes, 1]])('another week: asked; %s', async (_n: string, choice: string, goes: number) => {
    standing('first');
    await open();
    type('mine');
    await click(w.next);
    expect(push).not.toHaveBeenCalled();
    await screen.findByText(w.leaveText); // the sheet is loaded when it is first opened
    await click(choice);
    expect(push).toHaveBeenCalledTimes(goes);
    if (goes) expect(push).toHaveBeenCalledWith(expect.stringContaining('week=2026-12-27'));
    expect(names()).toEqual(['mine']);
  });
  it('a link to another page: asked once, and it goes there after a yes', async () => {
    features = { web_plan_table: true };
    standing('first');
    await open();
    type('mine');
    fireEvent.click(screen.getByText(w.oldEditor));
    await screen.findByText(w.leaveText);
    expect([push.mock.calls.length, (window.confirm as ReturnType<typeof vi.fn>).mock.calls.length]).toEqual([0, 0]);
    await click(w.leaveYes);
    expect(push.mock.calls).toEqual([[expect.stringContaining('/dashboard/plan/new')]]);
  });
  it('nothing typed: another week opens at once', async () => {
    standing('first');
    await open();
    await click(w.next);
    expect(push).toHaveBeenCalledTimes(1);
  });
});
