import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** `only_me_everywhere` on the pack page, the earlier record of a run page, results-v2, a teammate's profile and the records of one run, through the real handlers. Synthetic people. */
const h = vi.hoisted(() => ({ db: null as unknown as { client: unknown }, snapshot: null as unknown, user: {} as Record<string, unknown> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.user }) }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));
vi.mock('@/lib/prs/club-records-store', async (orig) => ({ ...(await orig<object>()), readClubRecords: async () => h.snapshot }));
vi.mock('@/lib/records/server', async (orig) => ({
  ...(await orig<object>()),
  readRoster: async () => ['ann', 'ben', 'cat'].map((id) => ({ id, name: id, avatarUrl: null, groupId: 'g1', groupIndex: null, optOut: false, hidesPace: false })),
}));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set(), hiddenFromCaller: async () => false }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthWorldActive: async () => false }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({ ...(await orig<object>()), isPendingAthlete: async () => false }));
vi.mock('@/lib/records/pace-privacy', async (orig) => ({ ...(await orig<object>()), athleteHidesPace: async () => false }));
const t = Array.from({ length: 1301 }, (_, i) => i);
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: async () => ({ series: { t, d: t.map((s) => s * 4) }, laps: [] }) }));

import { GET as packGet } from '@/app/api/pack-page/route';
import { GET as analysisGet } from '@/app/api/activities/analysis/route';
import { GET as statsGet } from '@/app/api/athletes/[id]/stats/route';
import { GET as runGet } from '@/app/api/athletes/[id]/records/run/[activityId]/route';
import { GET as resultsGet } from '@/app/api/race-live/[eventId]/results-v2/route';

const NOW = '00000000-0000-4000-8000-0000000000b2';
const member = (id: string) => ({ athleteId: id, groupId: 'g1', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] });
const COACH = { ...member('coach'), isStaff: true, role: 'coach', roles: ['coach'] };
let db: ReturnType<typeof createMemoryDb>;
let marksDown = false;
const run = (id: string, who: string, start: string, distance: number, duration: number) => ({
  id, athlete_id: who, activity_name: `run ${id}`, activity_type: 'running', start_time: start, distance, duration, elapsed_duration: duration, average_pace: null,
  start_lat: null, start_lng: null, laps: null, executed_workout: null, training_effect: null, garmin_activity_id: 1, strava_activity_id: null, apple_workout_uuid: null, has_polyline: true, elevation_gain: null, calories: null,
});
// Ann: 20:00, then her best 18:20, then the open run whose page is read. Ben 19:10. Both ran the race.
const RUNS = [
  run('a1', 'ann', '2026-11-02T06:00:00', 5000, 1200), run('a2', 'ann', '2026-11-10T06:00:00', 5000, 1100), run(NOW, 'ann', '2026-11-20T06:00:00', 5200, 1300),
  run('b1', 'ben', '2026-11-12T06:00:00', 5000, 1150),
  run('ann-race', 'ann', '2026-12-06T08:16:30', 42450, 11530), run('ben-race', 'ben', '2026-12-06T09:17:00', 42300, 13100),
];
const [a1, a2, , b1] = RUNS;
const brk = (r: typeof a1) => ({ date: r.start_time, seconds: r.duration, activityId: r.id, activityName: r.activity_name });
const entry = (r: typeof a1) => ({ ...brk(r), athleteId: r.athlete_id, name: r.athlete_id, groupId: 'g1', gender: null, fromSegment: false, source: 'auto', note: null });
const mark = (...ids: string[]) => { for (const c of db.tables.feed_items) if (ids.includes(c.activity_id)) c.visibility = 'private'; };
const turn = (enabled: boolean) => { db.tables.feature_enablements = [{ feature: 'only_me_everywhere', scope_type: 'club', scope_id: '*', enabled }]; };

