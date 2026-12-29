import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import type { ClubRecordsSnapshot } from '@/lib/prs/club-records-store';

/** `only_me_everywhere`: a run marked "רק אני" on the record boards, in the race results and on the record cards. Synthetic people. */
const h = vi.hoisted(() => ({
  db: null as unknown as { client: unknown }, snapshot: null as unknown, user: {} as Record<string, unknown>,
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({
  authError: (await orig<typeof import('@/lib/auth-session')>()).authError,
  requireSession: async () => ({ ok: true, user: h.user }), requireAthlete: async () => ({ ok: true, user: h.user }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.user }) }));
vi.mock('@/lib/records/gate', () => ({ recordsGate: async () => ({ out: null, caller: h.user }) }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set(), hiddenFromCaller: async () => false, hiddenPlus: (a: unknown) => a, visibilityFromIds: async () => ({ sees: () => true, hidden: new Set(), scope: null }) }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope: null, hidden: new Set(), sees: () => true }), isTestCaller: async () => false,
}));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => Object.assign(new Set(), { ids: new Set(), failed: false }), withoutYouthRecords: (s: unknown) => s, youthWorldActive: async () => false }));
vi.mock('@/lib/records/server', async (orig) => ({
  ...(await orig<object>()), officialActivityIds: async () => new Set(), benchmarkBests: async () => [],
  readRoster: async () => ['ann', 'ben', 'cat'].map((id) => ({ id, name: id, groupId: 'g1', gender: null, ageBand: null })),
}));
vi.mock('@/lib/prs/club-records-store', async (orig) => ({ ...(await orig<object>()), getClubRecords: async () => ({ snapshot: h.snapshot, recomputed: false }), readClubRecords: async () => h.snapshot }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ byAthlete: new Map() }) }));
vi.mock('@/lib/moderation/blocks', () => ({ blockedAuthorIds: async () => new Set() }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({ ...(await orig<object>()), pendingAthleteIds: async () => new Set() }));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({}) }));
vi.mock('@/lib/activities/strength-feed', () => ({ strengthForFeed: async (_: unknown, items: unknown[]) => items, loadStrength: async () => ({}), strengthActivityIds: () => [], applyStrength: (items: unknown[]) => items }));
vi.mock('@/lib/feed/project', () => ({ FEED_SELECT: '*', projectFeedItem: (r: { id: string; payload: unknown }) => ({ id: r.id, payload: r.payload }) }));

import { GET as boardGet } from '@/app/api/club/records/route';
import { GET as podiumGet } from '@/app/api/club/records/podium/route';
import { GET as championsGet } from '@/app/api/records/champions/route';
import { GET as itemGet, PATCH as itemPatch } from '@/app/api/feed/items/[id]/route';
import { GET as feedGet } from '@/app/api/feed/route';
import { POST as likePost } from '@/app/api/feed/like/route';
import { itemHiddenByAudience } from '@/lib/feed/audience';
import { recipientsWhoMaySee } from '@/lib/feed/author-gate';
import { readOnlyMeRuns, withoutOnlyMeCards } from '@/lib/feed/only-me';
import { loadRaceResults } from '@/lib/race-live/results';

const member = (id: string) => ({ athleteId: id, groupId: 'g1', isStaff: false, isSuperUser: false, name: id });
const COACH = { ...member('coach'), isStaff: true };
type Db = ReturnType<typeof createMemoryDb>;
let db: Db;
let failing: string[] = [];
const run = (id: string, who: string, day: string, duration: number, more: Record<string, unknown> = {}) => ({
  id, athlete_id: who, activity_name: `run ${id}`, activity_type: 'running', start_time: `2026-11-${day}T06:00:00`, distance: 5000, duration,
  source: 'garmin', laps: null, garmin_activity_id: 1, strava_activity_id: null, elapsed_duration: duration, ...more,
});
const card = (id: string, who: string, activity: string | null, visibility = 'club', payload: unknown = null) =>
  ({ id, type: payload ? 'achievement' : 'activity', author_athlete_id: who, activity_id: activity, visibility, payload, body: null, media: null, deleted_at: null, occurred_at: '2026-11-20T08:00:00Z' });
const entry = (r: ReturnType<typeof run>) => ({
  athleteId: r.athlete_id, name: r.athlete_id, groupId: 'g1', gender: null, seconds: r.duration, date: r.start_time, activityId: r.id,
  activityName: r.activity_name, fromSegment: false, source: 'auto' as const, note: null,
});
const brk = (r: ReturnType<typeof run>) => ({ date: r.start_time, seconds: r.duration, activityId: r.id, activityName: r.activity_name });
const mark = (activity: string, visibility = 'private') => { for (const c of db.tables.feed_items) if (c.activity_id === activity) c.visibility = visibility; };
const turn = (enabled: boolean) => { db.tables.feature_enablements = [{ feature: 'only_me_everywhere', scope_type: 'club', scope_id: '*', enabled }]; };

