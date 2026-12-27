import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R22 G2 (12-21), the "page > 5 s" health alerts. Every page in the group is client-rendered and
 * waits on its API route; the shared server path (requireSession, /api/auth/me) is already at its
 * floor (launchPathRoundTrips.test.ts). What was not: routes that awaited independent reads one
 * after another. Each sequential round trip is a full function-to-DB trip, so this pins the count
 * of SEQUENTIAL round trips (waves) of the routes that had a waterfall:
 *
 *   GET /api/social/folders (Content, Content photos)   12 cold / 11 warm  ->  2 / 1
 *   GET /api/admin/onboarding-funnel (cold)              9                  ->  3   (the load itself 8 -> 2)
 *   GET /api/search                                      5 / 4              ->  3 / 2
 *   GET /api/notifications/inbox                         5 / 4              ->  4 / 3   -> 2 / 1 (12-25)
 *
 * Same fake as launchPathRoundTrips: every query is held until the test releases the whole
 * wave at once, so the number of releases is the handler's critical path. Cold includes the
 * JWKS fetch of a fresh instance, in the same wave as the early membership read.
 *
 * And the alert itself: the slow watch files only a window spent on screen (lib/bugs/visible-window).
 */

type Query = { table: string; wave: number };

const ADMIN = '11111111-1111-4111-8111-111111111111';
const EMAIL = 'admin@example.com';

let pending: Array<() => void> = [];
let log: Query[] = [];
let wave = 0;

const adminRow = {
  id: ADMIN, email: EMAIL, name: 'Admin Person', role: 'admin', extra_roles: ['coach', 'admin'], status: 'active',
  approved: true, is_super_user: true, is_approver: true, is_core_runner: false, group_id: 'g-1', is_academy: false,
  // Joined after the onboarding cohort opened, so the funnel reads this person's push subscriptions.
  first_seen_at: '2026-10-01T00:00:00Z', created_at: '2026-10-01T00:00:00Z', avatar_url: null,
};
const rowsOf: Record<string, unknown[]> = {
  athletes: [adminRow],
  groups: [{ id: 'g-1', name: 'Pack 1' }],
};

