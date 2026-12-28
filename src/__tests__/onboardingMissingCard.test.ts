import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * `native_completeness_card` (off): GET /api/onboarding adds `card`, what the app's one card about missing details needs and
 * the answer did not say. Off = the same answer as before, to the letter.
 */
const ME = '11111111-1111-4111-8111-111111111111';
type Q = { table: string; select: string; filters: unknown[][] };
type A = { data?: unknown; error?: unknown; count?: number };

let user: Record<string, unknown>;
let on: boolean;
let byForm: boolean;
let member: Record<string, unknown>;
let fails: Set<string>;
let rows: Record<string, unknown[]>;
let reads: Q[];

const missing = (column: string) => ({ code: '42703', message: `column athletes.${column} does not exist` });

function answer(q: Q): A {
  if (fails.has(q.table)) return { error: { code: '57014', message: 'timeout' } };
  if (q.table === 'feature_enablements') return { data: on ? [{ feature: 'native_completeness_card', scope_type: 'club', scope_id: '*', enabled: true }] : [] };
  if (q.table === 'athletes') {
    if (fails.has('is_youth') && q.select.includes('is_youth')) return { error: missing('is_youth') };
    if (fails.has('youth row') && q.select.includes('is_youth')) return { error: { code: '57014', message: 'timeout' } };
    if (fails.has('track') && q.select.includes('academy_track')) return { error: { code: '57014', message: 'timeout' } };
    return { data: member };
  }
  if (q.table === 'push_subscriptions') return { count: 0 };
  return { data: rows[q.table] ?? [] };
}

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user }),
  authError: () => new Response('{}', { status: 401 }),
}));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (k: string) => k === 'academy_track_from_form' && byForm }));
vi.mock('@/lib/onboarding/phone-app', () => ({ phoneAppState: async () => ({ opened: true, link: null }) }));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => { const a = answer({ table: 'feature_enablements', select: '', filters: [] }); return { rows: a.data ?? [], failed: !!a.error }; },
  athleteFacts: async (id: string) => ({ id, groupId: null, role: 'runner', isAcademy: false }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const q: Q = { table, select: '', filters: [] };
      const run = () => { reads.push(q); const a = answer(q); return { data: a.data ?? null, error: a.error ?? null, count: a.count ?? null }; };
      const chain: Record<string, unknown> = {};
      for (const m of ['eq', 'or', 'in', 'is', 'limit', 'order']) chain[m] = (...args: unknown[]) => { q.filters.push([m, ...args]); return chain; };
      chain.select = (cols: string) => { q.select = cols; return chain; };
      chain.single = async () => run();
      chain.maybeSingle = async () => run();
      chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad);
      return chain;
    },
  }),
}));

const { GET } = await import('@/app/api/onboarding/route');
const get = async () => (await GET(new Request('https://example.test/api/onboarding'))).json();

beforeEach(() => {
  user = { athleteId: ME, role: 'runner', roles: ['runner'], isStaff: false };
  on = true; byForm = false;
  member = { id: ME, role: 'runner', group_id: null, is_academy: false, is_youth: false, birth_date: null, gender: null, pending_group_id: null, created_at: '2026-01-01T00:00:00Z' };
  fails = new Set();
  rows = {};
  reads = [];
});

