// The week's send to the watches says who has it while it runs (S96): a line per runner before the first
// delivery, nobody new after 240 s, and the next tap goes to whoever is still waiting.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { summarize, type WeekWatchResults } from '@/lib/week-setup/watch-results';
import { createMemoryDb } from './helpers/memory-db';

const WEEK = '2026-12-20';
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({
  sent: [] as string[], fail: [] as string[], stays: [] as string[], went: [] as string[], none: [] as string[], cancelled: {} as Record<string, Array<string | undefined>>,
  before: null as null | ((id: string) => void | Promise<unknown>),
  after: null as null | ((id: string) => void | Promise<unknown>),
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
  pushWeekToAthlete: async (a: { athlete: { id: string; name: string }; cancelled?: string }) => {
    const { id, name } = a.athlete;
    (h.cancelled[id] ??= []).push(a.cancelled);
    await h.before?.(id);
    h.sent.push(id);
    const failed = h.fail.includes(id);
    await h.after?.(id);
    return { athleteId: id, athleteName: name, status: failed ? 'failed' : 'success', ...(failed ? { error: '401 Unauthorized' } : {}), ...(h.stays.includes(id) ? { notRemoved: ['2026-12-22'] } : {}), ...(h.went.includes(id) ? { cancelledOff: ['2026-12-22'] } : {}), ...(h.none.includes(id) ? { workoutIds: [] } : {}) };
  },
}));

const { POST } = await import('@/app/api/garmin/push-workouts/route');
const { notifyStaff } = await import('@/lib/notifications/staff');

const workout = { dayOfWeek: 4, name: 'x', steps: [] };
const ALL = ['a', 'b', 'c', 'd', 'e', 'f'];
const send = async (athleteIds: string[] = ALL, over: Record<string, unknown> = {}) => {
  const res = await POST(new Request('http://x/api/garmin/push-workouts', {
    method: 'POST', body: JSON.stringify({ planId: 'p', weekStartDate: WEEK, wholeWeek: true, batches: [{ workouts: [workout], athleteIds }], ...over }),
  }) as never);
  return { status: res.status, results: ((await res.json()).results ?? []) as Array<{ athleteId: string; status: string; error?: string; notSentYet?: boolean }> };
};
const record = () => JSON.parse(db.tables.app_settings.find((r) => r.key === 'week_watch_results')?.value ?? '{}')[WEEK] as WeekWatchResults;
const waiting = () => Object.entries(record()?.runners ?? {}).filter(([, r]) => r.waiting).map(([id]) => id).sort();
const has = () => Object.entries(record()?.runners ?? {}).filter(([, r]) => r.ok).map(([id]) => id).sort();
const status = () => db.tables.weekly_plans[0].status;
/** The function is stopped after `n` deliveries: those under way (three at most), and everything after them, never end. */
const cutAt = async (n: number, go: () => Promise<unknown>) => {
  let reached: () => void = () => {};
  const there = new Promise<void>((r) => { reached = r; });
  let begun = 0; let stuck = 0;
  h.before = async () => { if (++begun > n) { if (++stuck === Math.min(3, ALL.length - n)) setTimeout(reached, 30); await new Promise(() => {}); } };
  void go();
  await there;
  h.before = null;
};