beforeEach(() => {
  marksDown = false;
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
      feed_items: ['id', 'type', 'author_athlete_id', 'activity_id', 'visibility', 'payload', 'deleted_at'],
      athlete_activities: Object.keys(a1), athletes: ['id', 'name', 'group_id', 'hr_trace_public', 'default_hidden_fields', 'is_test_account'],
      athlete_pr_overrides: ['athlete_id', 'bucket_key', 'seconds', 'achieved_on', 'note', 'hidden'], athlete_pr_exclusions: ['athlete_id', 'activity_id', 'bucket_key'],
      groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'], coaches: ['id', 'name'],
      weekly_plans: ['athlete_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'], day_sessions: ['session_date', 'title', 'published_at'],
      events: ['id', 'name', 'location', 'date', 'race_class', 'distances'], race_live_config: ['event_id', 'race_start_at', 'race_time_zone'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out'], race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      race_result_links: ['event_id', 'athlete_id', 'decision', 'activity_id', 'decided_by', 'decided_at'],
    },
    fail: (q) => (marksDown && q.table === 'feed_items' && /activity_id, author_athlete_id/.test(q.columns ?? '') ? { code: 'XX000', message: 'down' } : null),
  });
  h.db = db;
  const T = db.tables;
  T.athlete_activities.push(...RUNS);
  T.feed_items.push(...RUNS.map((r) => ({ id: `c-${r.id}`, type: 'activity', author_athlete_id: r.athlete_id, activity_id: r.id, visibility: 'club', payload: null, deleted_at: null })));
  T.athletes.push(...['ann', 'ben', 'cat'].map((id) => ({ id, name: id, group_id: 'g1', hr_trace_public: true, default_hidden_fields: [], is_test_account: false })));
  T.groups.push({ id: 'g1', name: 'Pack 1', coach_id: 'c1', pace_profile: null, created_at: '2026-01-01' });
  T.events.push({ id: 'ev', name: 'Valencia Marathon', location: 'Valencia', date: '2026-12-06', race_class: 'marathon', distances: ['42.2K'] });
  T.race_live_config.push({ event_id: 'ev', race_start_at: '2026-12-06T07:15:00.000Z', race_time_zone: null });
  T.race_entries.push(...['ann', 'ben', 'cat'].map((id) => ({ event_id: 'ev', athlete_id: id, bib: null, live_opt_out: false })));
  T.race_splits.push({ event_id: 'ev', athlete_id: 'ann', point: 'finish', elapsed_sec: 11518, source: 'manual', recorded_at: 'x' });
  h.snapshot = {
    computedAt: new Date(Date.now() - Math.random() * 1e6).toISOString(), athleteCount: 3,
    buckets: [{ key: '5k', label: '5', meters: 5000, entries: [entry(a2), entry(b1)] }], breaks: { '5k': { ann: [brk(a1), brk(a2)], ben: [brk(b1)] } },
  };
  turn(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const answer = async (who: Record<string, unknown>, get: () => Promise<Response>) => { h.user = who; const r = await get(); expect(r.status).toBe(200); return r.json(); };
const gone = async (who: Record<string, unknown>, get: () => Promise<Response>) => { h.user = who; expect((await get()).status).toBe(404); };
const marksRead = () => db.log.filter((q) => q.table === 'feed_items' && /activity_id, author_athlete_id/.test(q.columns ?? '')).length;

describe('the best time on the pack page', () => {
  const pack = (who: Record<string, unknown>) => answer(who, () => packGet(new Request('http://x/api/pack-page?slug=pack1')));
  const times = (b: { members: Array<{ athleteId: string; pb: { time: string } | null }> }) => Object.fromEntries(b.members.map((m) => [m.athleteId, m.pb?.time ?? null]));

  it('off: as before, and the marks are not read', async () => {
    turn(false); mark('a2');
    expect(times(await pack(member('ben')))).toEqual({ ann: '18:20', ben: '19:10', cat: null });
    expect(marksRead()).toBe(0);
  });
  it('on: a teammate gets the next best; the runner and staff get the marked run', async () => {
    mark('a2');
    const seen = await pack(member('ben'));
    expect(times(seen)).toEqual({ ann: '20:00', ben: '19:10', cat: null });
    expect(seen).not.toHaveProperty('missing');
    expect(JSON.stringify(seen)).not.toMatch(/run a2|18:20/);
    for (const who of [member('ann'), COACH]) expect(times(await pack(who)).ann).toBe('18:20');
  });
  it('on, the marks not read: no best time but your own, and the answer says so', async () => {
    marksDown = true;
    const seen = await pack(member('ben'));
    expect(times(seen)).toEqual({ ann: null, ben: '19:10', cat: null });
    expect(seen.missing).toEqual(['marks']);
    expect(await pack(COACH)).not.toHaveProperty('missing');
  });
});

describe("a teammate's earlier record on the run page", () => {
  const prior = async (who: Record<string, unknown>) => (await answer(who, () => analysisGet(new Request(`http://x/api/activities/analysis?activityId=${NOW}`)))).prs['5k'];

  it('off: the run it is from goes by its own mark, and the marks of the whole club are not read', async () => {
    turn(false);
    expect(await prior(member('ben'))).toEqual({ seconds: 1100, date: '2026-11-10' });
    mark('a2');
    expect(await prior(member('ben'))).toBeNull();
    expect(marksRead()).toBe(0);
  });
  it('on: a teammate gets none, and not the one before it; the runner and staff get the marked run', async () => {
    mark('a2');
    expect(await prior(member('ben'))).toBeNull();
    for (const who of [member('ann'), COACH]) expect(await prior(who)).toEqual({ seconds: 1100, date: '2026-11-10' });
  });
  it('on, the marks not read: a teammate does not get the run page, the runner gets theirs', async () => {
    marksDown = true;
    await gone(member('ben'), () => analysisGet(new Request(`http://x/api/activities/analysis?activityId=${NOW}`)));
    expect(marksRead()).toBeGreaterThan(0);
    expect(await prior(member('ann'))).toEqual({ seconds: 1100, date: '2026-11-10' });
  });
});

describe('results-v2', () => {
  type Line = { athleteId: string; officialSec?: number; watch?: { activityId: string } | null };
  const results = async (who: Record<string, unknown>) => {
    const b = await answer(who, () => resultsGet(new Request('http://x/api/race-live/ev/results-v2') as never, { params: Promise.resolve({ eventId: 'ev' }) }));
    const line = (r: Line) => [r.athleteId, r.watch?.activityId ?? null];
    return { official: b.official.map((r: Line) => [...line(r), r.officialSec]), unofficial: b.unofficial.map(line), noTime: b.noTime.map((r: Line) => r.athleteId), text: JSON.stringify(b), missing: b.missing };
  };
  const WHOLE = { official: [['ann', 'ann-race', 11518]], unofficial: [['ben', 'ben-race']], noTime: ['cat'] };

  it('off: as before, and the marks are not read', async () => {
    turn(false); mark('ann-race', 'ben-race');
    expect(await results(member('cat'))).toMatchObject(WHOLE);
    expect(marksRead()).toBe(0);
  });
  it('on: the official time stays and the marked watch runs go; the runner gets their own, staff get all', async () => {
    mark('ann-race', 'ben-race');
    const seen = await results(member('cat'));
    expect(seen).toMatchObject({ official: [['ann', null, 11518]], unofficial: [] });
    expect([...seen.noTime].sort()).toEqual(['ben', 'cat']);
    expect(seen.text).not.toMatch(/ann-race|ben-race|11530|13100/);
    expect(await results(member('ben'))).toMatchObject({ official: [['ann', null, 11518]], unofficial: [['ben', 'ben-race']], noTime: ['cat'] });
    expect(await results(COACH)).toMatchObject(WHOLE);
  });
  it('on, the marks not read: official times and your own run only, and the answer says so', async () => {
    marksDown = true;
    expect(await results(member('ben'))).toMatchObject({ official: [['ann', null, 11518]], unofficial: [['ben', 'ben-race']], noTime: ['cat'], missing: ['marks'] });
    expect((await results(COACH)).missing).toBeUndefined();
  });
});

describe("a teammate's profile and the records of one run", () => {
  const params = (more: object = {}) => ({ params: Promise.resolve({ id: 'ann', ...more }) }) as never;
  const profile = async (who: Record<string, unknown>, qs = '') => {
    const b = await answer(who, () => statsGet(new Request(`http://x/api/athletes/ann/stats${qs}`), params()));
    const five = b.prs.find((p: { key: string }) => p.key === '5k');
    return { seconds: five.seconds, date: five.date?.slice(0, 10) ?? null, history: b.prHistory['5k'].map((x: { activityId: string }) => x.activityId), year: b.prYearBests['5k']?.seconds ?? b.prYearBests['5k'] ?? null,
      out: (b.prExcluded['5k'] ?? []).map((x: { activityId: string }) => x.activityId), km: b.totalKm, missing: b.missing };
  };
  const one = async (who: Record<string, unknown>, activityId = 'a1') => answer(who, () => runGet(new Request('http://x/r'), params({ activityId })));
  const noPage = (who: Record<string, unknown>, activityId: string) => gone(who, () => runGet(new Request('http://x/r'), params({ activityId })));
  const copy = { ...run('a2s', 'ann', '2026-11-10T06:00:20', 5000, 1102), garmin_activity_id: null, strava_activity_id: 9 };
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-15T10:00:00Z'), toFake: ['Date'] }); db.tables.athlete_activities.push(copy); });
  afterEach(() => { vi.useRealTimers(); });

  it('profile, off: as decided before (the time stays, the run is not named), and the marks are not read', async () => {
    turn(false); mark('a2');
    expect(await profile(member('ben'))).toMatchObject({ seconds: 1100, date: '2026-11-10', year: 1100 });
    expect(marksRead()).toBe(0);
  });
  it("profile, on: the record, the year's best, the history and the runs taken out are without the marked run and its copy; km stay", async () => {
    mark('a2');
    db.tables.athlete_pr_exclusions.push({ athlete_id: 'ann', activity_id: 'ann-race', bucket_key: '5k' }, { athlete_id: 'ann', activity_id: 'a2', bucket_key: '5k' });
    const own = await profile(member('ann'));
    expect(own.out.sort()).toEqual(['a2', 'ann-race']);
    db.tables.athlete_pr_exclusions.length = 0;
    const seen = await profile(member('ben'));
    expect(seen).toEqual({ seconds: 1200, date: '2026-11-02', history: ['a1'], year: 1200, out: [], km: own.km, missing: undefined });
    expect(await profile(member('ann'), '?as=member')).toEqual(seen);
    for (const who of [member('ann'), COACH]) expect(await profile(who)).toMatchObject({ seconds: 1100, year: 1100 });
    db.tables.athlete_pr_exclusions.push({ athlete_id: 'ann', activity_id: 'a2', bucket_key: '5k' });
    expect((await profile(member('ben'))).out).toEqual([]);
  });
  it('profile, on, the marks not read: no record of theirs but a stated one, and the answer says so', async () => {
    marksDown = true;
    db.tables.athlete_pr_exclusions.push({ athlete_id: 'ann', activity_id: 'a2', bucket_key: '5k' });
    const seen = await profile(member('ben'));
    expect(seen).toMatchObject({ seconds: null, history: [], year: null, out: [], missing: ['marks'] });
    expect(await profile(member('ann'))).toMatchObject({ seconds: 1102, missing: undefined });
    expect(seen.km).toBe((await profile(member('ann'))).km);
    db.tables.athlete_pr_overrides.push({ athlete_id: 'ann', bucket_key: '5k', seconds: 1080, achieved_on: '2025-01-01', note: null, hidden: false });
    expect(await profile(member('ben'))).toMatchObject({ seconds: 1080, date: '2025-01-01' });
  });

  it("one run, off: the record without it is the runner's own", async () => {
    turn(false); mark('a2');
    expect((await one(member('ben'))).records[0]).toMatchObject({ bucket: '5k', seconds: 1200, current: false, instead: { seconds: 1100, activityId: 'a2' } });
    expect(marksRead()).toBe(0);
  });
  it('one run, on: nothing of the marked run or its copy; the runner and staff as before', async () => {
    mark('a2');
    const seen = await one(member('ben'));
    expect(seen.records[0]).toMatchObject({ bucket: '5k', seconds: 1200, current: true });
    expect(JSON.stringify(seen)).not.toMatch(/a2|2026-11-10|1100|1102/);
    await noPage(member('ben'), 'a2s');
    for (const who of [member('ann'), COACH]) expect((await one(who)).records[0].instead).toMatchObject({ activityId: 'a2' });
  });
  it('one run, on, the marks not read: not there for a teammate, as before for the runner', async () => {
    marksDown = true;
    await noPage(member('ben'), 'a1');
    expect(await one(member('ann'))).not.toHaveProperty('missing');
  });
});
