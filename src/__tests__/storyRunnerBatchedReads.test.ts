import { fakeLedger } from './helpers/tick-ledger';
import { describe, expect, it, vi } from 'vitest';

/**
 * Sentry WEB-6 (cron/tick), after the runs were pooled (storyRunnerBatchedActivities): each due
 * story still read its own athletes row, its own PR exclusions and — inside notifyAthlete — its
 * own notification language. On the annual story's day that is every active member, three reads
 * each. Now: one read of each for everybody due, and the same stories and pushes as before.
 */
vi.mock('@/lib/notifications/copy', () => ({ birthdayYearCopy: (l: string, p: { name: string; km: number }) => ({ title: `${l} ${p.name}`, body: `${p.km}` }) }));

const { runAnnualStoryPushes } = await import('@/lib/stories/runners');
const server = await import('@/lib/birthday-year/server');
const { COACH_ID } = await import('@/lib/constants');
const { clearYouthCache } = await import('@/lib/youth/world');
type Settings = import('@/lib/stories/gate').StorySettingsRow;
type Pool = import('@/lib/birthday-year/server').YearRowsPool;
type Row = Record<string, unknown>;

const annual: Settings = { feature: 'annual', state: 'all', send_push: true, feed_post: true, generate_at: '18:00', weekday: null, annual_date: '12-31', display_days: 31, min_runs: 1 };
const AT = new Date('2026-12-31T16:10:00Z'); // 18:10 Israel

/** A PostgREST stand-in that logs every read per table. */
function fakeDb(tables: Record<string, Row[]>) {
  const reads: string[] = [];
  return {
    reads,
    from(table: string) {
      const preds: Array<(r: Row) => boolean> = [];
      let range: [number, number] | null = null;
      let op: 'select' | 'update' = 'select';
      let patch: Row = {};
      const rows = () => (tables[table] ||= []);
      const run = () => {
        if (op === 'select') reads.push(table);
        let hit = rows().filter((r) => preds.every((p) => p(r)));
        if (op === 'update') for (const r of hit) Object.assign(r, patch);
        hit = [...hit].sort((a, b) => String(a.start_time ?? '').localeCompare(String(b.start_time ?? '')) || String(a.id ?? '').localeCompare(String(b.id ?? '')));
        if (range) hit = hit.slice(range[0], range[1] + 1);
        return { data: hit.map((r) => ({ ...r })), error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (k: string, v: unknown) => { preds.push((r) => r[k] === v); return b; },
        not: (k: string, _o: string, v: unknown) => { preds.push((r) => r[k] !== v && r[k] !== undefined); return b; },
        in: (k: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[k])); return b; },
        is: (k: string, v: unknown) => { preds.push((r) => (r[k] ?? null) === v); return b; },
        gte: (k: string, v: string) => { preds.push((r) => String(r[k]) >= v); return b; },
        lte: (k: string, v: string) => { preds.push((r) => String(r[k]) <= v); return b; },
        order: () => b, limit: () => b,
        range: (a: number, z: number) => { range = [a, z]; return b; },
        maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: null }; },
        update: (p: Row) => { op = 'update'; patch = p; return b; },
        upsert: async (row: Row) => { rows().push({ pushed_at: null, ...row }); return { error: null }; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return b;
    },
  };
}

/** `n` members (ids unique per call: the year cache is per athlete), half of them with runs. */
function club(tag: string, n: number) {
  const people = Array.from({ length: n }, (_, i) => ({ id: `${tag}${i}`, name: `${tag}${i} x`, avatar_url: null, birth_date: null, gender: null, coach_id: COACH_ID, status: 'active' }));
  const acts = people.flatMap((p, i) => (i % 2 ? [] : ['2026-03-01', '2026-06-01', '2026-12-20'].map((d, k) => ({
    id: `${p.id}-${k}`, athlete_id: p.id, activity_type: 'running', activity_name: 'Run', start_time: `${d}T06:00:00+00:00`,
    distance: [5000, 10000, 21100][k], duration: [1500, 3200, 7000][k], elevation_gain: 20, calories: 500,
  }))));
  // One member took their 10K out of their records.
  const exclusions = [{ athlete_id: people[0].id, activity_id: `${people[0].id}-1`, bucket_key: '*' }];
  return { people, tables: { athletes: people, athlete_activities: acts, athlete_pr_exclusions: exclusions, story_instances: [] as Row[] } };
}

