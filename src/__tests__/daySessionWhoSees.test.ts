import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/** R2-09: a one-day session is announced only to who can see it. The real rules over an in-memory database; synthetic people. */

const DATE = '2026-12-23', WEEK = '2026-12-20'; // a Wednesday
let down: string | null = null;
let mem: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: (o?: { timeoutMs?: number }) => { limit = o?.timeoutMs ?? 30_000; return mem.client; } }));
/** The timeout of the client made last. */
let limit = 0;
const subs = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => []));
vi.mock('@/lib/push', () => ({ localesForAthletes: vi.fn(), subscriptionsForAthletes: subs }));
const youth = vi.hoisted(() => ({ ids: new Set<string>(), failed: false }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => youth }));
let apart = false;
vi.mock('@/lib/features/club-switch', async (orig) => ({ ...(await orig<object>()), clubSwitchOn: async (k: string) => k === 'academy_online_apart' && apart }));
const { claimNotify, daySessionDevices, daySessionRecipients } = await import('@/lib/day-session/server');
const { whoOfTheseSees } = await import('@/lib/day-session/who-sees');

const person = (id: string, over: Record<string, unknown> = {}) => mem.tables.athletes.push({
  id, name: id, email: `${id}@example.test`, role: 'runner', extra_roles: [], is_super_user: false, status: 'active', approved: true,
  is_academy: false, is_youth: false, group_id: 'g1', coach_id: COACH_ID, ...over,
});
const week = (athlete_id: string | null, day: number, over: Record<string, unknown> = {}, blob: Record<string, unknown> = {}) => mem.tables.weekly_plans.push({
  id: `p${mem.tables.weekly_plans.length}`, coach_id: COACH_ID, athlete_id, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T00:00:00Z',
  parsed_workouts: { workouts: [{ dayOfWeek: day, name: 'x', steps: [] }], ...blob }, ...over,
});
const told = async () => (await daySessionRecipients('coach', DATE, true)).sort();

beforeEach(() => {
  down = null; apart = false; youth.ids = new Set(); youth.failed = false;
  mem = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'role', 'extra_roles', 'is_super_user', 'status', 'approved', 'is_academy', 'is_youth', 'group_id', 'coach_id', 'academy_track'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
    },
    fail: (q) => (down && `${q.table}:${q.columns ?? ''}`.includes(down) ? { code: '57014', message: 'timeout' } : null),
  });
  person('coach', { role: 'coach' });
  person('runner');
});

