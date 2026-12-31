import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One rule for hidden stats: a run with `hiddenFields: ['pace']` (31.12.2026: pace can no longer be hidden, so a stored entry is ignored by the run's own outputs; the record boards and the pack page still follow it), asked of every output that is about it, as another member, as the
 * runner and as staff. The run: 5000 m in 1111 s, 222 s/km. The numbers appear nowhere else. Synthetic people.
 */
const RUN = '00000000-0000-4000-8000-0000000000c1', OLD = '00000000-0000-4000-8000-0000000000c2', EVENT = '00000000-0000-4000-8000-0000000000e1';
const ITEM = '00000000-0000-4000-8000-0000000000d1', RECORD = '00000000-0000-4000-8000-0000000000d2';
type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  user: {} as Record<string, unknown>, tables: {} as Record<string, Array<Record<string, any>>>, failing: [] as string[], writes: [] as Array<Record<string, any>>,
  snapshot: null as any, graded: [] as string[],
}));

// Applies eq, in and contains to the columns a row has; every other filter lets everything through.
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const tests: Array<(r: Row) => boolean> = [];
      let one = false, from = 0;
      const at = (r: Row, c: string) => c.split('.').reduce<any>((v, k) => v?.[k], r);
      const b: any = new Proxy({}, {
        get: (_t, k: string) => {
          if (k === 'then') {
            const rows = (h.tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
            const answer = h.failing.includes(table) ? { data: null, error: { code: 'XX000', message: 'down' } } : { data: one ? rows[0] ?? null : from ? [] : rows, error: null };
            return (ok: any, bad: any) => Promise.resolve(answer).then(ok, bad);
          }
          return (...a: any[]) => {
            if (k === 'maybeSingle' || k === 'single') one = true;
            if (k === 'range') from = a[0];
            if (k === 'insert') h.writes.push(a[0]);
            if (k === 'eq') tests.push((r) => at(r, a[0]) === undefined || at(r, a[0]) === a[1]);
            if (k === 'in') tests.push((r) => at(r, a[0]) === undefined || a[1].includes(at(r, a[0])));
            if (k === 'contains') tests.push((r) => Object.entries(a[1]).every(([f, vs]) => (vs as unknown[]).every((v) => at(r, `${a[0]}.${f}`)?.includes(v))));
            return b;
          };
        },
      });
      return b;
    },
  }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.user }) }));
vi.mock('@/lib/auth-session', async (orig) => ({
  authError: (await orig<typeof import('@/lib/auth-session')>()).authError,
  requireSession: async () => ({ ok: true, user: h.user }), requireAthlete: async () => ({ ok: true, user: h.user }),
}));
vi.mock('@/lib/records/gate', () => ({ recordsGate: async () => ({ out: null, caller: h.user }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set(), hiddenFromCaller: async () => false }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set(), sees: () => true }), isTestCaller: async () => false }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({ ...(await orig<object>()), pendingAthleteIds: async () => new Set(), isPendingAthlete: async () => false }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => Object.assign(new Set(), { ids: new Set(), failed: false }), withoutYouthRecords: (s: unknown) => s, youthWorldActive: async () => false }));
vi.mock('@/lib/records/server', async (orig) => ({
  ...(await orig<object>()), officialActivityIds: async () => new Set(),
  readRoster: async () => ['ann', 'ben', 'cat'].map((id) => ({ id, name: id, groupId: 'g1', gender: null, ageBand: null })),
}));
vi.mock('@/lib/records/test2000', async (orig) => ({ ...(await orig<object>()), publicBenchmarkBests: async () => [] }));
vi.mock('@/lib/race-results/records', async (orig) => ({ ...(await orig<object>()), officialRecordTimesFor: async () => new Map() }));
vi.mock('@/lib/prs/club-records-store', async (orig) => ({ ...(await orig<object>()), getClubRecords: async () => ({ snapshot: h.snapshot, recomputed: false }), readClubRecords: async () => h.snapshot }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ byAthlete: new Map() }) }));
vi.mock('@/lib/feed/plan-verdicts', async (orig) => ({
  ...(await orig<object>()),
  loadFeedPlanVerdicts: async (_db: unknown, rows: Array<{ id: string }>) => new Map(rows.map((r) => [r.id, { score: 87, direction: 'slow', reps: [], mainBlock: { paceSec: 222 } }])),
}));
vi.mock('@/lib/plan-execution/resolve', () => ({
  resolveExecutionVerdict: async () => ({ score: 87 }), resolveExecutionSummaries: async (_db: unknown, ids: string[]) => { h.graded.push(...ids); return ids.map((activityId) => ({ activityId, score: 87 })); },
}));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: {} }) }));
vi.mock('@/lib/birthday-year/server', async (orig) => ({ ...(await orig<object>()), loadStory: async (_s: unknown, id: string) => ({ athleteId: id, config: { momentSeconds: 1111, momentTitle: 'City run' }, stats: STATS }) }));
vi.mock('@/lib/stories/access', () => ({ defaultAccessDeps: () => ({}), storyAccess: async () => ({ allowed: true, preview: false, tester: false, instance: null }) }));
vi.mock('@/lib/race-results/server', () => ({ loadRaceResultsV2: async () => ({ frame: null, linksReady: true, rows: [
  { athleteId: 'ann', name: 'ann', bib: '1', optOut: false, status: 'official', officialSec: 1111, officialPaceSecPerKm: 222, gapSec: 0, flags: [], candidates: [], decision: null,
    watch: { activityId: RUN, source: 'garmin', sec: 1111, distanceM: 5000, paceSecPerKm: 222, hasMap: false } },
] }) }));

