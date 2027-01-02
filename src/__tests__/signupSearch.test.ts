import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findSignups, phoneDigits, signupHref, signupState, type SignupHit, type SignupPerson } from '@/lib/admin/signup-search';

/**
 * The search over everybody who signed up (POST /api/admin/signup-search): every track and every state, and who finds whom.
 * Made-up people only.
 */

const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
type Row = Record<string, unknown>;
let db: Record<string, Row[]> = {};
let failing = '';

const at = (d: number) => `2026-12-${String(d).padStart(2, '0')}T08:00:00Z`;
const fresh = () => ({
  signup_requests: [
    { id: id(1), email: 'noa.demo@example.com', status: 'pending', source: 'public-form', created_at: at(20), athlete_id: null, full_name: 'נועה דוגמה', phone: '050-1112233' },
    { id: id(2), email: 'dan.demo@example.com', status: 'rejected', source: 'public-form', created_at: at(10), athlete_id: null, full_name: 'Dan Demo', phone: null },
    { id: id(3), email: 'maya.demo@example.com', status: 'approved', source: 'public-form', created_at: at(11), athlete_id: id(4), full_name: 'Maya Demo', phone: null },
  ],
  athletes: [
    { id: id(4), name: 'Maya Demo', email: 'maya.demo@example.com', phone: '0521112233', status: 'active', approved: true, is_academy: false, last_seen_at: null, created_at: at(11) },
    { id: id(5), name: 'Old Demo', email: 'old.demo@example.com', phone: null, status: 'active', approved: true, is_academy: false, last_seen_at: at(30), created_at: '2026-01-01T08:00:00Z' },
    { id: id(6), name: 'Young Demo', email: 'young.demo@example.com', phone: null, status: 'active', approved: true, is_academy: false, is_youth: true, last_seen_at: null, created_at: at(1) },
    { id: id(7), name: 'Kid Demo', email: 'kid.demo@example.com', phone: null, status: 'active', approved: true, is_academy: false, last_seen_at: null, created_at: at(1) },
  ],
  academy_candidates: [
    { id: id(8), name: 'Gil Demo', email: 'gil.demo@example.com', phone: '054-7778899', goal: null, source: 'form', athlete_id: null, archived_at: null, archived_reason: null, created_at: at(21), invited_at: null, accepted_at: null },
    { id: id(9), name: 'File Demo', email: 'file.demo@example.com', phone: null, goal: null, source: 'import', athlete_id: null, archived_at: null, archived_reason: null, created_at: at(2), invited_at: null, accepted_at: null },
  ],
  academy_candidate_events: [{ candidate_id: id(8), stage: 'form', occurred_at: at(21) }],
  // The same mail as an account nobody marked as youth.
  u21_registrations: [{ id: 'aaaaaaaa-0000-4000-8000-000000000000', track: 'basic', first_name: 'Kid', last_name: 'Demo', email: 'kid.demo@example.com', phone: '', status: 'pending_review', red_flag: true, created_at: at(3) }],
  u21_contact_requests: [{ id: 'bbbbbbbb-0000-4000-8000-000000000000', full_name: 'Teen Demo', phone: '0501234567', birth_date: '2009-01-01', parent_phone: '0509999999', status: 'open', created_at: at(22) }],
}) as Record<string, Row[]>;

class Query implements PromiseLike<{ data: unknown; error: unknown }> {
  private where: Array<[string, unknown]> = [];
  constructor(private table: string) {}
  select() { return this; } order() { return this; } range() { return this; } limit() { return this; } in() { return this; }
  eq(c: string, v: unknown) { this.where.push([c, v]); return this; }
  then<A, B>(ok?: ((v: { data: unknown; error: unknown }) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
    const rows = db[this.table]?.filter((r) => this.where.every(([c, x]) => r[c] === x));
    const v = this.table === failing ? { data: null, error: { code: '57014', message: 'x' } } : { data: rows ?? null, error: rows ? null : { code: '42P01' } };
    return Promise.resolve(v).then(ok, bad);
  }
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => new Query(t) }) }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => ({ on: false }) }));
vi.mock('@/lib/push', () => ({ pushReach: async () => new Map() }));
let youthFailed = false;
vi.mock('@/lib/youth/world', async (real) => ({
  ...(await real<object>()),
  youthAthleteIds: async () => ({ ids: new Set(db.athletes.filter((a) => a.is_youth).map((a) => a.id as string)), failed: youthFailed }),
}));
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));

const as = (c: Row) => resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { email: 's@x', athleteId: 's', role: 'runner', roles: [], isSuperUser: false, canApprove: false, isStaff: true, ...c } });
const get = async (q: string) => {
  const { POST } = await import('@/app/api/admin/signup-search/route');
  return POST(new Request('http://x/api/admin/signup-search', { method: 'POST', body: JSON.stringify({ q }) }));
};
const find = async (q: string): Promise<SignupHit[]> => (await (await get(q)).json()).hits;
const names = async (q: string) => (await find(q)).map((h) => h.name).sort();

beforeEach(() => { db = fresh(); failing = ''; youthFailed = false; resolveVerifiedCaller.mockReset(); });

