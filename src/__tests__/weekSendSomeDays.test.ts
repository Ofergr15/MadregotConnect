// A send of some of the week's days says who got those days, never that a runner has the week.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { countPeople, summarize, type WeekWatchResults } from '@/lib/week-setup/watch-results';
import { LOG_KEY } from '@/lib/week-setup/log';
import { createMemoryDb } from './helpers/memory-db';

const WEEK = '2026-12-20';
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({
  got: [] as string[], fail: [] as string[], race: [] as string[], none: [] as string[],
  before: null as null | ((id: string) => void | Promise<unknown>),
}));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: true, role: 'admin', name: 'coach', athleteId: 'coach' } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => new Set(), resolveWatchProvider: () => 'garmin', deliverWeek: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (a: { athlete: { id: string; name: string }; plannedWorkouts: Array<{ dayOfWeek: number }> }) => {
    const { id, name } = a.athlete;
    await h.before?.(id);
    if (h.race.includes(id)) return { athleteId: id, athleteName: name, status: 'success', nothingSent: true };
    h.got.push(`${id}:${a.plannedWorkouts.map((w) => w.dayOfWeek).join('')}`);
    const failed = h.fail.includes(id);
    return { athleteId: id, athleteName: name, status: failed ? 'failed' : 'success', ...(failed ? { error: '401 Unauthorized' } : {}), ...(h.none.includes(id) ? { workoutIds: [] } : {}) };
  },
}));

const { POST } = await import('@/app/api/garmin/push-workouts/route');

const week = [1, 2, 4].map((dayOfWeek) => ({ dayOfWeek, name: `d${dayOfWeek}`, steps: [] }));
const ALL = ['a', 'b', 'c', 'd', 'e', 'f'];
const NOT_YET = 'עוד לא נשלח';
const send = async (athleteIds: string[] = ALL, over: Record<string, unknown> = {}) => {
  const res = await POST(new Request('http://x/api/garmin/push-workouts', {
    method: 'POST', body: JSON.stringify({ planId: 'p', weekStartDate: WEEK, wholeWeek: true, batches: [{ workouts: week, athleteIds }], ...over }),
  }) as never);
  expect(res.status).toBe(200);
};
/** "Update the watches": the changed days alone. */
const sendDays = (days: number[], athleteIds: string[], over: Record<string, unknown> = {}) =>
  send(athleteIds, { wholeWeek: false, batches: [{ workouts: week.filter((w) => days.includes(w.dayOfWeek)), athleteIds }], ...over });
