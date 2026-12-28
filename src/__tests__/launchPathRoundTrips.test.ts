import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R16 (12-21): the iOS app says "can't reach the server" right after a reopen, then recovers.
 * This walks the launch requests the app fires together (auth/me?setup=1, features/me, the week,
 * packs/mine, academy/today, pro/week) as an ADMIN with every feature flag ON, against a fake
 * Supabase that holds every query until the test releases a whole "wave" at once. The number of
 * waves a handler needs is its count of SEQUENTIAL round trips (its critical path); the queries
 * per route and any 5xx are counted too. The JWKS fetch of a cold instance is one more pending
 * call, so the cold numbers include it.
 *
 * The fake also behaves like Postgres on the enum `plan_status` (draft|pushed|partial): a
 * weekly_plans filter with any other value fails the WHOLE query (22P02), as prod did with
 * 'published' — so a launch route that sat behind such a filter would show up here as a
 * 5xx or as a query that errored.
 */

type Call = { m: string; a: unknown[] };
type Query = { table: string; calls: Call[]; mode: 'many' | 'single' | 'maybe'; wave: number; error?: string };

const ADMIN = '11111111-1111-4111-8111-111111111111';
const EMAIL = 'admin@example.com';
const PLAN_ENUM = new Set(['draft', 'pushed', 'partial']);

let pending: Array<() => void> = [];
let log: Query[] = [];
let wave = 0;

const adminRow = {
  id: ADMIN, email: EMAIL, name: 'Admin Person', role: 'admin', extra_roles: ['coach', 'admin'], status: 'active',
  approved: true, is_super_user: false, is_approver: true, is_core_runner: false, group_id: 'g-1', is_academy: true,
  first_seen_at: '2026-01-01T00:00:00Z', is_story_editor: false, apple_sub: null, avatar_url: null,
  garmin_auth: { t: 1 }, strava_athlete_id: null, setup_progress: null, created_at: '2026-01-01T00:00:00Z',
};
let enablementRows: Array<Record<string, unknown>> = [];

function result(q: Query): { data: unknown; error: unknown; count?: number } {
  if (q.table === 'weekly_plans') {
    for (const c of q.calls) {
      if (c.a[0] !== 'status') continue;
      const vals = c.m === 'in' ? (c.a[1] as unknown[]) : ['eq', 'neq'].includes(c.m) ? [c.a[1]] : [];
      const bad = vals.find((v) => typeof v === 'string' && !PLAN_ENUM.has(v));
      if (bad) { q.error = `invalid input value for enum plan_status: "${bad}"`; return { data: null, error: { code: '22P02', message: q.error } }; }
    }
  }
  let rows: unknown[] = [];
  if (q.table === 'athletes') rows = [adminRow];
  if (q.table === 'feature_enablements') rows = enablementRows;
  if (q.mode !== 'many') return { data: rows[0] ?? null, error: null };
  return { data: rows, error: null, count: rows.length };
}

function builder(table: string) {
  const q: Query = { table, calls: [], mode: 'many', wave: -1 };
  const self: any = new Proxy(function () {}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        return (ok: any, bad: any) => new Promise((resolve) => {
          q.wave = wave; log.push(q);
          pending.push(() => resolve(result(q)));
        }).then(ok, bad);
      }
      return (...a: unknown[]) => {
        if (prop === 'single') q.mode = 'single';
        if (prop === 'maybeSingle') q.mode = 'maybe';
        q.calls.push({ m: prop, a });
        return self;
      };
    },
  });
  return self;
}
const fakeDb = () => ({
  from: (t: string) => builder(t),
  rpc: () => builder('rpc'),
  storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }), getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
});

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb(), createServiceClient: () => fakeDb() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => fakeDb(), supabaseAdmin: fakeDb() }));
// A cold instance has no JWKS yet: verifying the token costs one fetch, in the same wave as the
// early membership read (lib/auth-session.ts resolveSession).
vi.mock('@/lib/auth/local-jwt', () => ({
  verifyAccessTokenLocally: () => new Promise((resolve) => {
    log.push({ table: '(jwks)', calls: [], mode: 'single', wave });
    pending.push(() => resolve({ kind: 'valid', email: EMAIL }));
  }),
}));
const afters: Array<() => unknown> = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<any>()), after: (fn: () => unknown) => { afters.push(fn); } }));
vi.mock('next/cache', () => ({ revalidateTag: () => {}, revalidatePath: () => {}, unstable_cache: (fn: any) => fn }));