function builder(table: string) {
  let single = false;
  // The pending-applicant read (approved = false) finds nobody: the admin is a member.
  let pendingRead = false;
  const self: any = new Proxy(function () {}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        return (ok: any, bad: any) => new Promise((resolve) => {
          log.push({ table, wave });
          const rows = pendingRead ? [] : rowsOf[table] ?? [];
          pending.push(() => resolve(single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null, count: rows.length }));
        }).then(ok, bad);
      }
      return (...a: unknown[]) => {
        if (prop === 'single' || prop === 'maybeSingle') single = true;
        if (prop === 'eq' && a[0] === 'approved' && a[1] === false) pendingRead = true;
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
vi.mock('@/lib/auth/local-jwt', () => ({
  verifyAccessTokenLocally: () => new Promise((resolve) => {
    log.push({ table: '(jwks)', wave });
    pending.push(() => resolve({ kind: 'valid', email: EMAIL }));
  }),
}));
// Search's photo albums come from Drive, not the DB: none here.
vi.mock('@/lib/photos/drive-browse', async (orig) => ({ ...(await orig<any>()), listPhotoFolders: async () => [] }));
vi.mock('next/server', async (orig) => ({ ...(await orig<any>()), after: () => {} }));
vi.mock('next/cache', () => ({ revalidateTag: () => {}, revalidatePath: () => {}, unstable_cache: (fn: any) => fn }));

const settle = () => new Promise((r) => setTimeout(r, 5));

/** Run one handler, releasing every pending query at once per wave; the release count is the critical path. */
async function measure(run: () => Promise<unknown>) {
  pending = []; log = []; wave = 0;
  let done = false; let out: unknown = null; let thrown: unknown = null;
  const p = run().then((r) => { out = r; }, (e) => { thrown = e; }).finally(() => { done = true; });
  while (!done) {
    let n = -1;
    for (let i = 0; i < 400 && !done && (pending.length === 0 || pending.length !== n); i++) { n = pending.length; await settle(); }
    if (done) break;
    const batch = pending; pending = []; wave += 1;
    for (const r of batch) r();
    await settle();
  }
  await p;
  return { out, thrown, roundTrips: wave, tables: log.filter((q) => q.table !== '(jwks)') };
}

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ email: EMAIL, sub: ADMIN, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const req = (path: string) => new Request(`http://x${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });

let clearSessionCache: () => void = () => {};
let folders: typeof import('@/app/api/social/folders/route');
let funnel: typeof import('@/app/api/admin/onboarding-funnel/route');
let search: typeof import('@/app/api/search/route');
let journey: typeof import('@/lib/onboarding/journey-load');
let inbox: typeof import('@/app/api/notifications/inbox/route');

beforeAll(async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://supabase.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  ({ clearSessionCache } = await import('@/lib/auth/session-cache'));
  folders = await import('@/app/api/social/folders/route');
  funnel = await import('@/app/api/admin/onboarding-funnel/route');
  search = await import('@/app/api/search/route');
  journey = await import('@/lib/onboarding/journey-load');
  inbox = await import('@/app/api/notifications/inbox/route');
  // One warm-up pass, so first-call module loading inside the handlers is never counted as a trip.
  for (const run of [() => folders.GET(req('/api/social/folders')), () => funnel.GET(req('/api/admin/onboarding-funnel')), () => search.GET(req('/api/search?q=admin')), () => inbox.GET(req(`/api/notifications/inbox?athleteId=${ADMIN}`))]) {
    clearSessionCache();
    await measure(run);
  }
}, 60_000);

beforeEach(() => clearSessionCache());

describe('R22 G2: sequential round trips behind the slow pages', () => {
  it('GET /api/social/folders: the nine days are read together, not one after another', async () => {
    const cold = await measure(() => folders.GET(req('/api/social/folders')));
    expect(cold.thrown).toBeNull();
    expect((cold.out as Response).status).toBe(200);
    expect(cold.roundTrips).toBeLessThanOrEqual(2);
    const warm = await measure(() => folders.GET(req('/api/social/folders')));
    expect(warm.roundTrips).toBeLessThanOrEqual(1);
    // Still every day's plan read (9 days), the ledger and the races.
    expect(warm.tables.filter((q) => q.table === 'weekly_plans')).toHaveLength(9);
    expect(warm.tables.filter((q) => q.table === 'events')).toHaveLength(1);
  });

  it('onboarding funnel: one wave for every independent read, then only the cohort push subscriptions', async () => {
    const run = await measure(() => journey.loadOnboardingJourney(fakeDb() as never));
    expect(run.thrown).toBeNull();
    expect(run.roundTrips).toBeLessThanOrEqual(2);
    const first = run.tables.filter((q) => q.wave === 0).map((q) => q.table).sort();
    expect(first).toEqual(['academy_candidate_events', 'academy_candidates', 'athletes', 'email_log', 'onboarding_events', 'scheduled_notifications', 'signup_requests']);
    expect(run.tables.filter((q) => q.wave === 1).map((q) => q.table)).toEqual(['push_subscriptions']);
    const route = await measure(() => funnel.GET(req('/api/admin/onboarding-funnel')));
    expect((route.out as Response).status).toBe(200);
    expect(route.roundTrips).toBeLessThanOrEqual(3);
  });

  it('GET /api/search: pending roster, hidden events and pack names ride the first batch', async () => {
    const cold = await measure(() => search.GET(req('/api/search?q=admin')));
    expect(cold.thrown).toBeNull();
    const res = cold.out as Response;
    expect(res.status).toBe(200);
    expect((await res.clone().json()).members).toEqual([expect.objectContaining({ id: ADMIN, pack: 'Pack 1' })]);
    expect(cold.roundTrips).toBeLessThanOrEqual(3);
    const warm = await measure(() => search.GET(req('/api/search?q=admin')));
    // The roster batch, then the top match's last runs: nothing else waits.
    expect(warm.roundTrips).toBeLessThanOrEqual(2);
  });
});

describe('R22 G2: the inbox', () => {
  it('GET /api/notifications/inbox: caller visibility starts with the row reads', async () => {
    const path = `/api/notifications/inbox?athleteId=${ADMIN}`;
    const cold = await measure(() => inbox.GET(req(path)));
    expect(cold.thrown).toBeNull();
    expect((cold.out as Response).status).toBe(200);
    expect(cold.roundTrips).toBeLessThanOrEqual(2);
    const warm = await measure(() => inbox.GET(req(path)));
    // The rows, the read state and who may be seen all go out together; only row buttons (none here) wait for rows.
    expect(warm.roundTrips).toBeLessThanOrEqual(1);
  });
});

describe('R22 G2: the slow watch measures time on screen', () => {
  const doc = (state: 'visible' | 'hidden') => {
    let fn: (() => void) | null = null;
    const d = {
      visibilityState: state as DocumentVisibilityState,
      addEventListener: (_: string, f: () => void) => { fn = f; },
      removeEventListener: () => { fn = null; },
      set(s: DocumentVisibilityState) { d.visibilityState = s; fn?.(); },
    };
    return d;
  };

  it('a window spent on screen counts; one that went to the background at any point does not', async () => {
    const { watchVisibleWindow } = await import('@/lib/bugs/visible-window');
    const stay = doc('visible');
    expect(watchVisibleWindow(stay as never).stayedVisible()).toBe(true);

    const away = doc('visible');
    const w = watchVisibleWindow(away as never);
    away.set('hidden');
    away.set('visible'); // back on the spinner: still not five seconds of the page
    expect(w.stayedVisible()).toBe(false);

    expect(watchVisibleWindow(doc('hidden') as never).stayedVisible()).toBe(false);
  });
});