async function run(tables: Record<string, Row[]>, opts: { pooled: boolean }) {
  clearYouthCache();
  const db = fakeDb(tables);
  const sent: Array<{ athleteId: string; locale?: string; he: unknown; en: unknown }> = [];
  const stories: unknown[] = [];
  const localeReads: string[][] = [];
  const d = {
    readSettings: async () => annual,
    gateMany: async (_f: string, ids: string[]) => new Set(ids),
    loadBirthday: async () => null,
    loadAnnual: async (dbx: never, id: string, year: number, today: string, pool?: Pool | null) => {
      const s = await server.loadAnnualStory(dbx, id, year, today, pool);
      stories.push(s);
      return s;
    },
    preload: opts.pooled ? server.preloadYearRows : async () => { throw new Error('per story, as before'); },
    ...(opts.pooled ? { locales: async (ids: string[]) => { localeReads.push(ids); return new Map(ids.map((id) => [id, id.endsWith('1') ? 'en' as const : 'he' as const])); } } : {}),
    notify: async (o: { athleteId: string; locale?: string; copy: (l: 'he' | 'en') => unknown }) => { sent.push({ athleteId: o.athleteId, locale: o.locale, he: o.copy('he'), en: o.copy('en') }); },
  };
  const n = await runAnnualStoryPushes(db as never, AT, fakeLedger(), d as never);
  const count = (t: string) => db.reads.filter((x) => x === t).length;
  return { n, sent, stories, localeReads, athletesReads: count('athletes'), exclusionReads: count('athlete_pr_exclusions') };
}

describe('story runners: athletes, PR exclusions and languages read once for every due story (WEB-6)', () => {
  it('4 or 16 due members: the same number of reads (the roster, who is youth, one athletes, one exclusions, one language)', async () => {
    const small = await run(club('s', 4).tables, { pooled: true });
    const big = await run(club('b', 16).tables, { pooled: true });
    // The roster read and who is youth (runAnnualStoryPushes) + the pooled one.
    expect(small.athletesReads).toBe(3);
    expect(big.athletesReads).toBe(3);
    expect(small.exclusionReads).toBe(1);
    expect(big.exclusionReads).toBe(1);
    expect(small.localeReads).toHaveLength(1);
    expect(big.localeReads).toHaveLength(1);
    expect(big.n).toBe(8);
    expect(big.sent.map((s) => s.locale)).toEqual(big.sent.map((s) => (s.athleteId.endsWith('1') ? 'en' : 'he')));
  });

  it('before (each story alone) it was one athletes and one exclusions read per due story', async () => {
    const alone = await run(club('a', 6).tables, { pooled: false });
    expect(alone.athletesReads).toBe(2 + 6);
    expect(alone.exclusionReads).toBe(6);
  });

  it('the same stories, pushes and exclusions as each story reading alone', async () => {
    const pooled = await run(club('p', 6).tables, { pooled: true });
    // The same club under other ids, so the 10-minute year cache is not what answers.
    const alone = await run(club('q', 6).tables, { pooled: false });
    const rename = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/"q(\d)/g, '"p$1').replace(/q(\d) x/g, 'p$1 x').replace(/ q(\d)/g, ' p$1'));
    expect(pooled.n).toBe(alone.n);
    expect(pooled.stories).toEqual(rename(alone.stories));
    expect(pooled.sent.map(({ athleteId, he, en }) => ({ athleteId, he, en }))).toEqual(rename(alone.sent.map(({ athleteId, he, en }) => ({ athleteId, he, en }))));
    // The excluded 10K is out of the first member's bests in both.
    const first = pooled.stories.find((s) => (s as { athleteId: string } | null)?.athleteId === 'p0') as { stats: { bests: Array<{ activityId: string }> } };
    expect(first.stats.bests.some((b) => b.activityId === 'p0-1')).toBe(false);
    const third = pooled.stories.find((s) => (s as { athleteId: string } | null)?.athleteId === 'p2') as { stats: { bests: Array<{ activityId: string }> } };
    expect(third.stats.bests.some((b) => b.activityId === 'p2-1')).toBe(true);
  });

  it('a failed exclusions or athletes batch: those stories read their own, with the same result', async () => {
    const c = club('f', 3);
    const db = fakeDb(c.tables);
    const from = db.from.bind(db);
    // The batched reads (with .in) fail; the per-story ones (with .eq) answer.
    (db as { from: unknown }).from = (table: string) => {
      const b = from(table) as Record<string, (...a: unknown[]) => unknown>;
      if (table === 'athlete_pr_exclusions' || table === 'athletes') {
        const inner = b.in;
        b.in = (...a: unknown[]) => { const q = inner(...a) as Record<string, unknown>; q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(res); q.range = () => q; return q; };
      }
      return b;
    };
    const pool = await server.preloadYearRows(db as never, ['f0', 'f1', 'f2'], '2026-01-01', '2026-12-30');
    expect(pool.athletes).toBeUndefined();
    expect(pool.exclusions).toBeUndefined();
    const s = await server.loadAnnualStory(db as never, 'f0', 2026, '2026-12-31', pool);
    expect(s?.name).toBe('f0');
    expect(s?.stats.bests.some((b) => b.activityId === 'f0-1')).toBe(false);
  });
});