const STATS = { hours: 100, bests: [{ key: '5k', seconds: 1111, date: '2026-11-10', activityId: RUN }], moment: { activityId: RUN, key: '5k', name: null, date: '2026-11-10', km: 5, seconds: 1111, route: null } };
const member = (id: string) => ({ athleteId: id, groupId: 'g1', isStaff: false, isSuperUser: false, name: id });
const COACH = { ...member('coach'), isStaff: true };
const activity = (id: string, day: string, duration: number) => ({
  id, athlete_id: 'ann', source: 'garmin', activity_name: 'Morning', activity_type: 'running', start_time: `2026-11-${day}T06:00:00`, distance: 5000, duration, moving_duration: duration,
  average_pace: duration / 5, avg_cadence: 180, avg_stride_length: 150, average_hr: 150, max_hr: 170, calories: 300, gps_points: [], laps: [], has_polyline: false,
  splits: [{ distance: 1000, duration: 222, averagePace: 222 }, { distance: 1000, duration: 222, averagePace: 222 }], athletes: { name: 'ann', avatar_url: null }, shoes: null, elapsed_duration: duration,
});
const card = (id: string, run: Row | null, type: string, payload: unknown) => ({
  id, type, author_athlete_id: 'ann', activity_id: run?.id ?? null, visibility: 'club', payload, body: null, media: null, deleted_at: null, occurred_at: '2026-11-20T08:00:00Z', like_count: 0, comment_count: 0,
  athletes: { id: 'ann', name: 'ann', avatar_url: null, role: 'runner' }, athlete_activities: run,
});
const brk = (r: Row) => ({ date: r.start_time, seconds: r.duration, activityId: r.id, activityName: r.activity_name });
const entry = (who: string, seconds: number, activityId: string | null) => ({
  athleteId: who, name: who, groupId: 'g1', gender: null, seconds, date: '2026-11-10T06:00:00', activityId, activityName: null, fromSegment: false, source: activityId ? 'auto' : 'manual', note: null,
});
const hide = (...fields: string[]) => { h.tables.feed_items.find((f) => f.activity_id === RUN)!.payload = { hiddenFields: fields }; };