const record = () => JSON.parse(db.tables.app_settings.find((r) => r.key === 'week_watch_results')?.value ?? '{}')[WEEK] as WeekWatchResults;
const has = () => Object.entries(record()?.runners ?? {}).filter(([, r]) => r.ok).map(([id]) => id).sort();
const missing = () => summarize(record()).failed.map((f) => [f.id, f.error]);
const status = () => db.tables.weekly_plans[0].status;
const whole = (ids: string[]) => ids.map((id) => `${id}:124`);
/** The function is stopped after `n` deliveries: those under way, and everything after them, never end. */
const cutAt = async (n: number, go: () => Promise<unknown>) => {
  let reached: () => void = () => {};
  const there = new Promise<void>((r) => { reached = r; });
  let begun = 0; let stuck = 0;
  h.before = async () => { if (++begun > n) { if (++stuck === Math.min(3, ALL.length - n)) setTimeout(reached, 30); await new Promise(() => {}); } };
  void go();
  await there;
  h.before = null;
};
/** The plan builder published the week and sent it: it keeps its own record. */
const builderSent = (states: Record<string, string>, at = '2026-12-19T10:00:00.000Z') => {
  db.tables.weekly_plan_versions.push({ id: 'v', plan_id: 'p', state: 'published', week_start: WEEK, athlete_id: null, published_at: at });
  for (const [athlete_id, state] of Object.entries(states)) {
    db.tables.plan_push_status.push({ athlete_id, version_id: 'v', state, error: state === 'reconnect' ? '401 Unauthorized' : null, attempts: 1, updated_at: at });
  }
  db.tables.weekly_plans[0].status = 'pushed';
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') });
  h.got = []; h.fail = []; h.race = []; h.none = []; h.before = null;
  db = createMemoryDb({ unique: { app_settings: [['key']] }, schema: {
    athletes: ['id', 'name', 'email', 'coach_id', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'group_id'],
    groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'published_by', 'publish_at', 'publish_opts', 'created_by', 'created_at', 'updated_at', 'source', 'version', 'body'],
    plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
    app_settings: ['key', 'value', 'updated_at'],
  } });
  db.tables.groups.push({ id: 'g1', coach_id: COACH_ID, name: 'g1', pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' });
  for (const id of ALL) {
    db.tables.athletes.push({ id, name: `R ${id}`, coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete', garmin_auth: { t: 1 }, is_academy: false, group_id: 'g1' });
  }
  db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'draft', parsed_workouts: { workouts: week }, created_at: '2026-12-19T00:00:00Z' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each([['f4bf635b3 and the website', {}], ['the newer app versions', { resend: true }]])('a send of some days: %s', (_who, over) => {
  it('a runner whose week failed and who gets one day is still among those who did not get it', async () => {
    h.fail = ['b'];
    await send();
    h.fail = [];
    await sendDays([2], ['b'], over);
    expect(h.got.at(-1)).toBe('b:2');
    expect(missing()).toEqual([['b', '401 Unauthorized']]);
    expect(summarize(record())).toMatchObject({ ok: 5, total: 6 });
    expect(status()).toBe('partial');
  });

  it('everybody has the week and some get a changed day: everybody still has it, nobody leaves the record', async () => {
    await send();
    await sendDays([2], ['a', 'b'], over);
    expect(has()).toEqual(ALL);
    expect(status()).toBe('pushed');
  });

  it('a changed day that failed puts them in the list, and only that day takes them out', async () => {
    await send();
    h.fail = ['b'];
    await sendDays([2], ['a', 'b'], over);
    expect(missing()).toEqual([['b', '401 Unauthorized']]);
    expect(status()).toBe('partial');
    h.fail = [];
    await sendDays([4], ['b'], over);
    expect(missing()).toEqual([['b', '401 Unauthorized']]);
    await sendDays([2], ['b'], over);
    expect(has()).toEqual(ALL);
    expect(status()).toBe('pushed');
  });

  it('days alone never make a week "pushed", and it is not hidden from who got them', async () => {
    db.tables.weekly_plans[0].status = 'partial'; // a draft is not sent (draftIsNotSent), nor sent again (watchResendNewerDraft)
    await sendDays([1], ALL, over);
    expect(status()).toBe('partial');
    expect(record().runners).toEqual({});
    await sendDays([2, 4], ALL, over);
    expect(status()).toBe('partial');
  });

  it('days to some and then the whole week to somebody new: the week is not everybody\'s, and nobody\'s days are lost', async () => {
    db.tables.weekly_plans[0].status = 'partial';
    await sendDays([1, 2], ALL.filter((id) => id !== 'c'), over);
    await send(['c'], { resend: true });
    expect(h.got.at(-1)).toBe('c:124');
    expect(status()).toBe('partial');
    expect(Object.keys(record().days ?? {}).sort()).toEqual(ALL.filter((id) => id !== 'c'));
  });

  it('pushed, a changed day failed for one, the whole week to somebody new, then that day got through: pushed again', async () => {
    const old = ALL.filter((id) => id !== 'c');
    await send(old);
    expect(status()).toBe('pushed');
    h.fail = ['b'];
    await sendDays([2], ['a', 'b'], over);
    h.fail = [];
    await send(['c'], { resend: true });
    expect(status()).toBe('partial');
    await sendDays([2], ['b'], over);
    expect(has()).toEqual(ALL);
    expect(status()).toBe('pushed');
  });

  it('pushed with nobody\'s line, and a changed day failed: the whole week to somebody new does not hide that', async () => {
    db.tables.weekly_plans[0].status = 'pushed';
    h.fail = ['b'];
    await sendDays([2], ['b'], over);
    h.fail = [];
    await send(['c'], { resend: true });
    expect(status()).toBe('partial');
  });

  it('a runner the week was never sent to does not count as having it', async () => {
    await send(['a', 'b']);
    await sendDays([2], ['c'], over);
    expect(missing()).toEqual([['c', NOT_YET]]);
  });
});

describe('the next send of the week after a send of some days', () => {
  it('goes to everybody, once each', async () => {
    h.fail = ['b'];
    await send();
    h.fail = [];
    await sendDays([2], ['a', 'b']);
    h.got = [];
    await send();
    expect([...h.got].sort()).toEqual(whole(ALL));
    expect(status()).toBe('pushed');
    expect(record().days).toBeUndefined();
  });

  it('"send again to those who failed" gives the whole week to exactly them', async () => {
    h.fail = ['b'];
    await send();
    h.fail = [];
    await sendDays([2], ['b']);
    h.got = [];
    await send(summarize(record()).failed.map((f) => f.id), { resend: true });
    expect(h.got).toEqual(whole(['b']));
    expect(has()).toEqual(ALL);
    expect(status()).toBe('pushed');
  });

  it('after a cut, whoever got a day since is not skipped; whoever has this very week still is', async () => {
    await cutAt(2, () => send());
    await sendDays([2], ['a']);
    h.got = [];
    await send();
    expect([...h.got].sort()).toEqual(whole(['a', 'c', 'd', 'e', 'f']));
  });

  it('a send of some days that was cut does not make the next one skip whoever was not in it', async () => {
    await send();
    h.before = () => new Promise(() => {});
    void sendDays([2], ['a']);
    await vi.waitFor(() => expect(missing()).toEqual([['a', NOT_YET]]));
    h.before = null; h.got = [];
    await send();
    expect([...h.got].sort()).toEqual(whole(ALL));
  });
});

describe('at the same time', () => {
  it('a day sent while the week goes out does not take the runner off the week', async () => {
    db.tables.weekly_plans[0].status = 'pushed';
    let day: Promise<unknown> | null = null;
    h.before = async () => { day ??= sendDays([2], ['f']); await new Promise((r) => setTimeout(r, 40)); };
    await send();
    await day;
    expect([...h.got].sort()).toEqual([...whole(ALL), 'f:2'].sort());
  });

  it('two different days to one runner both go', async () => {
    await send();
    h.got = [];
    let second: Promise<unknown> | null = null;
    h.before = async () => { second ??= sendDays([4], ['a']); await new Promise((r) => setTimeout(r, 40)); };
    await sendDays([2], ['a']);
    await second;
    expect([...h.got].sort()).toEqual(['a:2', 'a:4']);
    expect(has()).toEqual(ALL);
  });

  it('the same day sent twice goes once to each', async () => {
    await send();
    h.got = [];
    let second: Promise<unknown> | null = null;
    h.before = async () => { second ??= sendDays([2], ['d', 'e', 'f']); await new Promise((r) => setTimeout(r, 40)); };
    await sendDays([2], ALL);
    await second;
    expect([...h.got].sort()).toEqual(ALL.map((id) => `${id}:2`));
    expect(has()).toEqual(ALL);
  });
});

describe('the week was sent by the plan builder', () => {
  it('who has it and who does not is read from there', async () => {
    builderSent({ a: 'sent', b: 'reconnect', c: 'sent', d: 'skipped' });
    await sendDays([2], ['a', 'b'], { resend: true });
    expect(has()).toEqual(['a', 'c']);
    expect(missing()).toEqual([['b', '401 Unauthorized']]);
    expect(status()).toBe('partial');
  });

  it('everybody got it there: a changed day leaves the week as it is', async () => {
    builderSent(Object.fromEntries(ALL.map((id) => [id, 'sent'])));
    await sendDays([2], ['a']);
    expect(has()).toEqual(ALL);
    expect(status()).toBe('pushed');
  });

  it('the later send of the week is the one that counts', async () => {
    await send();
    builderSent({ b: 'reconnect' }, new Date(Date.now() + 60_000).toISOString());
    await sendDays([2], ['b']);
    expect(missing()).toEqual([['b', '401 Unauthorized']]);
  });
});

describe('a send with no workout in it', () => {
  it('a day that became rest does not take from who had the week that a workout was sent to them', async () => {
    await send();
    h.none = ['a'];
    await sendDays([2], ['a']);
    expect(summarize(record())).toEqual({ ok: 6, total: 6, failed: [] });
  });

  it('a week with nothing in it, and then a day with a workout: it is not said any more', async () => {
    h.none = ['a'];
    await send();
    expect(summarize(record())).toMatchObject({ ok: 6, nothingNew: 1 });
    await sendDays([2], ['a']);
    expect(summarize(record())).toMatchObject({ ok: 6, nothingNew: 1 });
    h.none = [];
    await sendDays([4], ['a']);
    expect(summarize(record())).toEqual({ ok: 6, total: 6, failed: [] });
  });

  it("the plan builder's line says it too", async () => {
    builderSent(Object.fromEntries(ALL.map((id) => [id, 'sent'])));
    db.tables.plan_push_status.find((r) => r.athlete_id === 'b')!.error = 'no workout sent; taken off: 2026-12-22';
    await sendDays([2], ['a']);
    expect(summarize(record())).toEqual({ ok: 6, total: 6, failed: [], nothingNew: 1 });
  });
});

it('two sends to one runner in one request are one person in the week\'s log', async () => {
  await send();
  h.none = ['a'];
  await sendDays([2], [], { batches: [{ workouts: week.slice(0, 1), athleteIds: ['a', 'b'] }, { workouts: week.slice(1, 2), athleteIds: ['a'] }] });
  const log = JSON.parse(db.tables.app_settings.find((r) => r.key === LOG_KEY)!.value)[WEEK] as Array<{ detail?: string; nothingNew?: number }>;
  const last = log.find((e) => e.detail?.includes('רק חלק מהימים'));
  expect(last).toMatchObject({ nothingNew: 1 });
  expect(last!.detail).toMatch(/^2\/2 /);
});

it('counting people: a workout in either send is a workout, and one that failed is not "got it"', () => {
  const o = (athleteId: string, status: string, workoutIds?: string[]) => ({ athleteId, status, ...(workoutIds ? { workoutIds } : {}) });
  expect(countPeople([o('a', 'success', []), o('a', 'success', []), o('b', 'success', []), o('b', 'success', ['w']), o('c', 'success', []), o('c', 'failed')])).toEqual({ ok: 2, total: 3, nothingNew: 1 });
  expect(countPeople([])).toEqual({ ok: 0, total: 0, nothingNew: 0 });
});

it('a day that a race keeps is not missing', async () => {
  await send();
  h.race = ['a'];
  await sendDays([2], ['a', 'b']);
  expect(has()).toEqual(ALL);
  expect(status()).toBe('pushed');
});

it('a week taken back since is not "pushed" again by some days of it', async () => {
  await send();
  await sendDays([1], ['a']);
  expect(status()).toBe('pushed');
  db.tables.weekly_plans[0].status = 'draft';
  await sendDays([2], ALL);
  expect(status()).toBe('partial');
  await sendDays([4], ALL);
  expect(status()).toBe('partial');
});