// Ann: 20:00, then her best 18:20, which a second source holds as well. Ben 19:10. Cat stated 21:00 by hand.
const [a1, a2, a2copy, b1] = [run('a1', 'ann', '02', 1200), run('a2', 'ann', '10', 1100), run('a2s', 'ann', '10', 1102, { source: 'strava', start_time: '2026-11-10T06:00:20' }), run('b1', 'ben', '12', 1150)];

beforeEach(() => {
  failing = [];
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
      feed_items: ['id', 'type', 'author_athlete_id', 'activity_id', 'visibility', 'visibility_source', 'payload', 'body', 'media', 'deleted_at', 'occurred_at'],
      athlete_activities: Object.keys(a1), athletes: ['id', 'name', 'group_id', 'role', 'extra_roles', 'is_super_user', 'email', 'approved'],
      athlete_pr_overrides: ['athlete_id', 'bucket_key', 'seconds', 'achieved_on', 'note', 'hidden'], athlete_pr_exclusions: ['athlete_id', 'activity_id', 'bucket_key'],
      events: ['id', 'date'], race_entries: ['event_id', 'athlete_id', 'bib', 'goal_sec', 'live_opt_out'], race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source'],
    },
    fail: (q) => (failing.includes(q.table) || (failing.includes('marks') && q.table === 'feed_items' && /activity_id, author_athlete_id/.test(q.columns ?? ''))
      || (failing.includes('part') && q.filters.some((f) => f.includes('(r100,'))) ? { code: 'XX000', message: 'down' } : null),
  });
  h.db = db;
  db.tables.athlete_activities.push(a1, a2, a2copy, b1);
  db.tables.feed_items.push(card('c-a1', 'ann', 'a1'), card('c-a2', 'ann', 'a2'), card('c-b1', 'ben', 'b1'));
  h.snapshot = {
    computedAt: new Date(Date.now() - Math.random() * 1e6).toISOString(), athleteCount: 3,
    buckets: [{ key: '5k', label: '5', meters: 5000, entries: [entry(a2), entry(b1), { ...entry(b1), athleteId: 'cat', name: 'cat', seconds: 1260, activityId: null, activityName: null, source: 'manual', date: '2025-01-01' }] }],
    breaks: { '5k': { ann: [brk(a1), brk(a2)], ben: [brk(b1)] } },
  } as ClubRecordsSnapshot;
  turn(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const req = (path: string, init?: RequestInit) => new Request(`https://x.test${path}`, init);
const board = async (who: Record<string, unknown>) => { h.user = who; const r = await boardGet(req('/api/club/records')); expect(r.status).toBe(200); return r.json(); };
const names = (b: { buckets: Array<{ entries: Array<{ athleteId: string; seconds: number }> }> }) => b.buckets[0].entries.map((e) => [e.athleteId, e.seconds]);
const WHOLE = [['ann', 1100], ['ben', 1150], ['cat', 1260]];

describe('the record boards', () => {
  it('off: the same answer with a marked run as without one, and the marks are not read', async () => {
    turn(false);
    const before = await board(member('ben'));
    mark('a2');
    expect(await board(member('ben'))).toEqual(before);
    expect(names(before)).toEqual(WHOLE);
    expect(db.log.filter((q) => q.table === 'feed_items' && q.filters.some((f) => f.includes('visibility')))).toEqual([]);
  });

  it('on: another member gets the next best run, in the table, the history and nowhere the marked one or its copy', async () => {
    expect(names(await board(member('ben')))).toEqual(WHOLE);
    mark('a2');
    const seen = await board(member('ben'));
    expect(names(seen)).toEqual([['ben', 1150], ['ann', 1200], ['cat', 1260]]);
    expect(seen.tables['5k'].map((r: { athleteId: string; rank: number }) => [r.athleteId, r.rank])).toEqual([['ben', 1], ['ann', 2], ['cat', 3]]);
    expect(seen.history['5k'].map((x: { activityId: string }) => x.activityId)).toEqual(['a1', 'b1']);
    expect(JSON.stringify(seen)).not.toMatch(/a2|2026-11-10/);
  });

  it('only the copy is on the board: it is the same run', async () => {
    mark('a2');
    (h.snapshot as ClubRecordsSnapshot).buckets[0].entries[0] = entry(a2copy);
    (h.snapshot as ClubRecordsSnapshot).breaks!['5k'].ann = [brk(a1), brk(a2copy)];
    expect(names(await board(member('ben')))).toEqual([['ben', 1150], ['ann', 1200], ['cat', 1260]]);
  });

  it('the runner and staff keep everything; opened again, everybody does', async () => {
    mark('a2');
    expect(names(await board(member('ann')))).toEqual(WHOLE);
    expect(names(await board(COACH))).toEqual(WHOLE);
    mark('a2', 'club');
    expect(names(await board(member('ben')))).toEqual(WHOLE);
  });

  it('the marks not read: the boards, the podium and the month answer 503 with a code; staff get the board', async () => {
    failing = ['marks'];
    const asked = [() => boardGet(req('/api/club/records')), () => boardGet(req('/api/club/records?view=buckets')), () => podiumGet(req('/api/club/records/podium')), () => championsGet(req('/api/records/champions?month=2026-11'))];
    h.user = member('ben');
    for (const ask of asked) {
      const r = await ask();
      expect(r.status).toBe(503);
      expect(await r.json()).toEqual({ error: expect.any(String), code: 'unavailable' });
    }
    expect(names(await board(COACH))).toEqual(WHOLE);
    failing = [];
    expect(names(await board(member('ben')))).toEqual(WHOLE);
  });

  it('the other runs of that runner not read: the marked one is out and nothing takes its place', async () => {
    mark('a2'); failing = ['athlete_activities'];
    const seen = await board(member('ben'));
    expect(names(seen)).toEqual([['ben', 1150], ['cat', 1260]]);
    expect(JSON.stringify(seen)).not.toContain('a2');
    failing = [];
    expect(names(await board(member('ben')))[1]).toEqual(['ann', 1200]);
  });

  it('the podium and the award of the month follow', async () => {
    h.user = member('ben');
    const podium = async () => (await (await podiumGet(req('/api/club/records/podium'))).json()).podiums['5k'].rows.map((r: { athleteId: string }) => r.athleteId);
    const award = async () => (await (await championsGet(req('/api/records/champions?month=2026-11'))).json()).newRecord;
    expect((await podium())[0]).toBe('ann');
    expect(await award()).toMatchObject({ athleteId: 'ann', seconds: 1100 });
    mark('a2');
    expect((await podium()).slice(0, 2)).toEqual(['ben', 'ann']);
    expect(await award()).toMatchObject({ athleteId: 'ben', seconds: 1150 });
  });
});

describe('the switch itself not read', () => {
  /** A server that has just started: nothing about the switch is known yet. */
  const fresh = async (defaultOn = false) => {
    vi.resetModules();
    ((await import('@/lib/features/flags')).FEATURES.only_me_everywhere as { defaultEnabled: boolean }).defaultEnabled = defaultOn;
    const [{ onlyMeOn }, { GET }] = [await import('@/lib/feed/only-me'), await import('@/app/api/club/records/route')];
    h.user = member('ben');
    return { on: () => onlyMeOn(db.client as never), ask: () => GET(req('/api/club/records')) };
  };
  const reads = (table: string) => db.log.filter((q) => q.table === table && (table !== 'feed_items' || q.filters.some((f) => f.includes('visibility')))).length;

  it('never read, and off in this deploy: asked twice, then off, and the boards answer as before', async () => {
    const s = await fresh();
    failing = ['feature_enablements', 'marks'];
    expect(await s.on()).toBe(false);
    expect(reads('feature_enablements')).toBe(2);
    const r = await s.ask();
    expect(r.status).toBe(200);
    expect(names(await r.json())).toEqual(WHOLE);
    expect(reads('feed_items')).toBe(0);
  });
  it('never read, and on in this deploy: on, so marks that are not read are a 503', async () => {
    const s = await fresh(true);
    failing = ['feature_enablements'];
    mark('a2');
    expect(names(await (await s.ask()).json())[1]).toEqual(['ann', 1200]);
    failing.push('marks');
    expect((await s.ask()).status).toBe(503);
  });
  it('read once: it stays what it was; a definite off reads no marks', async () => {
    const s = await fresh();
    expect(await s.on()).toBe(true);
    failing = ['feature_enablements', 'marks'];
    expect(await s.on()).toBe(true);
    expect((await s.ask()).status).toBe(503);
    failing = ['marks']; turn(false); db.log.length = 0;
    expect((await s.ask()).status).toBe(200);
    expect(reads('feed_items')).toBe(0);
    failing = ['feature_enablements', 'marks'];
    expect((await s.ask()).status).toBe(200);
  });
});

describe('long lists of ids', () => {
  it('the marks and the starts are read 100 ids at a time, and one part that fails is all of them', async () => {
    const ids = Array.from({ length: 230 }, (_, i) => `r${i}`);
    db.tables.athlete_activities.push(...ids.map((id) => run(`act-${id}`, id, '03', 1500)));
    db.tables.feed_items.push(...ids.map((id) => card(`c-${id}`, id, `act-${id}`, 'private')));
    const lists = (table: string) => db.log.filter((q) => q.table === table).map((q) => q.filters.find((f) => f.includes('=in.('))!.split(',').length);
    expect((await readOnlyMeRuns(db.client as never, ids))!.size).toBe(230);
    expect(lists('feed_items')).toEqual([100, 100, 30]);
    db.log.length = 0;
    // An undated card for each of them: every one is about a marked run.
    const cards = ids.map((id) => card(`p-${id}`, id, null, 'club', { kind: 'personal_record', athleteId: id, activityId: `act-${id}` }));
    expect(await withoutOnlyMeCards(db.client as never, member('cat'), cards)).toEqual([]);
    expect(lists('athlete_activities')).toEqual([100, 100, 30]);
    failing = ['part'];
    expect(await readOnlyMeRuns(db.client as never, ids)).toBeNull();
  });
});

describe('race results', () => {
  const race = async (who: Record<string, unknown>) => (await loadRaceResults(db.client as never, 'e1', who.athleteId as string, who)).runners.find((r) => r.athleteId === 'ann')!;
  beforeEach(() => {
    db.tables.events.push({ id: 'e1', date: '2026-11-15' });
    db.tables.athletes.push({ id: 'ann', name: 'Ann' });
    db.tables.race_entries.push({ event_id: 'e1', athlete_id: 'ann', bib: '7', goal_sec: null, live_opt_out: false });
    db.tables.athlete_activities.push(run('m1', 'ann', '15', 11000, { distance: 42300 }),
      run('m1s', 'ann', '15', 11010, { distance: 42350, garmin_activity_id: null, strava_activity_id: '9', source: 'strava' }));
    db.tables.feed_items.push(card('c-m1', 'ann', 'm1', 'private'));
  });

  it('on: no time and no run for others, neither copy; the runner and staff as before', async () => {
    expect(await race(member('ben'))).toMatchObject({ finishSec: null, activity: null });
    for (const who of [member('ann'), COACH]) expect(await race(who)).toMatchObject({ finishSec: 11000, activity: { activityId: 'm1' } });
  });
  it('the time of the race itself stays', async () => {
    db.tables.race_splits.push({ event_id: 'e1', athlete_id: 'ann', point: 'finish', elapsed_sec: 10990, source: 'manual' });
    expect(await race(member('ben'))).toMatchObject({ finishSec: 10990, source: 'manual', activity: null });
  });
  it('off: as before. Marks not read: no run of others', async () => {
    turn(false);
    expect(await race(member('ben'))).toMatchObject({ finishSec: 11000, activity: { activityId: 'm1' } });
    turn(true); mark('m1', 'club'); failing = ['marks'];
    expect(await race(member('ben'))).toMatchObject({ finishSec: null, activity: null });
    const whole = (who: Record<string, unknown>) => loadRaceResults(db.client as never, 'e1', who.athleteId as string, who);
    expect(await whole(member('ben'))).toMatchObject({ missing: ['marks'] });
    failing = [];
    expect(await whole(member('ben'))).not.toHaveProperty('missing');
  });
});

describe('the record cards', () => {
  const personal = card('p1', 'ann', null, 'club', { kind: 'personal_record', athleteId: 'ann', activityId: 'a2s', buckets: ['5k'] });
  const club = card('k1', 'ben', null, 'club', { kind: 'club_record', bucketKey: '5k', athleteId: 'ben', name: 'ben', seconds: 1090, activityId: 'b1', date: b1.start_time, previous: { athleteId: 'ann', name: 'ann', seconds: 1100, date: a2.start_time } });
  const shown = async (who: Record<string, unknown>) => (await withoutOnlyMeCards(db.client as never, who, [personal, club, card('x', 'ann', 'a1')] as never[])) as Array<typeof club>;
  const previous = (rows: Array<typeof club>) => (rows.find((r) => r.id === 'k1')?.payload as { previous: unknown } | undefined)?.previous;
  beforeEach(() => { db.tables.feed_items.push({ ...personal }, { ...club }); });

  it('follow the run: gone for others when it is marked, back when it is opened; nothing is written', async () => {
    expect((await shown(member('cat'))).map((r) => r.id)).toEqual(['p1', 'k1', 'x']);
    mark('a2');
    const seen = await shown(member('cat'));
    expect(seen.map((r) => r.id)).toEqual(['k1', 'x']);
    expect(previous(seen)).toBeNull();
    mark('a2', 'club');
    expect(previous(await shown(member('cat')))).toMatchObject({ name: 'ann' });
    expect(db.log.every((q) => q.op === 'select')).toBe(true);
  });

  it('the runner and staff keep them; off: everybody does, with no read of the marks', async () => {
    mark('a2');
    for (const who of [member('ann'), COACH]) expect((await shown(who)).map((r) => r.id)).toEqual(['p1', 'k1', 'x']);
    expect(previous(await shown(member('ann')))).toMatchObject({ name: 'ann' });
    turn(false); db.log.length = 0;
    expect((await shown(member('cat'))).map((r) => r.id)).toEqual(['p1', 'k1', 'x']);
    expect(db.log.map((q) => q.table)).toEqual(['feature_enablements']);
  });

  it('the marks not read: no card about a run of somebody else', async () => {
    failing = ['marks'];
    // A run of somebody else is on this page: the page is not answered, so the reader keeps the one on screen.
    await expect(shown(member('cat'))).rejects.toThrow('only-me marks not read');
    // Only record cards on it: they are left out.
    expect(await withoutOnlyMeCards(db.client as never, member('cat'), [personal, club] as never[])).toEqual([]);
    expect((await shown(member('ann'))).map((r) => r.id)).toContain('x');
  });

  it('by its id it is not there either, nor its comments, and nobody gets a push about it', async () => {
    mark('a2');
    db.tables.athletes.push(...['ann', 'cat'].map((id) => ({ id, name: id, group_id: 'g1', role: 'runner', extra_roles: [], is_super_user: false, email: null })));
    h.user = member('cat');
    expect((await itemGet(req('/api/feed/items/p1'), { params: Promise.resolve({ id: 'p1' }) })).status).toBe(404);
    expect(await itemHiddenByAudience(db.client as never, 'p1', member('cat'))).toBe(true);
    expect(await itemHiddenByAudience(db.client as never, 'p1', member('ann'))).toBe(false);
    expect(await recipientsWhoMaySee(db.client as never, 'p1', ['ann', 'cat'])).toEqual(['ann']);
    const like = () => likePost(req('/api/feed/like', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ itemId: 'p1', liked: true }) }));
    expect((await like()).status).toBe(404);
    const list = async () => ((await (await feedGet(req('/api/feed'))).json()).items as Array<{ id: string }>).map((i) => i.id).sort();
    expect(await list()).toEqual(['c-a1', 'c-b1', 'k1']);
    turn(false);
    expect(await list()).toEqual(['c-a1', 'c-b1', 'k1', 'p1']);
    expect((await itemGet(req('/api/feed/items/p1'), { params: Promise.resolve({ id: 'p1' }) })).status).toBe(200);
    expect(await recipientsWhoMaySee(db.client as never, 'p1', ['ann', 'cat'])).toEqual(['ann', 'cat']);
  });
});

