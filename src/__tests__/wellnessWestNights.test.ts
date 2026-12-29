import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

// `wellness_west_nights`: a member west of Israel has last night's sleep on the day it ended. Synthetic people only.
const h = vi.hoisted(() => ({ on: true, asked: [] as string[], answer: null as null | ((who: string, date: string) => unknown), persist: vi.fn() }));
vi.mock('@/lib/garmin/client', () => ({
  emptyWellnessShapes: () => [],
  GarminClient: class {
    constructor(private who: string) {}
    async getWellness(date: string) { h.asked.push(`${this.who} ${date}`); return h.answer!(this.who, date); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: h.persist }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async () => h.on }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { sweepWellness } = await import('@/lib/wellness/sweep');
const { readWestNights } = await import('@/lib/wellness/west-nights');
const { resetGarminBrake, tripGarminBrake } = await import('@/lib/garmin/auth-guard');
const { GET } = await import('@/app/api/cron/wellness-west/route');
const { clearYouthCache, youthAthleteIds } = await import('@/lib/youth/world');
const { FEATURES, isAdminOnlyFeature } = await import('@/lib/features/flags');

const NEW_YORK = -73.97, TEL_AVIV = 34.78, TOKYO = 139.7;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const FULL = { sleepSeconds: 25000, restingHr: 48, sleepScore: 80 };
/** The hour (UTC) each one wakes; before it Garmin has nothing for that date. */
const WAKES: Record<string, number> = { ny: 11, ny2: 11, home: 4, back: 4, tokyo: 0, treadmill: 4 };
const person = (id: string, extra: object = {}) => db.tables.athletes.push({ id, garmin_auth: id, is_academy: false, status: 'active', ...extra });
const run = (athlete_id: string, start_time: string, start_lng: number | null) => db.tables.athlete_activities.push({ id: `${athlete_id}${start_time}`, athlete_id, start_time, start_lng });
const night = (who: string, date: string) => db.tables.athlete_wellness.find((r: any) => r.athlete_id === who && r.date === date) as any;
const cron = (secret = 'test-secret') => GET(new Request('http://x/api/cron/wellness-west', { headers: { authorization: `Bearer ${secret}` } }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('CRON_SECRET', 'test-secret');
  resetGarminBrake();
  clearYouthCache();
  h.on = true; h.asked = []; h.persist.mockClear();
  h.answer = (who, date) => (Date.now() >= Date.parse(`${date}T00:00:00Z`) + WAKES[who] * 3_600_000 ? FULL : { sleepSeconds: null, restingHr: null });
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'garmin_auth', 'is_academy', 'status', 'is_youth', 'birth_date'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'start_lng'],
      athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr', 'sleep_score', 'fetched_at'],
    },
    unique: { athlete_wellness: [['athlete_id', 'date']] },
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it('New York has the night the same day; nobody else is asked, and the next morning asks one date fewer', async () => {
  for (const id of ['ny', 'home', 'back', 'tokyo', 'treadmill']) person(id);
  run('ny', '2026-12-20T07:00:00Z', NEW_YORK);
  run('home', '2026-12-20T07:00:00Z', TEL_AVIV);
  run('back', '2026-12-18T07:00:00Z', NEW_YORK); run('back', '2026-12-21T07:00:00Z', TEL_AVIV);
  run('tokyo', '2026-12-20T07:00:00Z', TOKYO);
  run('treadmill', '2026-12-20T07:00:00Z', null);
  at('2026-12-22T05:40:00Z');
  await sweepWellness(db.client as never);
  expect(night('ny', '2026-12-22').sleep_seconds).toBeNull(); // 00:40 there: the night has not been slept
  for (const id of ['home', 'back', 'tokyo', 'treadmill']) expect(night(id, '2026-12-22').sleep_seconds, id).toBe(25000);
  const before = JSON.stringify(db.tables.athlete_wellness.filter((r: any) => !(r.athlete_id === 'ny' && r.date === '2026-12-22')));

  at('2026-12-22T16:40:00Z');
  h.asked = [];
  expect(await (await cron()).json()).toEqual({ ok: true, west: 1, asked: 1, stored: 1, failed: 0, stopped: null });
  expect(h.asked).toEqual(['ny 2026-12-22']);
  expect(night('ny', '2026-12-22')).toMatchObject({ sleep_seconds: 25000, resting_hr: 48, sleep_score: 80 });
  expect(JSON.stringify(db.tables.athlete_wellness.filter((r: any) => !(r.athlete_id === 'ny' && r.date === '2026-12-22')))).toBe(before);

  // Asked again the same day: the night is there.
  h.asked = [];
  await cron();
  expect(h.asked).toEqual([]);

  at('2026-12-23T05:40:00Z');
  await sweepWellness(db.client as never);
  expect(h.asked.filter((c) => c.startsWith('ny '))).toEqual(['ny 2026-12-23']); // without the second look: 22 and 23
});

it('switched off, or with a wrong secret: nothing is read and Garmin is not called', async () => {
  person('ny'); run('ny', '2026-12-20T07:00:00Z', NEW_YORK);
  at('2026-12-22T16:40:00Z');
  expect((await cron('wrong')).status).toBe(401);
  h.on = false;
  expect(await (await cron()).json()).toEqual({ ok: true, skipped: 'switch_off' });
  expect(h.asked).toEqual([]);
  expect(FEATURES.wellness_west_nights.defaultEnabled).toBe(false);
  expect(isAdminOnlyFeature('wellness_west_nights')).toBe(true);
});

it('an empty night writes nothing; an old trip, a member who left and one without Garmin are not asked', async () => {
  person('ny'); run('ny', '2026-12-20T07:00:00Z', NEW_YORK);
  person('old'); run('old', '2026-12-01T07:00:00Z', NEW_YORK);
  person('gone', { status: 'removed' }); run('gone', '2026-12-20T07:00:00Z', NEW_YORK);
  person('strava', { garmin_auth: null }); run('strava', '2026-12-20T07:00:00Z', NEW_YORK);
  h.answer = () => ({ sleepSeconds: null, restingHr: null });
  at('2026-12-22T16:40:00Z');
  expect(await readWestNights(db.client as never)).toMatchObject({ asked: 1, stored: 0, failed: 0 });
  expect(h.asked).toEqual(['ny 2026-12-22']);
  expect(db.tables.athlete_wellness).toEqual([]);
});

it('a rate limit stops the pass; another error costs one person only; tokens are kept either way', async () => {
  for (const id of ['ny', 'ny2']) { person(id); run(id, '2026-12-20T07:00:00Z', NEW_YORK); }
  at('2026-12-22T16:40:00Z');
  h.answer = () => { throw new Error('ERROR: (429), Too Many Requests'); };
  expect(await readWestNights(db.client as never)).toMatchObject({ asked: 1, failed: 1, stopped: 'rate_limit' });
  h.asked = [];
  h.answer = (who) => { if (who === 'ny') throw new Error('ERROR: (503), Unavailable'); return FULL; };
  expect(await readWestNights(db.client as never)).toMatchObject({ asked: 2, failed: 1, stored: 1, stopped: null });
  expect(h.persist).toHaveBeenCalledTimes(3);
  h.asked = [];
  tripGarminBrake();
  expect(await readWestNights(db.client as never)).toMatchObject({ asked: 0, stopped: 'rate_limit' });
  expect(h.asked).toEqual([]);
});

it('under 21: never asked, start point or not; everybody else as before', async () => {
  person('ny'); run('ny', '2026-12-20T07:00:00Z', NEW_YORK);
  person('young', { is_youth: true }); run('young', '2026-12-20T07:00:00Z', NEW_YORK);
  at('2026-12-22T16:40:00Z');
  expect(await readWestNights(db.client as never)).toEqual({ west: 1, asked: 1, stored: 1, failed: 0, stopped: null });
  expect(h.asked).toEqual(['ny 2026-12-22']);
  expect(night('young', '2026-12-22')).toBeUndefined();
});

it('under 21 by the birth date alone is not asked; 21 today is; no birth date and no mark is, as isUnder21 has it', async () => {
  const born: Record<string, string | null> = { tomorrow21: '2005-12-23', today21: '2005-12-22', adult: '1985-05-05', unknown: null };
  for (const [id, birth_date] of Object.entries(born)) { person(id, { birth_date }); run(id, '2026-12-20T07:00:00Z', NEW_YORK); }
  h.answer = () => FULL;
  at('2026-12-22T16:40:00Z');
  expect(await readWestNights(db.client as never)).toMatchObject({ asked: 3, stored: 3, failed: 0 });
  expect(h.asked.sort()).toEqual(['adult 2026-12-22', 'today21 2026-12-22', 'unknown 2026-12-22']);
  expect(night('tomorrow21', '2026-12-22')).toBeUndefined();
});

/** Every read that names `is_youth` or `birth_date` answers with an error. */
const unreadable = (names = /is_youth|birth_date/) => {
  const real = db.client as any;
  const broken: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok) : () => broken) });
  return new Proxy(real, { get: (t, k) => (k !== 'from' ? t[k] : (table: string) => {
    const q = t.from(table);
    return new Proxy(q, { get: (o, m) => (m === 'select' ? (cols: string) => (names.test(cols) ? broken : o.select(cols)) : o[m]) });
  }) });
};