const settle = () => new Promise((r) => setTimeout(r, 5));

/** Run one handler, releasing every pending query at once per wave. */
async function measure(run: () => Promise<Response>) {
  pending = []; log = []; wave = 0;
  let done = false; let res: Response | null = null; let thrown: unknown = null;
  const p = run().then((r) => { res = r; }, (e) => { thrown = e; }).finally(() => { done = true; });
  while (!done) {
    // Wait until the wave stops growing: a query issued after an import still belongs to it.
    let n = -1;
    for (let i = 0; i < 400 && !done && (pending.length === 0 || pending.length !== n); i++) { n = pending.length; await settle(); }
    if (done) break;
    const batch = pending; pending = []; wave += 1;
    for (const r of batch) r();
    await settle();
  }
  await p;
  const r = res as Response | null;
  return {
    status: r?.status ?? 0,
    body: r ? await r.clone().json().catch(() => null) : null,
    thrown,
    roundTrips: wave,
    queries: log.filter((q) => q.table !== '(jwks)').length,
    errored: log.filter((q) => q.error).map((q) => `${q.table}: ${q.error}`),
  };
}

// A token whose payload carries the email (verification itself is mocked above).
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ email: EMAIL, sub: ADMIN, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const req = (path: string) => new Request(`http://x${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });

let routes: Record<string, () => Promise<Response>> = {};
let clearSessionCache: () => void = () => {};

beforeAll(async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://supabase.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  const flags = await import('@/lib/features/flags');
  enablementRows = flags.FEATURE_KEYS.map((feature: string) => ({ feature, scope_type: 'club', scope_id: flags.CLUB_SCOPE_ID, enabled: true, set_by: null, set_at: null }));
  ({ clearSessionCache } = await import('@/lib/auth/session-cache'));
  // Loaded up front, so module loading is never mistaken for a round trip.
  await Promise.all([import('@/lib/club-numbers/access'), import('@/lib/access/grants'), import('@/lib/academy/loop-notify').catch(() => null)]);
  const me = await import('@/app/api/auth/me/route');
  const features = await import('@/app/api/features/me/route');
  const myWeek = await import('@/app/api/feed/my-week/route');
  const weekSummary = await import('@/app/api/week-summary/route');
  const packs = await import('@/app/api/packs/mine/route');
  const today = await import('@/app/api/academy/today/route');
  const pro = await import('@/app/api/pro/week/route');
  routes = {
    'auth/me?setup=1': () => me.GET(req('/api/auth/me?setup=1')),
    'features/me': () => features.GET(req('/api/features/me')),
    'feed/my-week': () => myWeek.GET(req('/api/feed/my-week')),
    'week-summary': () => weekSummary.GET(req('/api/week-summary')),
    'packs/mine': () => packs.GET(req('/api/packs/mine')),
    'academy/today': () => today.GET(req(`/api/academy/today?athleteId=${ADMIN}`)),
    'pro/week': () => pro.GET(req('/api/pro/week')),
  };
  // One warm-up pass, so first-call module work inside the handlers is not counted either.
  for (const run of Object.values(routes)) { clearSessionCache(); await measure(run); }
});

beforeEach(() => { clearSessionCache(); afters.length = 0; });

describe('launch path, admin with every flag ON (R16)', () => {
  it('reports queries, sequential round trips and failures per route', async () => {
    const report: Record<string, unknown> = {};
    for (const [name, run] of Object.entries(routes)) {
      clearSessionCache();
      const cold = await measure(run);
      const warm = await measure(run); // same instance, session cached
      report[name] = { status: cold.status, coldRoundTrips: cold.roundTrips, warmRoundTrips: warm.roundTrips, queries: cold.queries, errored: cold.errored, thrown: cold.thrown ? String(cold.thrown) : undefined };
      expect(cold.thrown, name).toBeNull();
      expect(cold.status, name).toBeLessThan(500);
      expect(cold.errored, name).toEqual([]);
    }
    console.info('[R16 launch path]', JSON.stringify(report, null, 1));
  });

  it('auth/me?setup=1: two round trips cold (JWKS ∥ membership row, then one parallel batch), one warm', async () => {
    const cold = await measure(routes['auth/me?setup=1']);
    expect(cold.status, JSON.stringify(cold.body)).toBe(200);
    expect(cold.roundTrips).toBeLessThanOrEqual(2);
    const warm = await measure(routes['auth/me?setup=1']);
    expect(warm.roundTrips).toBeLessThanOrEqual(1);
    expect(warm.body).toEqual(cold.body);
    expect(cold.body).toMatchObject({ role: 'admin', membership: 'active', athleteId: ADMIN, firstName: 'Admin', groupId: 'g-1' });
  });

  it('academy/today: three round trips cold and warm (was 6 cold / 5 warm), 26 queries cold with every switch on, 25 with `plan_kept_outside` off', async () => {
    // The trainee row beside the auth gate, the stored day loads beside the pricing, the call's
    // answers beside the goal row and read once (academyTodayRtEquivalence.test.ts pins that the
    // answer is the same). Only ever lower these. 22 became 23 on 24.12: the pack at the week's start, read beside
    // the others, says whether the club's week is theirs. 23 became 24 on 27.12 (25 with `plan_kept_outside` on): that switch, and with it
    // the runner's mark, are read beside the others and never from a cache, for a marked trainee must not be shown the club's week as theirs.
    // 24 became 25 on 28.12 (26 with it on): who is on an easy week (lib/watch/easy-hold.ts), and none for a minute after nobody uses it.
    const cold = await measure(routes['academy/today']);
    expect(cold.status, JSON.stringify(cold.body)).toBe(200);
    expect(cold.errored).toEqual([]);
    expect(cold.roundTrips).toBeLessThanOrEqual(3);
    expect(cold.queries).toBeLessThanOrEqual(26);
    const warm = await measure(routes['academy/today']);
    expect(warm.roundTrips).toBeLessThanOrEqual(3);
    expect(warm.body).toEqual(cold.body);
    // As it is live: the switch is off, one read more than before and no round trip more.
    const all = enablementRows;
    enablementRows = all.filter((r) => r.feature !== 'plan_kept_outside');
    clearSessionCache();
    const off = await measure(routes['academy/today']);
    enablementRows = all;
    expect(off.status).toBe(200);
    expect(off.roundTrips).toBeLessThanOrEqual(3);
    expect(off.queries).toBeLessThanOrEqual(25);
  });

  it('the club plan reads behind the week card, the pack day and the run matcher no longer fail on the enum', async () => {
    // These swallowed the 22P02 and answered "no plan" (no 5xx, no retry): an empty week card /
    // pack day and no rings since 12-16 (#790), not a timeout.
    const { packWeek } = await import('@/lib/feed/my-week');
    const { planPublishedAt } = await import('@/lib/packs/server');
    for (const run of [() => packWeek(fakeDb() as never, '2026-12-21', 'g'), () => planPublishedAt(fakeDb() as never, '2026-12-21')]) {
      const out = await measure(async () => new Response(JSON.stringify(await run())));
      expect(out.errored).toEqual([]);
      expect(out.queries).toBe(1);
    }
  });

  it('the enum guard in the fake works: a weekly_plans filter on "published" fails the query', async () => {
    const db = fakeDb();
    const p = measure(async () => {
      const r = await (db.from('weekly_plans').select('id').in('status', ['pushed', 'published']) as any);
      return new Response(JSON.stringify({ error: r.error?.code ?? null }));
    });
    const out = await p;
    expect(out.body).toEqual({ error: '22P02' });
  });
});
