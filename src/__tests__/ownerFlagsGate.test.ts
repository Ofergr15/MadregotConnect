import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Owner 12.12: only the owner (super user) turns a feature on for the whole club or for himself.
 * PUT /api/features/{key}/enablements refuses those two scopes to every other caller — admin included —
 * and GET /api/features/owner (his board) is 403 for anyone else.
 */

type Caller = { email: string; athleteId: string | null; role: string; roles?: string[]; isSuperUser: boolean; isStaff: boolean; canApprove: boolean; isCoreRunner: boolean; viewingAsBy?: string };
let caller: Caller;
const writes: Array<{ op: string; row?: unknown }> = [];

vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => ({ denied: null, caller }),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/features/manage-server', () => ({
  toggleCaller: (c: Caller) => ({ athleteId: c.athleteId, role: c.role, roles: c.roles ?? [c.role], isSuperUser: c.isSuperUser }),
  athleteToggleFacts: async () => ({ isAcademy: false, coachedByCaller: false }),
  managedAthletes: async () => ({ athletes: [], enablements: [] }),
}));

class Q {
  constructor(private table: string) {}
  select() { return this; } eq() { return this; } or() { return this; } limit() { return this; } in() { return this; }
  maybeSingle() { return Promise.resolve({ data: this.table === 'athletes' ? { name: 'x', id: 'own' } : null, error: null }); }
  upsert(row: unknown) { writes.push({ op: 'upsert', row }); return Promise.resolve({ error: null }); }
  delete() { writes.push({ op: 'delete' }); return this; }
  insert(row: unknown) { writes.push({ op: 'insert', row }); return Promise.resolve({ error: null }); }
  then(res: (v: { data: unknown[]; error: null }) => unknown) { return Promise.resolve({ data: [{ feature: 'history', scope_type: 'club', scope_id: '*', enabled: true }], error: null }).then(res); }
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => new Q(t) }) }));
vi.mock('@/lib/features/server', () => ({
  ENABLEMENTS_TABLE: 'feature_enablements', ENABLEMENT_AUDIT_TABLE: 'feature_enablement_audit',
  athleteFacts: async (id: string) => ({ id }),
}));

const owner: Caller = { email: 'o', athleteId: 'own', role: 'admin', roles: ['admin'], isSuperUser: true, isStaff: true, canApprove: true, isCoreRunner: false };
const admin: Caller = { email: 'a', athleteId: 'adm', role: 'admin', roles: ['admin'], isSuperUser: false, isStaff: true, canApprove: true, isCoreRunner: false };
const coach: Caller = { email: 'c', athleteId: 'co', role: 'coach', roles: ['coach'], isSuperUser: false, isStaff: true, canApprove: false, isCoreRunner: false };

async function put(body: unknown) {
  const { PUT } = await import('@/app/api/features/[feature]/enablements/route');
  return PUT(new Request('http://x/api/features/history/enablements', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ feature: 'history' }) });
}

beforeEach(() => { writes.length = 0; });

describe('club + own-row toggles are the owner\'s alone', () => {
  for (const [name, c] of [['admin', admin], ['coach', coach]] as const) {
    it(`${name}: club scope → 403, nothing written`, async () => {
      caller = c;
      const r = await put({ scopeType: 'club', scopeId: '*', enabled: true });
      expect(r.status).toBe(403);
      expect(writes).toEqual([]);
    });
    it(`${name}: their own athlete row → 403`, async () => {
      caller = c;
      const r = await put({ scopeType: 'athlete', scopeId: c.athleteId, enabled: true });
      expect(r.status).toBe(403);
      expect(writes).toEqual([]);
    });
  }
  it('owner: club scope and own row are written', async () => {
    caller = owner;
    expect((await put({ scopeType: 'club', scopeId: '*', enabled: true })).status).toBe(200);
    expect((await put({ scopeType: 'athlete', scopeId: 'own', enabled: null })).status).toBe(200);
  });
  it('owner while viewing as someone → 403', async () => {
    caller = { ...owner, viewingAsBy: 'o' };
    expect((await put({ scopeType: 'club', scopeId: '*', enabled: true })).status).toBe(403);
  });
  it('admin keeps squad/role scopes', async () => {
    caller = admin;
    expect((await put({ scopeType: 'squad', scopeId: 'g1', enabled: true })).status).toBe(200);
  });
});

describe('GET /api/features/owner', () => {
  async function get() {
    const { GET } = await import('@/app/api/features/owner/route');
    return GET(new Request('http://x/api/features/owner'));
  }
  it('403 for admin and coach', async () => {
    for (const c of [admin, coach]) { caller = c; expect((await get()).status).toBe(403); }
  });
  it('403 for the owner viewing as someone', async () => {
    caller = { ...owner, viewingAsBy: 'o' }; expect((await get()).status).toBe(403);
  });
  it('owner gets every flag with club / mine / effective', async () => {
    caller = owner;
    const r = await get();
    expect(r.status).toBe(200);
    const j = await r.json();
    const h = j.features.find((f: { key: string }) => f.key === 'history');
    expect(h).toMatchObject({ club: true, mine: null, effective: true });
    expect(j.features.length).toBeGreaterThan(200);
    // Closed cards of the older run page (question 29): not offered.
    const keys = j.features.map((f: { key: string }) => f.key);
    expect(keys).toContain('native_run_record_line');
    for (const k of ['native_run_plan_match', 'native_run_reps_target', 'native_run_intervals', 'native_run_linked', 'native_run_records']) expect(keys).not.toContain(k);
  });
});
