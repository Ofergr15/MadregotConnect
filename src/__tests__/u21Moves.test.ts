import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { createMemoryDb } from './helpers/memory-db';

/** UNDER 21 as a regular request (owner, 1.1.2027): in the list, "joined us" with no app, and a move that staff choose. Made-up people. */
const h = vi.hoisted(() => ({ client: null as unknown, caller: {} as Record<string, unknown> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.client }));
vi.mock('@/lib/u21/env-guard', () => ({ assertU21ServerEnv: () => ({ denied: null }) }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));

import { DELETE, POST } from '@/app/api/u21/move/route';
import { PATCH } from '@/app/api/u21/contact/requests/[id]/route';
import { buildLeads } from '@/lib/admin/leads';
import { accountsMovedToU21 } from '@/lib/u21/move-server';
import { u21RequestCopy } from '@/lib/notifications/copy';
import { clearYouthCache } from '@/lib/youth/world';

const T = 'u21_contact_requests';
const S1 = '00000000-0000-4000-8000-0000000000a1'; const C1 = '00000000-0000-4000-8000-0000000000c1';
let mem: ReturnType<typeof createMemoryDb>;
let fails: { table: string; op: string; code: string } | null;
const ADMIN = { athleteId: 'boss', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false };
const MANAGER = { athleteId: 'mgr', role: 'academy_coach', roles: ['academy_coach', 'academy_manager'], isStaff: true, isSuperUser: false };
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearYouthCache(); fails = null; h.caller = { ...ADMIN };
  mem = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      athletes: ['id', 'email', 'approved', 'status', 'onboarding_status', 'is_youth'],
      signup_requests: ['id', 'email', 'full_name', 'phone', 'status', 'intake', 'athlete_id', 'created_at'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'athlete_id', 'accepted_at', 'archived_at', 'archived_reason', 'intake', 'created_at', 'updated_at'],
      [T]: ['id', 'full_name', 'phone', 'birth_date', 'parent_phone', 'status', 'created_at', 'status_at', 'moved_from'],
    },
    unique: { [T]: [['moved_from']] },
    fail: (q) => (fails && q.table === fails.table && q.op === fails.op ? { code: fails.code, message: 'x' } : null),
  });
  h.client = mem.client;
  mem.tables.feature_enablements.push({ feature: 'u21_contact_only', scope_type: 'club', scope_id: '*', enabled: true });
  mem.tables.signup_requests.push({ id: S1, email: 'noga@example.com', full_name: 'Noga Example', phone: '050-111-2222', status: 'pending', athlete_id: null, created_at: '2026-12-31T10:00:00Z', intake: { joiner: { proven: '', birthDate: '2009-05-05', guardianPhone: '0529999999' } } });
  mem.tables.academy_candidates.push({ id: C1, name: 'Amit Example', email: 'amit@example.com', phone: null, athlete_id: 'wait1', accepted_at: null, archived_at: null, archived_reason: null, intake: {}, created_at: '2026-12-30T10:00:00Z' });
  mem.tables.athletes.push({ id: 'wait1', email: 'amit@example.com', approved: false, status: 'invited', onboarding_status: 'academy_pending' });
});
const call = async (fn: (r: Request) => Promise<Response>, ref: unknown) => { const r = await fn(new Request('https://x/api/u21/move', { method: 'POST', body: JSON.stringify({ ref }) })); return { status: r.status, body: await r.json() }; };
const mark = (id: string, status: string) => PATCH(new Request('https://x', { method: 'PATCH', body: JSON.stringify({ status }) }), { params: Promise.resolve({ id }) });
const u21 = () => mem.tables[T];