describe('an admin finds everybody', () => {
  beforeEach(() => as({ role: 'admin' }));
  it('every track and every state, one row each', async () => {
    expect(await names('demo')).toEqual(['Dan Demo', 'File Demo', 'Gil Demo', 'Kid Demo', 'Maya Demo', 'Old Demo', 'Teen Demo', 'Young Demo', 'נועה דוגמה']);
    const state = Object.fromEntries((await find('demo')).map((h) => [h.name, h.state === 'step' ? h.step : h.state]));
    expect(state).toEqual({
      'Dan Demo': 'rejected', 'File Demo': 'file', 'Gil Demo': 'characterization', 'Kid Demo': 'waiting', 'Maya Demo': 'approved',
      'Old Demo': 'in', 'Teen Demo': 'waiting', 'Young Demo': 'approved', 'נועה דוגמה': 'waiting',
    });
  });
  it('by a Hebrew name, a name in the other script, mail and phone', async () => {
    expect(await names('נועה')).toEqual(['נועה דוגמה']);
    expect(await names('גיל')).toContain('Gil Demo');
    expect(await names('maya.demo@')).toEqual(['Maya Demo']);
    for (const p of ['0501112233', '050-111', '+972 50 111 2233']) expect(await names(p)).toEqual(['נועה דוגמה']);
  });
  it('no answer of a form, no birth date, no parent phone', async () => {
    expect(JSON.stringify(await find('demo'))).not.toMatch(/2009-01-01|0509999999|redFlag|intake/);
  });
});

describe('who finds whom', () => {
  it('a runner and a coach are refused; no session is refused', async () => {
    for (const role of ['runner', 'coach', 'academy_coach']) { as({ role }); expect((await get('demo')).status).toBe(403); }
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response('{}', { status: 401 }) });
    expect((await get('demo')).status).toBe(401);
  });
  it.each([['open', 'waiting'], ['contacted', 'contacted'], ['joined', 'joined'], ['not_relevant', 'archived']])('a request under 21 marked %s is found as %s', async (status, state) => {
    as({ role: 'admin' });
    db.u21_contact_requests[0].status = status;
    expect((await find('Teen Demo'))[0]).toMatchObject({ track: 'u21', state });
  });
  it('an approver who is no admin: the club, nobody under 21 by any mark, and no phone', async () => {
    as({ role: 'coach', canApprove: true });
    expect(await names('demo')).toEqual(['Dan Demo', 'Maya Demo', 'Old Demo', 'נועה דוגמה']);
    expect((await find('demo')).every((h) => h.phone === null)).toBe(true);
    expect(await names('0501112233')).toEqual([]);
  });
  it('the academy manager: the academy alone, with its phones', async () => {
    as({ role: 'academy_manager' });
    expect(await names('demo')).toEqual(['File Demo', 'Gil Demo']);
    expect((await find('Gil'))[0].phone).toBe('054-7778899');
  });
  it('an admin who views as somebody finds nobody under 21', async () => {
    as({ role: 'admin', viewingAsBy: 'x' });
    expect(await names('demo')).not.toEqual(expect.arrayContaining(['Teen Demo']));
    expect(await names('kid')).toEqual([]);
  });
});

describe('what was not read is never "nobody"', () => {
  it.each(['signup_requests', 'athletes', 'academy_candidates', 'u21_contact_requests'])('%s', async (table) => {
    as({ role: 'admin' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failing = table;
    expect((await get('demo')).status).toBe(503);
  });
  it('who is under 21', async () => {
    as({ role: 'coach', canApprove: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    youthFailed = true;
    expect((await get('demo')).status).toBe(503);
  });
  it('one letter is not a search', async () => { as({ role: 'admin' }); expect((await get('d')).status).toBe(400); });
});

describe('the rules', () => {
  it('phones are one number however they are written', () => {
    for (const p of ['050-123 4567', '+972-50-1234567', '00972501234567', '972501234567']) expect(phoneDigits(p)).toBe('0501234567');
  });
  it('newest first', () => {
    const p = (name: string, since: string) => ({ name, since, names: [name], emails: [], phone: null }) as unknown as SignupPerson;
    expect(findSignups([p('demo a', at(1)), p('demo b', at(5))], 'demo').map((x) => x.name)).toEqual(['demo b', 'demo a']);
  });
  it('a removed member is said so, whatever the stage', () => {
    expect(signupState({ track: 'club', stage: 'ready', source: null, removed: true }).state).toBe('removed');
  });
  it('each opens where staff handle them', () => {
    const h = { ref: `academy:${id(8)}`, refs: [`academy:${id(8)}`], name: 'Gil', email: 'g@x', athleteId: null };
    expect(signupHref({ ...h, track: 'academy', state: 'step' })).toBe(`/dashboard/academy?tab=funnel&candidate=${id(8)}`);
    expect(signupHref({ ...h, track: 'club', state: 'waiting' })).toBe('/dashboard/entry-queue?at=all&q=g%40x');
    expect(signupHref({ ...h, track: 'u21', state: 'waiting' })).toBe('/dashboard/u21-contact');
  });
});
