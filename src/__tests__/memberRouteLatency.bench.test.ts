import { writeFileSync } from 'node:fs';
import { describe, it, vi } from 'vitest';
import { fakeDb } from './perf-budget/fake-db';
import { NOW, STAFF_ID, seedClub } from './perf-budget/seed';

/**
 * Member-route latency bench (task 309). Opt-in: `PERF_BENCH=1 npx vitest run
 * src/__tests__/memberRouteLatency.bench.test.ts`. Every Supabase call waits
 * LATENCY_MS before it answers (≈ one round trip to the database), so a route's wall
 * time is mostly its count of sequential round trips. Writes /tmp/member-route-latency.json.
 */
const LATENCY_MS = Number(process.env.PERF_LATENCY_MS || 20);
const tables = seedClub();
const base = fakeDb(tables);
let queries = 0;
let t0 = 0;
const slow = (v: unknown) => new Promise((r) => setTimeout(() => r(v), LATENCY_MS));
const db = {
  ...base,
  from: (t: string) => {
    const chain = base.from(t) as Record<string, unknown> & { then: (a: (v: unknown) => unknown, b?: (e: unknown) => unknown) => Promise<unknown> };
    const orig = chain.then;
    chain.then = (res, rej) => { queries++; if (process.env.PERF_TRACE) process.stderr.write(`  [${t0 ? Math.round(performance.now() - t0) : 0}] ${t}\n`); return orig.call(chain, (v: unknown) => slow(v)).then(res, rej); };
    return chain;
  },
  rpc: (...a: unknown[]) => { queries++; return slow(null).then(() => (base.rpc as (...x: unknown[]) => unknown)(...a)); },
};
const RUNNER_ID = String(tables.athletes[2].id);
const GROUP_ID = String(tables.groups[0].id);

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db, createServerClientWithAuth: async () => db }));
vi.mock('@/lib/auth-session', async (orig) => {
  const real = await orig<typeof import('@/lib/auth-session')>();
  return {
    ...real,
    requireSession: async () => ({
      ok: true as const,
      user: {
        email: 'runner2@example.test', athleteEmail: 'runner2@example.test', athleteId: RUNNER_ID, name: 'Runner 2',
        role: 'runner', roles: [], groupId: GROUP_ID, athleteStatus: 'active', membership: 'member',
        isStaff: false, isSuperUser: false, canApprove: false, isCoreRunner: false,
      },
    }),
  };
});

type Mod = { GET(req: Request, ctx: { params: Promise<Record<string, string>> }): Promise<Response> };
const R = (path: string, load: () => Promise<unknown>, params?: Record<string, string>) => ({ path, load: load as () => Promise<Mod>, params });
const ROUTES = [
  R('/api/feed', () => import('@/app/api/feed/route')),
  R('/api/dashboard/weekly', () => import('@/app/api/dashboard/weekly/route')),
  R('/api/athletes', () => import('@/app/api/athletes/route')),
  R('/api/athletes/me', () => import('@/app/api/athletes/me/route')),
  R('/api/athletes/summary', () => import('@/app/api/athletes/summary/route')),
  R('/api/athletes/prs', () => import('@/app/api/athletes/prs/route')),
  R(`/api/athletes/${RUNNER_ID}/stats`, () => import('@/app/api/athletes/[id]/stats/route'), { id: RUNNER_ID }),
  R(`/api/activities?athleteId=${RUNNER_ID}&scope=self&limit=30&shape=list`, () => import('@/app/api/activities/route')),
  R('/api/activities/strength/week', () => import('@/app/api/activities/strength/week/route')),
  R('/api/club/records?view=buckets', () => import('@/app/api/club/records/route')),
  R('/api/events', () => import('@/app/api/events/route')),
  R('/api/groups/leaderboard', () => import('@/app/api/groups/leaderboard/route')),
  R('/api/group-chat', () => import('@/app/api/group-chat/route')),
  R('/api/me/plan-scores', () => import('@/app/api/me/plan-scores/route')),
  R('/api/my-watch', () => import('@/app/api/my-watch/route')),
  R('/api/pack-stories', () => import('@/app/api/pack-stories/route')),
  R(`/api/packs/${GROUP_ID}/week-summary`, () => import('@/app/api/packs/[id]/week-summary/route'), { id: GROUP_ID }),
  R(`/api/packs/${GROUP_ID}/attendance`, () => import('@/app/api/packs/[id]/attendance/route'), { id: GROUP_ID }),
  R('/api/plans/week', () => import('@/app/api/plans/week/route')),
  R('/api/plans/weeks', () => import('@/app/api/plans/weeks/route')),
  R('/api/plans/training', () => import('@/app/api/plans/training/route')),
  R('/api/program-weeks', () => import('@/app/api/program-weeks/route')),
  R('/api/records/weekly', () => import('@/app/api/records/weekly/route')),
  R('/api/records/champions', () => import('@/app/api/records/champions/route')),
  R('/api/challenges', () => import('@/app/api/challenges/route')),
  R('/api/week-story', () => import('@/app/api/week-story/route')),
  R('/api/day-session', () => import('@/app/api/day-session/route')),
  R('/api/quality-session', () => import('@/app/api/quality-session/route')),
  R('/api/workout-feedback', () => import('@/app/api/workout-feedback/route')),
  R('/api/shoes', () => import('@/app/api/shoes/route')),
  R('/api/club-updates', () => import('@/app/api/club-updates/route')),
  R('/api/watch/changes', () => import('@/app/api/watch/changes/route')),
  R('/api/athletes/notification-prefs', () => import('@/app/api/athletes/notification-prefs/route')),
];

describe.runIf(process.env.PERF_BENCH)('member route latency bench', () => {
  it('measures', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const out: Array<Record<string, unknown>> = [];
    for (const r of ROUTES) {
      let mod: Mod;
      try { mod = await r.load(); } catch (e) { out.push({ path: r.path, error: String(e).slice(0, 120) }); continue; }
      if (typeof mod.GET !== 'function') continue;
      const runs: number[] = []; let q = 0; let status = 0; let bytes = 0;
      for (let i = 0; i < 3; i++) {
        queries = 0;
        const t = performance.now(); t0 = t; if (process.env.PERF_TRACE) process.stderr.write(`${r.path}\n`);
        try {
          const res = await mod.GET(new Request(`http://localhost${r.path}`, { headers: { authorization: 'Bearer test' } }), { params: Promise.resolve(r.params || {}) });
          const body = await res.text(); status = res.status; bytes = body.length;
        } catch (e) { status = -1; bytes = String(e).length; }
        runs.push(performance.now() - t); q = queries;
      }
      runs.sort((a, b) => a - b);
      out.push({ path: r.path, status, bytes, queries: q, ms: Math.round(runs[1]), roundTrips: Math.round(runs[1] / LATENCY_MS * 10) / 10 });
    }
    out.sort((a, b) => Number(b.ms ?? 0) - Number(a.ms ?? 0));
    writeFileSync('/tmp/member-route-latency.json', JSON.stringify({ latencyMs: LATENCY_MS, now: NOW.toISOString(), staff: STAFF_ID, routes: out }, null, 2));
    process.stdout.write(out.map((o) => `${String(o.ms).padStart(5)}ms q=${String(o.queries).padStart(3)} st=${o.status} ${o.path}${o.error ? ' ERR ' + o.error : ''}`).join('\n') + '\n');
  }, 600_000);
});
