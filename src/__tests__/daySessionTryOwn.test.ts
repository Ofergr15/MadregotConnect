// R48-01: a coach tries a one-day session on their own watch, before the club sees it. No Garmin: the client is a fake account.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({
  db: null as unknown as { client: any; tables: Record<string, any[]> }, on: true, asked: [] as string[],
  user: {} as Record<string, unknown>, session: null as Record<string, unknown> | null, apple: new Set<string>(), approved: true,
  /** The one Garmin account there is: id → its name and date. */
  garmin: new Map<string, { name: string; date?: string; steps: number }>(), auths: [] as unknown[], breaks: '' as string, stuck: new Set<string>(), n: 0,
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: h.user }), authError: vi.fn() }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (f: string, who: string) => { h.asked.push(`${f} ${who}`); return h.on; } }));
vi.mock('@/lib/day-session/server', () => ({ readDaySession: async () => ({ setup: true, session: h.session }) }));
vi.mock('@/lib/watch/approved', () => ({ approvedForWatch: async (_d: unknown, ids: string[]) => new Set(h.approved ? ids : []) }));
vi.mock('@/lib/watch', () => ({ appleCandidates: async () => h.apple, resolveWatchProvider: (a: { id: string }, s: Set<string>) => (s.has(a.id) ? 'apple' : 'garmin') }));
vi.mock('@/lib/plans/pack-key', () => ({ packKeyReader: async () => () => 'group2' }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: class {
  constructor(auth: unknown) { h.auths.push(auth); }
  async createWorkout(w: { workoutName: string; workoutSegments: Array<{ workoutSteps: unknown[] }> }) {
    if (h.breaks === 'create') throw new Error('Garmin 503');
    const id = `g${++h.n}`; h.garmin.set(id, { name: w.workoutName, steps: w.workoutSegments[0].workoutSteps.length }); return id;
  }
  async scheduleWorkout(id: string, date: string) { if (h.breaks === 'schedule') throw new Error('Garmin 429'); h.garmin.get(id)!.date = date; }
  async verifyWorkoutOnAccount(id: string) { if (!h.garmin.has(id)) throw new Error('not there'); }
  async deleteWorkout(id: string) { if (h.stuck.has(id)) throw new Error('timeout'); h.garmin.delete(id); }
  async workoutExists(id: string) { return h.garmin.has(id); }
} }));
const route = await import('@/app/api/day-session/watch/try/route');