beforeEach(() => {
  const run = activity(RUN, '10', 1111), old = activity(OLD, '02', 1200);
  h.user = member('ben'); h.failing = []; h.writes = []; h.graded = [];
  h.tables = {
    athlete_activities: [run, old],
    athletes: ['ann', 'ben', 'cat'].map((id) => ({ id, name: id, default_hidden_fields: [], birth_date: '1990-11-10' })),
    groups: [{ id: 'g1', name: 'Pack 1' }],
    feed_items: [
      card(ITEM, run, 'activity', { hiddenFields: ['pace'] }),
      card('old-card', old, 'activity', null),
      card(RECORD, null, 'achievement', { kind: 'club_record', bucketKey: '5k', athleteId: 'ann', name: 'ann', seconds: 1111, activityId: RUN, date: '2026-11-10T06:00:00', previous: { athleteId: 'ben', name: 'ben', seconds: 1150, date: '2026-11-01' } }),
    ],
  };
  h.snapshot = {
    computedAt: '2026-11-20T00:00:00Z', athleteCount: 3, buckets: [{ key: '5k', label: '5', meters: 5000, entries: [entry('ann', 1111, RUN), entry('ben', 1150, null)] }],
    breaks: { '5k': { ann: [brk(old), brk(run)] } },
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const req = (path: string) => new Request(`https://x.test${path}`);
const ctx = (p: Row) => ({ params: Promise.resolve(p) }) as never;
type Get = (r: never, c: never) => Promise<Response>;
const ask = async (get: unknown, path: string, params: Row = {}) => { const r = await (get as Get)(req(path) as never, ctx(params)); return { status: r.status, body: await r.json() }; };
const as = async <T>(who: Record<string, unknown>, what: () => Promise<T>) => { h.user = who; return what(); };
/** The run's own time and pace, and the score of it. */
const TELLS = /1111|\b222\b|\b87\b|18:31/;

const feedList = async () => (await ask((await import('@/app/api/feed/route')).GET, '/api/feed')).body.items as Row[];
const feedItem = async (id: string) => (await ask((await import('@/app/api/feed/items/[id]/route')).GET, `/api/feed/items/${id}`, { id })).body.item as Row;
const details = async () => (await ask((await import('@/app/api/activities/details/route')).GET, `/api/activities/details?activityId=${RUN}`)).body;
const board = async (q = '') => ask((await import('@/app/api/club/records/route')).GET, `/api/club/records${q}`);
const podium = async () => ask((await import('@/app/api/club/records/podium/route')).GET, '/api/club/records/podium');
const champions = async () => ask((await import('@/app/api/records/champions/route')).GET, '/api/records/champions?month=2026-11');
const packPage = async () => ask((await import('@/app/api/pack-page/route')).GET, '/api/pack-page?slug=pack1');
const birthday = async () => (await ask((await import('@/app/api/birthday-year/route')).GET, '/api/birthday-year?athleteId=ann')).body.story;
const results = async () => (await ask((await import('@/app/api/race-live/[eventId]/results-v2/route')).GET, '/api/race-live/e/results-v2', { eventId: EVENT })).body;
const execution = async (q: string) => ask((await import('@/app/api/plan-execution/route')).GET, `/api/plan-execution?${q}`);
const scores = async () => (await ask((await import('@/app/api/me/plan-scores/route')).GET, '/api/me/plan-scores?weekStart=2026-11-08')).body.scores;

describe('the feed', () => {
  it('list and item: a stored pace entry is ignored (31.12.2026): pace, verdict and totals ship, no paceHidden', async () => {
    const item = (await feedList()).find((x) => x.id === ITEM)!;
    for (const x of [item, await feedItem(ITEM)]) {
      expect(x.paceHidden).toBeFalsy();
      expect(x).toMatchObject({ activity: { averagePace: 222.2, planVerdict: { score: 87 }, distance: 5000, duration: 1111 } });
    }
    hide();
    expect((await feedItem(ITEM)).activity).toMatchObject({ averagePace: 222.2, planVerdict: { score: 87 } });
  });

  it('a club-record card: no time for another member, also when pace was hidden after the card; the runner and staff have it', async () => {
    const card = async () => (await feedItem(RECORD)).payload;
    expect((await feedList()).find((x) => x.id === RECORD)!.payload).toMatchObject({ seconds: null, previous: { seconds: 1150 } });
    expect(await as(member('cat'), card)).toMatchObject({ seconds: null, name: 'ann', previous: { seconds: 1150 } });
    expect((await as(member('ann'), card)).seconds).toBe(1111);
    expect((await as(COACH, card)).seconds).toBe(1111);
    hide();
    expect((await as(member('cat'), card)).seconds).toBe(1111);
    h.tables.athletes[1].default_hidden_fields = ['pace'];
    expect(await as(member('cat'), card)).toMatchObject({ seconds: 1111, previous: { seconds: null } });
    h.failing = ['athletes'];
    expect(await as(member('cat'), card)).toMatchObject({ seconds: null, previous: { seconds: null } });
  });

  it('no club-record card is posted for a run with its pace hidden', async () => {
    const { postClubRecordCards } = await import('@/lib/records/club-record-card-server');
    const { createServerClient } = await import('@/lib/supabase/server');
    const before = [{ key: '5k', entries: [entry('ben', 1150, null)] }];
    h.tables.feed_items = h.tables.feed_items.filter((f) => f.id !== RECORD);
    const post = async () => { h.writes = []; const db = createServerClient(); h.tables.feed_items = h.tables.feed_items.map((f) => ({ ...f, 'payload->>kind': 'none' })); return postClubRecordCards(db, before as never, h.snapshot.buckets); };
    expect(await post()).toBe(0);
    expect(h.writes).toEqual([]);
    hide();
    expect(await post()).toBe(1);
  });
});

describe('the run', () => {
  it('details: a stored pace entry is ignored (31.12.2026): pace, split times and stride ship to everybody', async () => {
    const seen = await details();
    expect(seen.activity).toMatchObject({ average_pace: 222.2, avg_stride_length: 150, avg_cadence: 180, distance: 5000, duration: 1111 });
    expect(seen.paceHidden).toBeUndefined();
    for (const who of [member('ann'), COACH]) expect((await as(who, details)).activity).toMatchObject({ average_pace: 222.2, avg_stride_length: 150 });
  });

  it('the grade: refused to another member, given to the runner and staff', async () => {
    expect(await execution(`activityId=${RUN}`)).toMatchObject({ status: 403 });
    h.tables.athlete_activities = h.tables.athlete_activities.filter((r) => r.athlete_id === 'ann');
    expect((await execution(`ids=${RUN}`)).body).toEqual({ summaries: [] });
    expect(h.graded).toEqual([]);
    for (const who of [member('ann'), COACH]) expect((await as(who, () => execution(`activityId=${RUN}`))).body.verdict.score).toBe(87);
  });

  it('the week\'s scores are the caller\'s own; a stored pace entry no longer blanks the score (31.12.2026)', async () => {
    expect(await scores()).toEqual([]);
    const mine = await as(member('ann'), scores);
    const mineRun = mine.find((s: Row) => s.activityId === RUN);
    expect(mineRun).toMatchObject({ activityId: RUN, score: 87 });
    expect(mineRun.paceHidden).toBeFalsy();
  });
});

describe('the record boards', () => {
  it('another member: a name without a time in the table, and the run nowhere', async () => {
    const seen = await board();
    expect(seen.status).toBe(200);
    expect(seen.body.tables['5k']).toEqual([expect.objectContaining({ athleteId: 'ben', rank: 1 }), expect.objectContaining({ athleteId: 'ann', rank: null, seconds: null, paceHidden: true })]);
    for (const a of [seen, await board('?view=buckets'), await podium(), await champions()]) {
      expect(a.status).toBe(200);
      expect(JSON.stringify(a.body)).not.toMatch(new RegExp(`1111|${RUN}`));
    }
  });

  it('the runner and staff keep it, and so does everybody when nothing is hidden', async () => {
    for (const who of [member('ann'), COACH]) {
      expect((await as(who, board)).body.tables['5k'][0]).toMatchObject({ athleteId: 'ann', seconds: 1111, rank: 1 });
      expect((await podium()).body.podiums['5k'].rows[0]).toMatchObject({ seconds: 1111 });
      expect(JSON.stringify((await champions()).body)).toContain('1111');
    }
    hide('calories');
    expect((await as(member('ben'), board)).body.tables['5k'][0].seconds).toBe(1111);
  });

  it('not read: no board, and staff are not asked', async () => {
    h.failing = ['feed_items'];
    for (const a of [await board(), await podium(), await champions()]) expect(a.status).toBe(503);
    expect((await as(COACH, board)).status).toBe(200);
  });

  it('the pack page: no best, and not an older one in its place', async () => {
    const pb = async () => (await packPage()).body.members.find((m: Row) => m.athleteId === 'ann').pb;
    expect(await pb()).toBeNull();
    for (const who of [member('ann'), COACH]) expect((await as(who, pb)).time).toBe('18:31');
    hide();
    expect((await as(member('ben'), pb)).time).toBe('18:31');
    h.failing = ['feed_items'];
    expect((await packPage()).body).toMatchObject({ missing: ['marks'] });
    expect(await pb()).toBeNull();
  });
});

describe('the stories and the race', () => {
  it('a birthday story: a stored pace entry is ignored (31.12.2026), so a teammate gets the records and the run of the year', async () => {
    const seen = await birthday();
    expect(seen.stats).toMatchObject({ hours: 100, bests: [{ seconds: 1111 }], moment: { seconds: 1111 } });
    for (const who of [member('ann'), COACH]) expect((await as(who, birthday)).stats).toMatchObject({ bests: [{ seconds: 1111 }], moment: { seconds: 1111 } });
    hide();
    expect((await as(member('ben'), birthday)).stats.moment.seconds).toBe(1111);
  });

  it('race results: the time and the pace both stay for everybody (a stored pace entry is ignored, 31.12.2026)', async () => {
    expect((await results()).official[0]).toMatchObject({ officialSec: 1111, paceSecPerKm: 222, watch: { paceSecPerKm: 222 } });
    for (const who of [member('ann'), COACH]) expect((await as(who, results)).official[0]).toMatchObject({ paceSecPerKm: 222, watch: { paceSecPerKm: 222 } });
  });
});

describe('hidden with "hide my result from the pack"', () => {
  it('who hid it (`paceByPack` on the stored card) is in no answer, to anybody', async () => {
    h.tables.feed_items.find((f) => f.activity_id === RUN)!.payload = { hiddenFields: ['pace'], paceByPack: true };
    const outputs: Record<string, () => Promise<unknown>> = {
      feedList, details, board, podium, champions, packPage, birthday, results, scores, item: () => feedItem(ITEM), record: () => feedItem(RECORD), execution: () => execution(`activityId=${RUN}`),
    };
    for (const who of [member('ben'), member('ann'), COACH]) {
      for (const [name, out] of Object.entries(outputs)) expect(JSON.stringify(await as(who, out)) ?? '', `${name} as ${who.athleteId}`).not.toContain('paceByPack');
    }
    expect((await as(member('ben'), () => feedItem(ITEM))).activity.averagePace).toBe(222.2);
  });
});