it.each([['no list yet', false], ['an older list is still kept', true]])('the under-21 list cannot be read (%s): Garmin is asked for nobody', async (_name, kept) => {
  person('ny'); run('ny', '2026-12-20T07:00:00Z', NEW_YORK);
  at('2026-12-22T16:30:00Z');
  if (kept) await youthAthleteIds(db.client as never);
  at('2026-12-22T16:40:00Z');
  expect(await readWestNights(unreadable() as never)).toMatchObject({ asked: 0, stored: 0, stopped: kept ? null : 'list_unread' });
  expect(h.asked).toEqual([]);
  expect(db.tables.athlete_wellness).toEqual([]);
});

it('the birth date alone cannot be read: not asked', async () => {
  person('ny', { birth_date: '1985-05-05' }); run('ny', '2026-12-20T07:00:00Z', NEW_YORK);
  at('2026-12-22T16:40:00Z');
  expect(await readWestNights(unreadable(/birth_date/) as never)).toMatchObject({ asked: 0, stored: 0 });
  expect(h.asked).toEqual([]);
});

it('16:40 UTC is the same date in Israel in summer and winter, and the morning run is where it was', () => {
  const crons = JSON.parse(readFileSync('vercel.json', 'utf8')).crons as Array<{ path: string; schedule: string }>;
  expect(crons.filter((c) => c.path.startsWith('/api/cron/wellness'))).toEqual([
    { path: '/api/cron/wellness', schedule: '40 5 * * *' }, { path: '/api/cron/wellness-west', schedule: '40 16 * * *' },
  ]);
  for (const d of ['2026-07-01', '2026-10-25', '2026-12-22', '2027-03-26'])
    expect(new Date(`${d}T16:40:00Z`).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' })).toBe(d);
});