const DAY = '2099-03-05';
const req = (method: string, body?: unknown) => new Request('http://x', { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const read = async (r: Response) => ({ status: r.status, body: await r.json() });
const get = async () => read(await route.GET(req('GET')));
const send = async (body: object = { date: DAY }) => read(await route.POST(req('POST', body)));
const off = async () => read(await route.DELETE(req('DELETE')));
const kept = () => h.db.tables.app_settings.map((r) => [r.key, JSON.parse(r.value).ids]);
const own = { id: 'd1', athlete_id: 'coach', plan_id: 'p1', workout_date: DAY, workout_key: 'k1', garmin_workout_id: 'own', status: 'success' };

beforeEach(() => {
  Object.assign(h, { on: true, asked: [], user: { athleteId: 'coach', isSuperUser: false, role: 'coach' }, apple: new Set(), approved: true, auths: [], breaks: '', stuck: new Set(), n: 0 });
  h.garmin = new Map([['own', { name: 'התוכנית שלי', date: DAY, steps: 1 }]]);
  h.session = { id: 's1', date: DAY, title: 'טמפו', description: null, publishedAt: null, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'open' }] };
  h.db = createMemoryDb({
    schema: { app_settings: ['key', 'value', 'updated_at'], athletes: ['id', 'name', 'garmin_auth', 'group_id', 'groups'], workout_deliveries: Object.keys(own) },
    unique: { app_settings: [['key']] },
  }) as never;
  h.db.client.rpc = async () => ({ data: true, error: null });
  h.db.tables.athletes.push({ id: 'coach', name: 'c', garmin_auth: 'AUTH-coach', group_id: null, groups: null }, { id: 'runner', name: 'r', garmin_auth: 'AUTH-runner', group_id: 'g', groups: null });
  h.db.tables.workout_deliveries.push({ ...own });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a trial of a session nobody else sees yet', () => {
  it('goes to the watch of whoever pressed, named a trial, beside their own plan and in no record of what was sent', async () => {
    expect(await get()).toEqual({ status: 200, body: { trial: null, watch: 'garmin' } });
    const r = await send({ date: DAY, athleteId: 'runner', athleteIds: ['runner'] });
    expect(r).toEqual({ status: 200, body: { trial: { date: DAY, title: 'טמפו', at: expect.any(String) } } });
    expect([...h.garmin]).toEqual([['own', { name: 'התוכנית שלי', date: DAY, steps: 1 }], ['g1', { name: 'ניסיון · טמפו', date: DAY, steps: 1 }]]);
    expect(new Set(h.auths)).toEqual(new Set(['AUTH-coach']));
    expect(h.db.tables.workout_deliveries).toEqual([own]);
    expect((await get()).body.trial).toEqual(r.body.trial);
    expect(h.asked.every((a) => a === 'native_watch_try_own coach')).toBe(true);
  });
  it('comes off again, and nothing else does', async () => {
    await send();
    expect(await off()).toEqual({ status: 200, body: { trial: null } });
    expect([...h.garmin.keys()]).toEqual(['own']);
    expect(kept()).toEqual([]);
    expect((await off()).status).toBe(200);
  });
  it('the next trial takes the place of the one before', async () => {
    await send();
    h.session!.title = 'טמפו 2';
    expect((await send()).body.trial.title).toBe('טמפו 2');
    expect([...h.garmin.keys()]).toEqual(['own', 'g2']);
    expect(kept()).toEqual([['watch_try:coach', ['g2']]]);
  });
  it('another Garmin account since: the earlier trial is not on this watch, and does not hold up anything', async () => {
    const account = (guid: string) => ({ tokens: { oauth2: { access_token: `x.${Buffer.from(JSON.stringify({ garmin_guid: guid })).toString('base64url')}.x` } } });
    const me = h.db.tables.athletes[0];
    me.garmin_auth = account('one');
    await send();
    h.stuck.add('g1');
    me.garmin_auth = account('two');
    expect((await get()).body.trial).toBeNull();
    expect((await off()).status).toBe(200);
    expect(kept()).toEqual([]);
    me.garmin_auth = account('one');
    await send();
    me.garmin_auth = account('two');
    await send();
    expect(kept()).toEqual([['watch_try:coach', ['g3']]]);
  });
  it('comes off also when the switch was turned off meanwhile', async () => {
    await send();
    h.on = false;
    expect(await off()).toEqual({ status: 200, body: { trial: null } });
    expect([...h.garmin.keys()]).toEqual(['own']);
  });
  it('one Garmin would not take off is kept on record, and the removal says so until it is gone', async () => {
    await send();
    h.stuck.add('g1');
    await send();
    expect(kept()).toEqual([['watch_try:coach', ['g2', 'g1']]]);
    expect(await off()).toMatchObject({ status: 502, body: { code: 'still_there' } });
    expect(kept()).toEqual([['watch_try:coach', ['g1']]]);
    h.stuck.clear();
    expect((await off()).status).toBe(200);
    expect([...h.garmin.keys()]).toEqual(['own']);
  });
});

describe('it did not work', () => {
  it.each(['create', 'schedule'])('Garmin refused the %s: nothing of it is left, and the earlier trial is still the one there', async (what) => {
    h.breaks = what;
    expect(await send()).toMatchObject({ status: 502, body: { code: 'not_sent', error: expect.stringMatching(/[א-ת]/) } });
    expect([[...h.garmin.keys()], kept()]).toEqual([['own'], []]);
    h.breaks = '';
    await send();
    const there = (await get()).body.trial;
    h.breaks = what; h.session!.title = 'אחר';
    expect((await send()).status).toBe(502);
    expect((await get()).body.trial).toEqual(there);
    expect(h.garmin.size).toBe(2);
  });
  it('no watch, an Apple Watch, not approved, a day that passed, no session: said, and Garmin is not called', async () => {
    h.apple = new Set(['coach']);
    expect((await send()).body.code).toBe('apple_watch');
    expect((await get()).body.watch).toBe('apple');
    h.apple = new Set(); h.approved = false;
    expect((await send()).body.code).toBe('not_approved');
    h.approved = true; h.db.tables.athletes[0].garmin_auth = null;
    expect((await send()).body.code).toBe('no_watch');
    expect((await send({ date: '2020-01-01' })).body.code).toBe('day_passed');
    expect((await send({ date: 'x' })).status).toBe(400);
    h.session = null;
    expect((await send()).status).toBe(404);
    expect(h.auths).toEqual([]);
  });
});

it('off, not staff, or viewing as somebody: nothing', async () => {
  const all = async () => [(await get()).status, (await send()).status, (await off()).status];
  h.on = false;
  expect(await all()).toEqual([404, 404, 200]);   // taking off is always possible, and there is nothing here
  h.on = true; h.user = { athleteId: 'coach', role: 'runner' };
  expect(await all()).toEqual([403, 403, 403]);
  h.user = { athleteId: 'coach', role: 'coach', viewingAsBy: 'x' };
  expect(await all()).toEqual([403, 403, 403]);
  expect(h.auths).toEqual([]);
});