describe('`visibilityEnforced` in the answer about my own post', () => {
  const params = { params: Promise.resolve({ id: 'c-a2' }) };
  const get = async () => (await (await itemGet(req('/api/feed/items/c-a2'), params)).json()).item;
  const patch = async (body: unknown) => {
    const r = await itemPatch(req('/api/feed/items/c-a2', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), params);
    expect(r.status).toBe(200);
    return (await r.json()).item;
  };

  it('on: GET and every PATCH answer carry it', async () => {
    h.user = member('ann');
    expect(await get()).toMatchObject({ visibility: 'club', visibilityEnforced: true });
    expect(await patch({ visibility: 'private', visibilityChosen: true })).toMatchObject({ visibility: 'private', visibilityEnforced: true });
    expect(await patch({ activityName: 'morning' })).toMatchObject({ visibility: 'private', visibilityEnforced: true });
    expect(await patch({ visibility: 'club', visibilityChosen: true })).toMatchObject({ visibility: 'club', visibilityEnforced: true });
  });
  it('off: neither has the key; and never for somebody else', async () => {
    h.user = member('ben');
    expect(Object.keys(await get())).toEqual(['id', 'payload']);
    turn(false); h.user = member('ann');
    expect(Object.keys(await get())).toEqual(['id', 'payload', 'visibility', 'hiddenChangeKnown']);
    expect(Object.keys(await patch({ visibility: 'private', visibilityChosen: true }))).toEqual(['id', 'payload', 'visibility', 'hiddenChangeKnown']);
  });
});