describe('a move', () => {
  it('of a club request: the details go along, it leaves the waiting list, and back', async () => {
    const r = await call(POST, `signup:${S1}`);
    expect(r).toEqual({ status: 200, body: { ok: true, ref: `u21:${u21()[0].id}` } });
    expect(u21()[0]).toMatchObject({ full_name: 'Noga Example', phone: '0501112222', birth_date: '2009-05-05', parent_phone: '0529999999', status: 'open', created_at: '2026-12-31T10:00:00Z', moved_from: `signup:${S1}` });
    expect(mem.tables.signup_requests[0].status).toBe('moved');
    expect((await call(POST, `signup:${S1}`)).body.code).toBe('decided');
    expect(await call(DELETE, r.body.ref)).toEqual({ status: 200, body: { ok: true, ref: `signup:${S1}` } });
    expect([u21(), mem.tables.signup_requests[0].status]).toEqual([[], 'pending']);
  });
  it('of an academy card: archived, its waiting account is known as moved, and back', async () => {
    const { body } = await call(POST, `academy:${C1}`);
    expect(u21()[0]).toMatchObject({ full_name: 'Amit Example', phone: null, birth_date: null });
    expect(mem.tables.academy_candidates[0].archived_at).toBeTruthy();
    expect([...await accountsMovedToU21(h.client as never, 'wait1')]).toEqual(['wait1']);
    expect((await call(POST, `academy:${C1}`)).body.code).toBe('archived');
    await call(DELETE, body.ref);
    expect(mem.tables.academy_candidates[0]).toMatchObject({ archived_at: null, archived_reason: null });
    expect((await accountsMovedToU21(h.client as never)).size).toBe(0);
  });
  it('writes to nothing but the form and the U21 row: no account, mail or push', async () => {
    await call(POST, `academy:${C1}`);
    expect(mem.log.filter((q) => q.op !== 'select').map((q) => `${q.op} ${q.table}`)).toEqual([`insert ${T}`, 'update academy_candidates']);
  });
  it('is refused for whoever is in, or was', async () => {
    mem.tables.athletes.push({ id: 'in', email: 'noga@example.com', approved: true, status: 'active', onboarding_status: null });
    expect(await call(POST, `signup:${S1}`)).toEqual({ status: 409, body: { error: 'has_account', code: 'has_account' } });
    mem.tables.academy_candidates[0].accepted_at = '2026-12-31T10:00:00Z';
    expect((await call(POST, `academy:${C1}`)).body.code).toBe('accepted');
    expect(u21()).toEqual([]);
  });
  it('is not taken back once the request was marked', async () => {
    const { body } = await call(POST, `signup:${S1}`);
    expect((await mark(u21()[0].id, 'joined')).status).toBe(200);
    expect((await call(DELETE, body.ref)).body.code).toBe('decided');
    expect(mem.tables.signup_requests[0].status).toBe('moved');
  });
  it('before the SQL: 503, and the person is where they were, once', async () => {
    fails = { table: 'signup_requests', op: 'update', code: '23514' };
    expect((await call(POST, `signup:${S1}`)).status).toBe(503);
    expect([u21(), mem.tables.signup_requests[0].status]).toEqual([[], 'pending']);
    fails = { table: T, op: 'update', code: '23514' };
    u21().push({ id: C1, full_name: 'X Y', status: 'open' });
    expect((await mark(C1, 'joined')).status).toBe(503);
  });
  it('the academy manager may; a coach, an approver, view-as and a switch that is off may not', async () => {
    h.caller = { ...MANAGER };
    expect((await call(POST, `signup:${S1}`)).status).toBe(200);
    for (const c of [{ ...ADMIN, role: 'coach', roles: ['coach'] }, { ...ADMIN, role: 'runner', roles: [], isStaff: false, canApprove: true }, { ...ADMIN, viewingAsBy: 'x' }]) {
      h.caller = c;
      expect((await call(POST, `academy:${C1}`)).status).toBe(403);
    }
    h.caller = { ...ADMIN };
    for (const bad of ['u21:x', `u21:${S1}`, `signup:${S1}:x`, null]) expect((await call(POST, bad)).status).toBe(400);
    mem.tables.feature_enablements.length = 0;
    expect((await call(POST, `academy:${C1}`)).status).toBe(404);
  });
});

it('the list: one row for a U21 request, with its stage, and the form they came from is not a second one', () => {
  const contact = (id: string, status: string, movedFrom: string | null = null) => ({ id, name: id, phone: null, status, statusAt: '2027-01-01T08:00:00Z', movedFrom, email: movedFrom ? 'noga@example.com' : null, createdAt: '2026-12-31T10:00:00Z' });
  const leads = buildLeads({
    signups: [{ id: S1, email: 'noga@example.com', fullName: 'Noga', phone: null, status: 'pending', source: null, channel: null, createdAt: '2026-12-31T10:00:00Z', athleteId: null, decisionNote: null, decidedById: null }],
    athletes: [], candidates: [], candidateEvents: [], u21: [], now: '2027-01-01T09:00:00Z',
    u21Contacts: [contact('a', 'open', `signup:${S1}`), contact('b', 'contacted'), contact('c', 'joined'), contact('d', 'not_relevant')],
  });
  expect(leads.map((l) => [l.ref, l.track, l.stage, l.joinedAt]).sort()).toEqual([
    ['u21:a', 'u21', 'new', null], ['u21:b', 'u21', 'new', null], ['u21:c', 'u21', 'joined', '2027-01-01T08:00:00Z'], ['u21:d', 'u21', 'archived', null],
  ]);
  expect(leads.find((l) => l.ref === 'u21:a')!.email).toBe('noga@example.com');
});

it('the notification names nobody, and the SQL allows exactly what the code writes', () => {
  expect(JSON.stringify([u21RequestCopy('he'), u21RequestCopy('en')])).not.toMatch(/\d{5}|@/);
  const sql = readFileSync('supabase/drafts/u21_joined_and_moves.NOT-RUN.sql', 'utf8');
  expect(sql).toContain("('open', 'contacted', 'joined', 'not_relevant')");
  expect(sql).toContain("('pending', 'approved', 'rejected', 'member', 'moved')");
});