beforeEach(() => {
  // Before the day of the workout: a club week is sent from today on.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') });
  h.sent = []; h.fail = []; h.stays = []; h.went = []; h.none = []; h.cancelled = {}; h.before = null; h.after = null;
  vi.mocked(notifyStaff).mockClear();
  db = createMemoryDb({ unique: { app_settings: [['key']] }, schema: {
    athletes: ['id', 'name', 'email', 'coach_id', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'group_id'],
    groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'published_by', 'publish_at', 'publish_opts', 'created_by', 'created_at', 'updated_at', 'source', 'version', 'body'],
    app_settings: ['key', 'value', 'updated_at'],
  } });
  db.tables.groups.push({ id: 'g1', coach_id: COACH_ID, name: 'g1', pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' });
  for (const id of ALL) {
    db.tables.athletes.push({ id, name: `R ${id}`, coach_id: COACH_ID, status: 'active', approved: true, role: 'athlete', garmin_auth: { t: 1 }, is_academy: false, group_id: 'g1' });
  }
  db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'draft', parsed_workouts: { workouts: [workout] }, created_at: '2026-12-19T00:00:00Z' });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('who has the week, while it is being sent', () => {
  it('everybody has a line before the first delivery, and gets their answer when theirs ends', async () => {
    let first: string[] | null = null;
    h.before = () => { first ??= waiting(); };
    h.fail = ['b'];
    await send();
    expect(first).toEqual(ALL);
    expect(has()).toEqual(['a', 'c', 'd', 'e', 'f']);
    expect(record().runners.b).toMatchObject({ ok: false, error: '401 Unauthorized' });
    expect(waiting()).toEqual([]);
    expect(status()).toBe('partial');
  });

  it('a send that is cut leaves who has it and who does not, by name', async () => {
    await cutAt(2, () => send());
    expect(has()).toEqual(['a', 'b']);
    expect(summarize(record())).toMatchObject({ ok: 2, total: 6 });
    expect(summarize(record()).failed.map((f) => [f.id, f.name, f.error, f.waiting]))
      .toEqual(['c', 'd', 'e', 'f'].map((id) => [id, `R ${id}`, 'עוד לא נשלח', true]));
  });

  it('the phone asks for everybody again: only the others get it', async () => {
    await cutAt(2, () => send());
    h.sent = [];
    const again = await send();
    expect([...h.sent].sort()).toEqual(['c', 'd', 'e', 'f']);
    expect(again.results.map((r) => r.status)).toEqual(Array(6).fill('success'));
    expect(status()).toBe('pushed');
  });

  it('the send was cut and the next tap reaches nobody new: the week is not hidden from who has it', async () => {
    await cutAt(5, () => send());
    expect(has()).toHaveLength(5);
    expect(status()).toBe('draft');
    h.fail = waiting();
    await send();
    expect(has()).toHaveLength(5);
    expect(status()).toBe('partial');
  });

  it('the record is written only at the end: who had it from the send that was cut is still in it', async () => {
    await cutAt(2, () => send());
    const from = db.client.from.bind(db.client);
    let broken = false;
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as Record<string, unknown>;
      if (t === 'app_settings' && broken) {
        const no = { data: null, error: { message: 'timeout' } };
        const u: Record<string, unknown> = { then: (f: (v: unknown) => unknown) => Promise.resolve(no).then(f), maybeSingle: async () => no };
        for (const k of ['eq', 'is', 'select']) u[k] = () => u;
        q.update = () => u;
      }
      return q;
    }) as never;
    h.before = () => { broken = true; };
    await send();
    expect(has()).toEqual(ALL);
    expect(waiting()).toEqual([]);
  });

  it('the web asks for the waiting ones by name, of a week that is up', async () => {
    db.tables.weekly_plans[0].status = 'partial';
    await cutAt(2, () => send());
    h.sent = [];
    await send(summarize(record()).failed.map((f) => f.id), { resend: true });
    expect([...h.sent].sort()).toEqual(['c', 'd', 'e', 'f']);
    expect(has()).toEqual(ALL);
    expect(status()).toBe('pushed');
  });

  it('a week changed since the cut goes to everybody, and so does the week after a send that was not cut', async () => {
    await cutAt(2, () => send());
    const changed = { batches: [{ workouts: [{ ...workout, name: 'changed' }], athleteIds: ALL }] };
    h.sent = [];
    await send(ALL, changed);
    expect([...h.sent].sort()).toEqual(ALL);
    h.sent = [];
    await send(ALL, changed);
    expect([...h.sent].sort()).toEqual(ALL);
  });

  it('asking again for one runner who has it sends it to them', async () => {
    await cutAt(2, () => send());
    h.sent = [];
    await send(['a']);
    expect(h.sent).toEqual(['a']);
  });
});

describe('a send that takes too long', () => {
  it('starts nobody after 240 seconds, says who is left, and the week is not "pushed"', async () => {
    const real = Date.now.bind(Date);
    let late = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + late);
    h.after = () => { if (h.sent.length >= 3) late = 240_000; };
    // The three that go together end together, so nobody is taken before the clock moves.
    h.before = () => new Promise((r) => setTimeout(r, 20));
    const { status: code, results } = await send();
    expect(code).toBe(200);
    expect(results.filter((r) => r.notSentYet).map((r) => [r.athleteId, r.status, r.error])).toEqual(waiting().map((id) => [id, 'failed', 'עוד לא נשלח']));
    expect(waiting().length).toBeGreaterThan(0);
    expect([...h.sent, ...waiting()].sort()).toEqual(ALL);
    expect(status()).toBe('partial');
    expect(notifyStaff).toHaveBeenCalledTimes(1);
    const left = waiting();
    late = 0; h.after = null; h.sent = [];
    await send();
    expect([...h.sent].sort()).toEqual(left);
    expect(status()).toBe('pushed');
  });
});