describe('who hears about a one-day session', () => {
  it('the club, and nobody who has no club week, is waiting, or was removed', async () => {
    person('no-pack-yet', { group_id: null });
    person('academy-and-club', { is_academy: true });
    person('academy-only', { is_academy: true, group_id: null });
    person('young', { is_youth: true });
    person('waiting', { approved: false });
    person('removed', { status: 'inactive' });
    expect(await told()).toEqual(['academy-and-club', 'coach', 'no-pack-yet', 'runner']);
  });

  it('a trainee whose own week has a workout that day is not told; with a rest day there they see it, and are', async () => {
    person('busy', { is_academy: true });
    person('free', { is_academy: true });
    week('busy', 3); week('free', 1);
    expect(await told()).toEqual(['coach', 'free', 'runner']);
  });

  it('a draft, another week, and the week of somebody who left the academy hide nothing', async () => {
    for (const id of ['draft', 'other', 'left']) person(id, { is_academy: id !== 'left' });
    week('draft', 3, { status: 'draft' }); week('other', 3, { week_start_date: '2026-12-13' }); week('left', 3);
    expect(await told()).toEqual(['coach', 'draft', 'left', 'other', 'runner']);
  });

  it('in a week written by hand only the days written for them are theirs', async () => {
    person('mine'); person('clubs');
    week('mine', 3, {}, { manual: true, personalDays: [3] }); week('clubs', 3, {}, { manual: true, personalDays: [5] });
    expect(await told()).toEqual(['clubs', 'coach', 'runner']);
  });

  it('academy_online_apart: whom staff marked online is not asked about the practice; a one-day session is as before', async () => {
    const people = ['coach', 'on', 'teams', 'none', 'runner'];
    person('on', { is_academy: true, academy_track: 'online' }); person('teams', { is_academy: true, academy_track: 'frontal' }); person('none', { is_academy: true });
    const asked = () => whoOfTheseSees(mem.client as never, people, DATE, { practice: true });
    expect(await asked()).toEqual(people);
    apart = true;
    expect(await asked()).toEqual(['coach', 'teams', 'none', 'runner']);
    expect(await whoOfTheseSees(mem.client as never, people, DATE)).toEqual(people);
    // Who is online was not read: asked, as before.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    down = 'athletes:id, is_youth, role, extra_roles';
    expect(await asked()).toEqual(people);
  });

  it('a day the club\'s own week has a session on silences nobody', async () => {
    week(null, 3);
    expect(await told()).toEqual(['coach', 'runner']);
  });

  it('who may edit it has the list, whatever their own week holds', async () => {
    person('coach-trainee', { role: 'coach', is_academy: true, group_id: null });
    week('coach-trainee', 3);
    expect(await told()).toEqual(['coach', 'coach-trainee', 'runner']);
  });

  it('a coach by an extra role, and a super user, have the list too; a database without those columns still answers', async () => {
    const own = { is_academy: true, group_id: null };
    person('extra', { ...own, extra_roles: ['coach'] });
    person('super', { ...own, is_super_user: true });
    person('neither', { ...own, extra_roles: ['photographer'] });
    expect(await told()).toEqual(['coach', 'extra', 'runner', 'super']);
    const rows = mem.tables.athletes;
    mem = createMemoryDb({ schema: { athletes: ['id', 'name', 'email', 'role', 'status', 'approved', 'is_academy', 'is_youth', 'group_id', 'coach_id'], weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'] } });
    mem.tables.athletes.push(...rows);
    expect(await told()).toEqual(['coach', 'runner']);
  });

  /** claimNotify on a fake clock: [what it answered or threw, how long it took]. */
  const claim = async (): Promise<[unknown, number]> => {
    vi.useFakeTimers();
    const start = Date.now();
    let took = 0;
    const done = claimNotify('s').then((v) => v as unknown, (e: { code?: string }) => e.code).finally(() => { took = Date.now() - start; });
    await vi.advanceTimersByTimeAsync(300_000);
    const r = await done;
    vi.useRealTimers();
    return [r, took];
  };
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('marking it as sent: a failed write throws, a row already marked is false', async () => {
    let broken = true;
    mem = createMemoryDb({ schema: { day_sessions: ['id', 'notified_at', 'published_at'] }, fail: (q) => (broken && q.op === 'update' ? { code: '57014', message: 'timeout' } : null) });
    mem.tables.day_sessions.push({ id: 's', notified_at: null, published_at: 'x' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await claim())[0]).toBe('57014');
    broken = false;
    expect([await claimNotify('s'), await claimNotify('s')]).toEqual([true, false]);
  });

  it.each([['its own time is cleared, so publishing again sends', null], ['the time of another call stays', '2026-12-22T10:00:00.000Z']])('a mark that was saved but answered with an error: %s', async (_name, other) => {
    let first = true;
    mem = createMemoryDb({ schema: { day_sessions: ['id', 'notified_at', 'published_at'] }, fail: (q) => {
      if (q.op !== 'update' || !first) return null;
      first = false;
      mem.tables.day_sessions[0].notified_at = other ?? (q.payload as { notified_at: string }).notified_at;
      return { code: '57014', message: 'timeout' };
    } });
    mem.tables.day_sessions.push({ id: 's', notified_at: null, published_at: 'x' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await claim())[0]).toBe('57014');
    expect(mem.tables.day_sessions[0].notified_at).toBe(other);
    expect(await claimNotify('s')).toBe(!other);
  });

  describe('the mark was saved, and the clears fail too', () => {
    /** The first `n` writes answer with an error; the first of them is saved all the same. */
    const failing = (n: number) => {
      let writes = 0;
      mem = createMemoryDb({ schema: { day_sessions: ['id', 'notified_at', 'published_at'] }, fail: (q) => {
        if (q.op !== 'update' || ++writes > n) return null;
        if (writes === 1) mem.tables.day_sessions[0].notified_at = (q.payload as { notified_at: string }).notified_at;
        return { code: '57014', message: 'timeout' };
      } });
      mem.tables.day_sessions.push({ id: 's', notified_at: null, published_at: 'x' });
      return () => writes;
    };
    const said = () => vi.spyOn(console, 'error').mockImplementation(() => {});

    it('for a moment: it is cleared, and publishing again is the one that sends', async () => {
      const log = said();
      failing(4); // two clears were not enough
      expect(await claim()).toEqual(['57014', 2000]);
      expect(mem.tables.day_sessions[0].notified_at).toBeNull();
      expect(log).not.toHaveBeenCalled();
      expect([await claimNotify('s'), await claimNotify('s')]).toEqual([true, false]);
    });

    it('for longer: it stops after four and says so; the mark stays, and nobody is sent to on a guess', async () => {
      const log = said();
      const writes = failing(99);
      expect((await claim())[0]).toBe('57014');
      expect(writes()).toBe(5);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('may have stayed'));
      expect(mem.tables.day_sessions[0].notified_at).not.toBeNull();
    });

    it('a database that hangs: five seconds a try, and the publish is not held for minutes', async () => {
      const log = said();
      mem = createMemoryDb({
        schema: { day_sessions: ['id', 'notified_at', 'published_at'] }, fail: () => ({ code: '57014', message: 'timeout' }),
        wait: () => new Promise((done) => setTimeout(done, limit)),
      });
      mem.tables.day_sessions.push({ id: 's', notified_at: null, published_at: 'x' });
      const [code, took] = await claim();
      expect(code).toBe('57014');
      expect(took - 30_000).toBeGreaterThan(5_000); // the first write has the usual timeout
      expect(took - 30_000).toBeLessThanOrEqual(20_000);
      expect(log).toHaveBeenCalledTimes(1);
    });

    /** The first write answers with an error and is saved `late` ms after it. */
    const savedLate = (late: number) => {
      let first = true;
      mem = createMemoryDb({ schema: { day_sessions: ['id', 'notified_at', 'published_at'] }, fail: (q) => {
        if (q.op !== 'update' || !first) return null;
        first = false;
        const { notified_at } = q.payload as { notified_at: string };
        setTimeout(() => { mem.tables.day_sessions[0].notified_at = notified_at; }, late);
        return { code: '57014', message: 'timeout' };
      } });
      mem.tables.day_sessions.push({ id: 's', notified_at: null, published_at: 'x' });
    };

    it('saved a moment after the error: a clear that found nothing is not the end, and the next one clears it', async () => {
      const log = said();
      savedLate(500);
      expect(await claim()).toEqual(['57014', 800]);
      expect(mem.tables.day_sessions[0].notified_at).toBeNull();
      expect(log).not.toHaveBeenCalled();
      expect(await claimNotify('s')).toBe(true);
    });

    it('never found: said, not taken for cleared; saved after that, it stays and is not sent', async () => {
      const log = said();
      savedLate(10_000);
      expect(await claim()).toEqual(['57014', 2000]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('was not found'));
      expect(mem.tables.day_sessions[0].notified_at).not.toBeNull();
      expect(await claimNotify('s')).toBe(false);
    });
  });

  it('the devices are asked with "throw when not read"', async () => {
    await daySessionDevices(['runner']);
    expect(subs).toHaveBeenCalledWith(['runner'], { orThrow: true });
  });

  it('more people than one read takes', async () => {
    for (let i = 0; i < 230; i++) person(`r${i}`);
    person('academy-only', { is_academy: true, group_id: null });
    expect(await told()).toHaveLength(232);
  });

  it.each(['athletes:id', 'athletes:id, role, email', 'athletes:id, approved', 'athletes:id, is_academy', 'athletes:id, is_youth', 'weekly_plans'])('%s not read: it throws, so nobody is told by a guess', async (what) => {
    person('busy', { is_academy: true });
    week('busy', 3);
    down = what;
    await expect(told()).rejects.toBeTruthy();
  });

  it('the evening question is about the club practice: a workout in their own week does not take it away', async () => {
    person('busy', { is_academy: true });
    person('academy-only', { is_academy: true, group_id: null });
    person('young', { is_youth: true });
    person('waiting', { approved: false });
    person('removed', { status: 'inactive', approved: false });
    week('busy', 3);
    const all = ['runner', 'busy', 'academy-only', 'young', 'waiting', 'removed'];
    const ask = (opts?: { practice: boolean }) => whoOfTheseSees(mem.client as never, all, DATE, opts);
    expect(await ask({ practice: true })).toEqual(['runner', 'busy']);
    expect(await ask()).toEqual(['runner']); // the message about the one-day workout keeps the whole rule
    down = 'weekly_plans';
    expect(await ask({ practice: true })).toEqual(['runner', 'busy']); // not read, because it is not asked
    down = 'athletes:id, role, email';
    await expect(ask({ practice: true })).rejects.toBeTruthy();
  });

  it('whether a trainee is still in the academy not read: it throws too', async () => {
    person('busy', { is_academy: true });
    week('busy', 3);
    youth.failed = true;
    await expect(told()).rejects.toThrow('was not read');
  });
});
