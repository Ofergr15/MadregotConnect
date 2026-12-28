import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadOnboardingJourney } from '@/lib/onboarding/journey-load';
import { requestMark } from '@/lib/onboarding/request-mark';

/** The joining journey: a request that waits carries the mark its approval sends back, and never its address. */
const at = new Date(Date.now() - 86_400_000).toISOString();
const base = { source: 'public-form', created_at: at, approved_at: null, athlete_id: null, group_id: 'g1' };
const WAITS = { ...base, id: 'r1', email: 'first.person@example.com', full_name: 'First Person', status: 'pending' };
const TABLES: Record<string, object[]> = {
  signup_requests: [
    WAITS,
    { ...base, id: 'r2', email: 'second@example.com', full_name: 'Second', status: 'approved', approved_at: at },
    { ...base, id: 'r3', email: 'third@example.com', full_name: 'Third', status: 'pending', athlete_id: 'a3' },
  ],
  athletes: [{ id: 'a3', name: 'Third', email: 'third@example.com', status: 'invited', created_at: at }],
};
/** As the server answers: 1,000 rows at most, and `range` picks which. */
function query(table: string) {
  let from = 0;
  const q: Record<string, unknown> = new Proxy({}, {
    get: (_o, k) => (k === 'then' ? (done: (v: unknown) => unknown) => Promise.resolve({ data: (TABLES[table] ?? []).slice(from, from + 1000), error: null }).then(done)
      : (...a: unknown[]) => { if (k === 'range') from = a[0] as number; return q; }),
  });
  return q;
}
const who = vi.hoisted(() => ({ user: {} as object }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: who.user }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: query }) }));
vi.mock('@/lib/lifecycle/events', async (orig) => ({ ...(await orig<object>()), lifecycleOn: async () => false }));

const people = async (marks = true) => (await loadOnboardingJourney({ from: query } as never, new Date(), marks)).journey.club.people;

beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32)); });
afterEach(() => { vi.unstubAllEnvs(); });

it('at the approval: of the request, or of the member\'s row when there is one', async () => {
  const all = await people();
  expect(all).toHaveLength(3);
  expect(all.filter((p) => p.requestMark).map((p) => [p.requestId, p.requestMark])).toEqual(expect.arrayContaining([
    ['r1', requestMark(WAITS)], ['r3', requestMark({ id: 'a3', email: 'third@example.com', full_name: 'Third' })],
  ]));
  expect(all.find((p) => p.requestId === 'r2')).not.toHaveProperty('requestMark');
  expect(JSON.stringify(all)).not.toContain('@example.com');
});

it('through Strava: the newest address they left is in it; when that was not read there is no mark', async () => {
  const was = { ...TABLES };
  const email = 'strava_1@strava.madregot.local';
  const ask = (id: string, more: object) => ({ ...base, id, email, full_name: 'Fourth', status: 'pending', source: 'strava-login', athlete_id: 'a4', ...more });
  const member = { id: 'a4', name: 'Fourth', email, status: 'invited', created_at: at };
  const mark = async (...requests: object[]) => { Object.assign(TABLES, { signup_requests: requests, athletes: [member] }); return (await people())[0].requestMark; };
  const want = (notify_email: string | null) => requestMark({ id: 'a4', email, full_name: 'Fourth', notify_email });
  expect(await mark(ask('r4', { notify_email: 'one@example.com' }), ask('r5', { notify_email: 'two@example.com' }))).toBe(want('two@example.com'));
  expect(await mark(ask('r4', { notify_email: null }))).toBe(want(null));
  // Past the 1,000 rows of one answer: the newest is still the one that counts.
  const others = Array.from({ length: 1000 }, (_, i) => ({ ...base, id: `o${i}`, email: `o${i}@example.com`, full_name: 'Other', status: 'rejected', notify_email: null }));
  Object.assign(TABLES, { signup_requests: [ask('r4', { notify_email: 'one@example.com' }), ...others, ask('r5', { notify_email: 'two@example.com' })] });
  expect((await people()).find((p) => p.athleteId === 'a4')?.requestMark).toBe(want('two@example.com'));
  expect(await mark(ask('r4', {}))).toBeUndefined();
  Object.assign(TABLES, was);
});

it('not for whoever may not approve', async () => {
  expect((await people(false)).some((p) => 'requestMark' in p)).toBe(false);
});

it('no key on the server: the list is as it was', async () => {
  vi.stubEnv('ENCRYPTION_KEY', '');
  expect((await people()).some((p) => 'requestMark' in p)).toBe(false);
});

it('the route: a super user who may not approve gets the list without it', async () => {
  const { GET } = await import('@/app/api/admin/onboarding-funnel/route');
  const marked = async (user: object) => { who.user = user; return JSON.stringify(await (await GET(new Request('http://x'))).json()).includes('requestMark'); };
  expect(await marked({ canApprove: true })).toBe(true);
  expect(await marked({ canApprove: false, isSuperUser: true })).toBe(false);
});