describe('two sends of the week at once', () => {
  it('nobody gets it twice, and everybody gets it', async () => {
    db.tables.weekly_plans[0].status = 'partial'; // a draft is not sent again (watchResendNewerDraft)
    let second: Promise<unknown> | null = null;
    h.before = async () => {
      // The second one starts while the first three are being delivered.
      second ??= send(['d', 'e', 'f'], { resend: true });
      await new Promise((r) => setTimeout(r, 40));
    };
    await send();
    await second;
    expect([...h.sent].sort()).toEqual(ALL);
    expect(has()).toEqual(ALL);
  });

  it('a runner refused by the second send, while the first gives them the same week, ends as having it', async () => {
    db.tables.weekly_plans[0].status = 'partial';
    let refused: string | null = null;
    h.before = async (id) => {
      if (refused) return;
      refused = id;
      await new Promise((r) => setTimeout(r, 20));
      h.fail = [id];
      await send([id], { resend: true });
      expect(record().runners[id].ok).toBe(false);
      h.fail = [];
    };
    await send();
    expect(has()).toEqual(ALL);
  });
});

describe('Garmin would not delete a workout from a day that became rest', () => {
  it('the week itself arrived: no failed send and no alert, and the answer says that the old one may be there', async () => {
    h.stays = ['b'];
    const { status: code, results } = await send();
    expect(code).toBe(200);
    expect(results.find((r) => r.athleteId === 'b')).toMatchObject({ status: 'success', oldStays: true, message: expect.stringContaining('אולי עדיין בשעון'), days: ['2026-12-22'] });
    expect(results.find((r) => r.athleteId === 'a')).not.toHaveProperty('oldStays');
    expect(summarize(record())).toMatchObject({ ok: 6, total: 6, failed: [] });
    expect(status()).toBe('pushed');
    expect(notifyStaff).not.toHaveBeenCalled();
    h.stays = []; h.sent = [];
    await send(['b'], { resend: true });
    expect(h.sent).toEqual(['b']);
    expect(status()).toBe('pushed');
  });
  it('a cancelled workout that went is said with its day', async () => {
    h.went = ['b'];
    const { results } = await send();
    expect(results.find((r) => r.athleteId === 'b')).toMatchObject({ status: 'success', takenOff: { days: ['2026-12-22'], message: 'אימון שבוטל ירד מ-Garmin Connect: 22.12' } });
    expect(results.find((r) => r.athleteId === 'a')).not.toHaveProperty('takenOff');
  });
  it('nothing new was sent to one of them: the counts are as before, and the answer, the record and the log say it', async () => {
    h.none = ['b'];
    const { results } = await send();
    expect(results.find((r) => r.athleteId === 'b')).toMatchObject({ status: 'success', nothingNew: true });
    expect(results.find((r) => r.athleteId === 'a')).not.toHaveProperty('nothingNew');
    expect(summarize(record())).toEqual({ ok: 6, total: 6, failed: [], nothingNew: 1 });
    expect(status()).toBe('pushed');
    const log = () => JSON.parse(db.tables.app_settings.find((r) => r.key === 'week_log')!.value)[WEEK] as Array<{ action: string; detail: string; nothingNew?: number }>;
    expect(log().at(-1)).toMatchObject({ action: 'plan_sent', detail: '6/6', nothingNew: 1 });
    h.none = [];
    await send(['b'], { resend: true });
    expect(summarize(record())).toEqual({ ok: 6, total: 6, failed: [] });
    expect(log().at(-1)).not.toHaveProperty('nothingNew');
  });
  it('two sends to one runner in a request: each knows only its own part, so neither takes off what was cancelled', async () => {
    await send(['a'], { batches: [{ workouts: [workout], athleteIds: ['a', 'b'] }, { workouts: [{ ...workout, dayOfWeek: 5 }], athleteIds: ['a'] }] });
    expect(h.cancelled).toEqual({ a: [undefined, undefined], b: ['take'] });
  });
});

describe('the record is best effort', () => {
  it('a record that cannot be written stops nobody\'s week', async () => {
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      if (t !== 'app_settings') return from(t);
      const no = { data: null, error: { message: 'timeout' } };
      const q: Record<string, unknown> = { then: (f: (v: unknown) => unknown) => Promise.resolve(no).then(f) };
      for (const k of ['select', 'insert', 'update', 'upsert', 'eq', 'is']) q[k] = () => q;
      q.maybeSingle = async () => no;
      return q;
    }) as never;
    const { results } = await send();
    expect(results.map((r) => r.status)).toEqual(Array(6).fill('success'));
    expect(status()).toBe('pushed');
  });

  it('other weeks stay in it', async () => {
    db.tables.app_settings.push({ key: 'week_watch_results', value: JSON.stringify({ '2026-12-13': { at: 'x', by: 'y', runners: { z: { name: 'z', ok: true, at: 'x' } } } }), updated_at: '2026-12-13T00:00:00.000Z' });
    await send();
    expect(Object.keys(JSON.parse(db.tables.app_settings.find((r) => r.key === 'week_watch_results')!.value)).sort()).toEqual(['2026-12-13', WEEK]);
  });
});