describe('GET /api/onboarding, card', () => {
  it('is not there while the switch is off, and nothing more than the switch is read', async () => {
    on = false;
    expect(await get()).not.toHaveProperty('card');
    expect(reads.map((r) => r.table)).not.toContain('athlete_activities');
    expect(reads.map((r) => r.table)).not.toContain('group_change_requests');
  });

  it('leaves the counts as they are', async () => {
    const { card, ...withCard } = await get();
    on = false;
    expect(card).toEqual({ applicable: true, source: { appleHealth: false }, runs: false, pack: 'none' });
    expect(withCard).toEqual(await get());
  });

  it('fits the contract of the app', async () => {
    expectIosContract('onboarding', await get());
    member.is_youth = true;
    expectIosContract('onboarding', await get());
  });

  it('says an iPhone that shares Health, runs, and a request that waits', async () => {
    rows = { watch_devices: [], athlete_activities: [{ id: 'r1' }], group_change_requests: [{ id: 'q1' }] };
    expect((await get()).card).toMatchObject({ runs: true, pack: 'requested' });
    const devices = reads.find((r) => r.table !== 'push_subscriptions' && r.filters.some((f) => f[0] === 'in' && f[1] === 'athlete_id'))!.table;
    rows = { [devices]: [{ athlete_id: ME, health_authorized: true, scheduler_authorized: false }] };
    expect((await get()).card).toMatchObject({ source: { appleHealth: true }, runs: false, pack: 'none' });
  });

  it('knows the pack without asking about requests', async () => {
    member.group_id = 'g1';
    expect((await get()).card.pack).toBe('set');
    member.group_id = null; member.is_academy = true;
    expect((await get()).card.pack).toBe('not_for_you');
    expect(reads.map((r) => r.table)).not.toContain('group_change_requests');
    member.is_academy = false; member.pending_group_id = 'g2';
    expect((await get()).card.pack).toBe('requested');
  });

  it('academy_track_from_form: a trainee of the packs track with no pack has one to choose, an online one does not', async () => {
    member.is_academy = true;
    const pack = async (track: string | null, focus?: string) => {
      member.academy_track = track; member.academy_intake = focus ? { focus } : null;
      return (await get()).card.pack;
    };
    expect(await pack('frontal')).toBe('not_for_you');
    byForm = true;
    expect(await pack('frontal')).toBe('none');
    expect(await pack('online')).toBe('not_for_you');
    expect(await pack(null)).toBe('not_for_you');
    expect(await pack(null, 'רק אונליין')).toBe('not_for_you');
    expect(await pack(null, 'מפגשים')).toBe('none');
    rows = { group_change_requests: [{ id: 'q1' }] };
    expect(await pack('frontal')).toBe('requested');
    fails.add('track');
    expect((await get()).card).not.toHaveProperty('pack');
  });

  it('says only "not applicable" to somebody under 21: the mark, the role or the birth date', async () => {
    const year = new Date().getFullYear();
    for (const change of [{ is_youth: true }, { role: 'u21' }, { birth_date: `${year - 18}-01-01` }]) {
      const was = member; member = { ...member, ...change };
      expect((await get()).card, JSON.stringify(change)).toEqual({ applicable: false });
      member = was;
    }
    user.roles = ['runner', 'u21'];
    expect((await get()).card).toEqual({ applicable: false });
    expect(reads.map((r) => r.table)).not.toContain('athlete_activities');
  });

  it('is not there in view-as, nor when it cannot be told who is under 21', async () => {
    user.viewingAsBy = 'admin@example.test';
    expect(await get()).not.toHaveProperty('card');
    delete user.viewingAsBy;
    fails.add('youth row');
    const body = await get();
    expect(body.applicable).toBe(true);
    expect(body).not.toHaveProperty('card');
  });

  it('works before the youth mark exists', async () => {
    fails.add('is_youth');
    expect((await get()).card.applicable).toBe(true);
    member.birth_date = `${new Date().getFullYear() - 18}-01-01`;
    expect((await get()).card).toEqual({ applicable: false });
  });

  it('leaves out only what could not be read', async () => {
    fails.add('athlete_activities');
    expect((await get()).card).toEqual({ applicable: true, source: { appleHealth: false }, pack: 'none' });
    fails = new Set(['group_change_requests']);
    expect((await get()).card).toEqual({ applicable: true, source: { appleHealth: false }, runs: false });
  });

  it('asks only about the caller', async () => {
    await get();
    const own = reads.filter((r) => ['athletes', 'athlete_activities', 'group_change_requests'].includes(r.table));
    expect(own.length).toBeGreaterThan(3);
    for (const r of own) expect(r.filters.some((f) => f[0] === 'eq' && f[2] === ME), r.table).toBe(true);
  });
});
