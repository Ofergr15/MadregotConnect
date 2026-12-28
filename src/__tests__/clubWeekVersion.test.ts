import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { onMovedClock } from './helpers/moved-clock';
import { COACH_ID } from '@/lib/constants';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { GroupedWeeklyPlans, ParsedWorkout } from '@/lib/ai/types';
import { weekSender } from '@/lib/plans/week-sender';

/**
 * R125-03: a planner page left open wrote its old copy of the club's week over what another coach had saved since.
 * The club's week now has a weekVersion like a trainee's: GET, POST and PUT answer it, and a PUT that sends it back is
 * refused when a day changed since. A PUT without one works as it always did. Real routes and the page's own sender.
 */
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-10-11T06:00:00+03:00'));
afterAll(() => { vi.useRealTimers(); });
const WEEK = '2026-10-18';
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'me', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 'me' } }) }));
let db: ReturnType<typeof createMemoryDb>;
let leases: Set<string>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const plans = await import('@/app/api/plans/route');

const run = (dayOfWeek: number, name: string, m = 8000) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' }] }) as ParsedWorkout;
const packs = (...one: ParsedWorkout[]): GroupedWeeklyPlans => splitIntoGroups({ workouts: one } as never);
const call = async (method: 'GET' | 'POST' | 'PUT', arg: object) => {
  const url = method === 'GET' ? `?${new URLSearchParams(arg as Record<string, string>)}` : '';
  return plans[method](new Request(`http://x/api/plans${url}`, { method, ...(method === 'GET' ? {} : { body: JSON.stringify(arg) }) }) as never);
};
const put = async (parsed_workouts: object, weekVersion?: string) => { const r = await call('PUT', { plan_id: planId, parsed_workouts, ...(weekVersion === undefined ? {} : { weekVersion }) }); return { status: r.status, body: await r.json() }; };
const open = async () => (await (await call('GET', { coach_id: COACH_ID, week_start_date: WEEK })).json()).plans[0] as { id: string; weekVersion: string };
const names = (pack: 1 | 2 | 3 = 1) => (db.tables.weekly_plans[0].parsed_workouts[`group${pack}`].workouts as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`);
let planId: string;

beforeEach(async () => {
  leases = new Set();
  db = createMemoryDb({ schema: SCHEMA, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2026-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid() }) } });
  (db.client as unknown as { rpc: unknown }).rpc = async (fn: string, a: { p_name: string }) => {
    if (fn === 'cron_lock_release') return { data: leases.delete(a.p_name), error: null };
    if (leases.has(a.p_name)) return { data: false, error: null };
    leases.add(a.p_name);
    return { data: true, error: null };
  };
  const made = await (await call('POST', { coach_id: COACH_ID, week_start_date: WEEK, status: 'draft', parsed_workouts: packs(run(0, 'sun'), run(2, 'tue')) })).json();
  planId = made.plan.id;
  expect(made.plan.weekVersion).toBe((await open()).weekVersion);
});

describe('PUT /api/plans, the club\'s week', () => {
  it('nobody else touched it: saved, and each answer carries the version for the next save', async () => {
    const first = await put(packs(run(0, 'sun'), run(2, 'mine')), (await open()).weekVersion);
    expect(first.status).toBe(200);
    expect(first.body.plan.weekVersion).toBe((await open()).weekVersion);
    expect((await put(packs(run(0, 'again')), first.body.plan.weekVersion)).status).toBe(200);
    expect(names()).toEqual(['0 again']);
  });

  it('another coach saved since: 409 with the days, nobody\'s name, and theirs stays', async () => {
    const { weekVersion } = await open();
    await put(packs(run(0, 'sun'), run(2, 'theirs'), run(4, 'new')));
    const r = await put(packs(run(0, 'mine'), run(2, 'tue')), weekVersion);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'week_changed', days: [2, 4], weekVersion: (await open()).weekVersion });
    expect(r.body).not.toHaveProperty('trainees');
    expect(names()).toEqual(['0 sun', '2 theirs', '4 new']);
    expect(leases.size).toBe(0);
  });

  it.each([1, 2, 3] as const)('a change in pack %i alone is seen', async (n) => {
    const { weekVersion } = await open();
    const theirs = packs(run(0, 'sun'), run(2, 'tue'));
    theirs[`group${n}`].workouts[1].steps![0].durationValue = 9000;
    await put(theirs);
    expect((await put(packs(run(0, 'mine'), run(2, 'tue')), weekVersion)).body.days).toEqual([2]);
  });

  it('the same save sent again is not somebody else\'s; nor is a week stored as one list', async () => {
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [run(0, 'sun'), run(2, 'tue')] };
    const { weekVersion } = await open();
    expect((await put(packs(run(0, 'mine'), run(2, 'tue')), weekVersion)).status).toBe(200);
    expect((await put(packs(run(0, 'mine'), run(2, 'tue')), weekVersion)).status).toBe(200);
  });

  it('a save that sends none replaces the week, as before', async () => {
    await put(packs(run(0, 'theirs')));
    expect((await put(packs(run(2, 'old copy')))).status).toBe(200);
    expect(names()).toEqual(['2 old copy']);
  });

  describe('a save that sends none, and waited for somebody else\'s', () => {
    /** Somebody holds the week when this save asks for its turn; `what` is what they wrote before they let go. */
    const meanwhile = (what: () => void) => {
      const lease = `watch-send:club:week-${WEEK}`;
      leases.add(lease);
      const client = db.client as unknown as { rpc: (fn: string, a: { p_name: string }) => Promise<unknown> };
      const rpc = client.rpc;
      client.rpc = async (fn, a) => { const got = await rpc(fn, a); if (fn !== 'cron_lock_release' && leases.delete(lease)) what(); return got; };
    };
    const row = () => db.tables.weekly_plans[0];
    const waited = async (more: object = {}) => (await onMovedClock(async () => {
      const r = await call('PUT', { plan_id: planId, parsed_workouts: packs(run(0, 'mine'), run(2, 'tue')), ...more });
      return { status: r.status, body: await r.json() };
    })).value;

    it('a day they wrote stays: 409 with the day, and the next save goes', async () => {
      meanwhile(() => { row().parsed_workouts = packs(run(0, 'sun'), run(2, 'theirs')); });
      const r = await waited();
      expect([r.status, r.body.code, r.body.days]).toEqual([409, 'week_changed', [2]]);
      expect(names()).toEqual(['0 sun', '2 theirs']);
      expect((await waited()).status).toBe(200);
      expect(names()).toEqual(['0 mine', '2 tue']);
    });

    it('boards that went out stay', async () => {
      meanwhile(() => { const w = structuredClone(row().parsed_workouts); w.group1.workouts[1].clipboardImageUrl = 'https://x/board.png'; row().parsed_workouts = w; row().status = 'pushed'; });
      const r = await waited();
      expect([r.status, r.body.code, r.body.days]).toEqual([409, 'week_changed', [2]]);
      expect(row().parsed_workouts.group1.workouts[1].clipboardImageUrl).toBe('https://x/board.png');
    });

    it('a new text for the draft, published meanwhile: still week_sent, with the week', async () => {
      meanwhile(() => { row().parsed_workouts = packs(run(0, 'theirs')); row().status = 'pushed'; });
      const r = await waited({ onlyWhileDraft: true });
      expect([r.status, r.body.code, r.body.plan.id]).toEqual([409, 'week_sent', planId]);
      expect(names()).toEqual(['0 theirs']);
    });

    it('a mark they put is kept, not the one from before', async () => {
      const mark = (important: boolean) => { const w = structuredClone(row().parsed_workouts); for (const g of [1, 2, 3]) w[`group${g}`].workouts[1].important = important; row().parsed_workouts = w; };
      mark(true);
      meanwhile(() => mark(false));
      expect((await waited()).status).toBe(200);
      expect(row().parsed_workouts.group1.workouts.map((w: ParsedWorkout) => [w.name, w.important])).toEqual([['mine', undefined], ['tue', false]]);
    });

    it('nothing changed, or they wrote the very same: saved', async () => {
      meanwhile(() => {});
      expect((await waited()).status).toBe(200);
      meanwhile(() => { row().parsed_workouts = structuredClone(row().parsed_workouts); });
      expect((await waited()).status).toBe(200);
    });

    it('the week can\'t be read again: an error, nothing written', async () => {
      const from = db.client.from.bind(db.client);
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      meanwhile(() => { db.client.from = ((t: string) => { if (t === 'weekly_plans') throw new Error('down'); return from(t as never); }) as never; });
      expect((await waited()).status).toBe(500);
      said.mockRestore();
      expect(names()).toEqual(['0 sun', '2 tue']);
    });
  });

  it('saved by somebody else at this very moment: busy, nothing written', async () => {
    leases.add(`watch-send:club:week-${WEEK}`);
    const { weekVersion } = await open();
    const { value: r, ms } = await onMovedClock(() => put(packs(run(0, 'mine')), weekVersion));
    expect(ms).toBe(5000); // the other save was waited for this long first (lib/plans/week-guard.ts)
    expect([r.status, r.body.code]).toEqual([409, 'week_busy']);
    expect(names()).toEqual(['0 sun', '2 tue']);
  });
});

describe('the page\'s saves (lib/plans/week-sender)', () => {
  let lose: number[], sent: number;
  beforeEach(() => {
    lose = []; sent = 0;
    vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => {
      const r = await call('PUT', JSON.parse(init.body));
      if (lose.includes(sent++)) throw new TypeError('Failed to fetch'); // stored, and the answer never came
      return r;
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const page = async () => { const s = weekSender(); s.saw([await open()]); return (w: object, o?: { replace?: boolean }) => s.send({ method: 'PUT', body: JSON.stringify({ plan_id: planId, parsed_workouts: w }) }, o); };

  it('quick edits one after another, none waiting for the one before, are never refused', async () => {
    const save = await page();
    const all = await Promise.all([1, 2, 3, 4].map((n) => save(packs(run(0, `edit ${n}`), run(2, `edit ${n}`)))));
    expect(all.map((r) => [r.res.status, r.stopped])).toEqual(Array(4).fill([200, undefined]));
    expect(names()).toEqual(['0 edit 4', '2 edit 4']);
  });

  it('somebody else in between stops this one and the ones after it', async () => {
    const save = await page();
    await save(packs(run(0, 'mine'), run(2, 'tue')));
    await put(packs(run(0, 'theirs'), run(2, 'tue')));
    for (const n of [1, 2]) expect((await save(packs(run(0, `mine ${n}`), run(2, 'tue')))).stopped).toEqual({ why: 'changed', planId, days: [0] });
    expect(names()).toEqual(['0 theirs', '2 tue']);
    // The coach was asked and said to replace it: goes, and the next edit is made on that.
    expect((await save(packs(run(0, 'program')), { replace: true })).res.status).toBe(200);
    expect((await save(packs(run(0, 'after')))).res.status).toBe(200);
  });

  it('a save that was stored but whose answer was lost does not stand in the way of the next edit of that day', async () => {
    const save = await page();
    lose = [0];
    await expect(save(packs(run(0, 'one'), run(2, 'tue')))).rejects.toThrow();
    const r = await save(packs(run(0, 'two'), run(2, 'tue')));
    expect([r.res.status, r.stopped]).toEqual([200, undefined]);
    expect(names()).toEqual(['0 two', '2 tue']);
  });

  it('an answer that arrived without its body is a lost one too, and never lets the next save go unchecked', async () => {
    const save = await page();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (u: string, i: RequestInit) => { await real(u, i); return new Response('', { status: 200 }); });
    await save(packs(run(0, 'one'), run(2, 'tue')));
    vi.stubGlobal('fetch', real);
    await put(packs(run(0, 'one'), run(2, 'theirs')));
    expect((await save(packs(run(0, 'two'), run(2, 'tue')))).stopped).toMatchObject({ why: 'changed' });
    expect(names()).toEqual(['0 one', '2 theirs']);
  });

  it('asking about a lost draft save does not take back a week that was published since', async () => {
    lose = [0];
    const s = weekSender(); s.saw([await open()]);
    const send = (w: object, status?: string) => s.send({ method: 'PUT', body: JSON.stringify({ plan_id: planId, parsed_workouts: w, status }) });
    await expect(send(packs(run(0, 'one'), run(2, 'tue')), 'draft')).rejects.toThrow();
    db.tables.weekly_plans[0].status = 'pushed';
    expect((await send(packs(run(0, 'two'), run(2, 'tue')))).res.status).toBe(200);
    expect(db.tables.weekly_plans[0].status).toBe('pushed');
  });

  it('and somebody else\'s change after a lost one is still theirs', async () => {
    const save = await page();
    lose = [0];
    await expect(save(packs(run(0, 'one'), run(2, 'tue')))).rejects.toThrow();
    await put(packs(run(0, 'theirs'), run(2, 'tue')));
    expect((await save(packs(run(0, 'two'), run(2, 'tue')))).stopped).toMatchObject({ why: 'changed', days: [0] });
    expect(names()).toEqual(['0 theirs', '2 tue']);
  });

  describe('a file read over the draft, whose answer was lost', () => {
    const lost = async () => {
      lose = [0];
      const s = weekSender(); s.saw([await open()]);
      const send = (w: object, more: object = {}, o?: { replace?: boolean }) => s.send({ method: 'PUT', body: JSON.stringify({ plan_id: planId, parsed_workouts: w, ...more }) }, o);
      await expect(send(packs(run(0, 'file'), run(2, 'tue')), { onlyWhileDraft: true }, { replace: true })).rejects.toThrow();
      return send;
    };
    it('nobody else touched it: the next edit is saved, also when it was published since', async () => {
      const send = await lost();
      db.tables.weekly_plans[0].status = 'pushed';
      expect((await send(packs(run(0, 'edit'), run(2, 'tue')))).res.status).toBe(200);
      expect(names()).toEqual(['0 edit', '2 tue']);
    });
    it('another coach changed a day since: theirs stays, and it is said', async () => {
      const send = await lost();
      await put(packs(run(0, 'file'), run(2, 'theirs')));
      expect((await send(packs(run(0, 'edit'), run(2, 'tue')))).stopped).toMatchObject({ why: 'changed' });
      expect(names()).toEqual(['0 file', '2 theirs']);
    });
  });
});

it('onlyWhileDraft made on an old copy: the week is checked before anything is written', async () => {
  const { weekVersion } = await open();
  await put(packs(run(0, 'theirs'), run(2, 'tue')));
  const send = async (v: string) => { const r = await call('PUT', { plan_id: planId, parsed_workouts: packs(run(0, 'mine'), run(2, 'tue')), onlyWhileDraft: true, weekVersion: v }); return [r.status, (await r.json()).code]; };
  expect(await send(weekVersion)).toEqual([409, 'week_changed']);
  expect(names()).toEqual(['0 theirs', '2 tue']);
  expect(await send((await open()).weekVersion)).toEqual([200, undefined]);
  db.tables.weekly_plans[0].status = 'pushed';
  expect(await send((await open()).weekVersion)).toEqual([409, 'week_sent']);
});
