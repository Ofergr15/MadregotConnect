// POST /api/academy/register saves again with fewer columns only when the database says a column is missing.
// Synthetic people only; mail and push are stubbed.
import { beforeEach, describe, expect, it, vi } from 'vitest';

let existing: Record<string, unknown> | null;
let failWith: { code: string; message?: string } | null;
let writes: Array<{ op: string; row: Record<string, unknown> }>;
const mail = vi.fn();
const card = vi.fn();

vi.mock('@/lib/email', () => ({ notifyAdminNewAcademyRegistration: async () => { mail(); }, notifyAcademyFormReceived: async () => { mail(); } }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => { mail(); }, academyManagerIds: async () => [] }));
vi.mock('@/lib/academy/intake-server', async (orig) => ({ ...(await orig<object>()), recordFormCandidate: async () => { card(); return 'cand-1'; } }));
vi.mock('@/lib/academy/registration', () => ({ mayRegister: async () => true }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let wrote = false;
      const write = (op: string) => (row: Record<string, unknown>) => { if (table === 'athletes') { writes.push({ op, row }); wrote = true; } return chain; };
      // Only the first write of the row fails.
      const answer = (ok: unknown) => (wrote && writes.length === 1 && failWith ? { data: null, error: failWith } : { data: ok, error: null });
      const chain: Record<string, unknown> = {
        insert: write('insert'), update: write('update'),
        maybeSingle: async () => ({ data: table === 'athletes' ? existing : null, error: null }),
        single: async () => answer({ id: 'new-1' }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(answer(wrote ? [{ id: 'x' }] : [])).then(ok),
      };
      for (const m of ['select', 'eq', 'in', 'or', 'is', 'gte', 'limit', 'order', 'ilike', 'neq', 'not', 'contains']) chain[m] = () => chain;
      return chain;
    },
  }),
}));

const { POST } = await import('@/app/api/academy/register/route');
let ip = 0;
const post = () => POST(new Request('https://x.test/', {
  method: 'POST', headers: { 'x-forwarded-for': `10.7.0.${++ip}` },
  body: JSON.stringify({ name: 'Dana Levi', email: 'dana@example.test', phone: '', intake: { city: 'Haifa' } }),
}));
const waiting = { id: 'a1', email: 'dana@example.test', status: 'invited', approved: false, invite_token: 't', onboarding_status: 'academy_pending', academy_intake: null };

beforeEach(() => {
  existing = null; failWith = null; writes = []; mail.mockClear(); card.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe.each([['a new applicant', 'insert', null], ['one who waits already', 'update', waiting]] as const)('%s', (_name, op, row) => {
  beforeEach(() => { existing = row; });

  it.each(['PGRST204', '42703'])('a missing column (%s): saved again without the newer ones', async (code) => {
    failWith = { code };
    expect((await post()).status).toBe(200);
    expect(writes.map((w) => w.op)).toEqual([op, op]);
    expect(writes[0].row).toMatchObject({ is_academy: true, role: 'academy_user' });
    expect(writes[1].row).not.toHaveProperty('is_academy');
    expect(card).toHaveBeenCalledTimes(1);
  });

  it.each(['23505', '23514', '23502', '57014', '08006', 'XX000', ''])('any other error (%s): one try, a clean 500, no card and no mail', async (code) => {
    failWith = { code, message: 'detail of the database' };
    const res = await post();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Registration failed' });
    expect(writes).toHaveLength(1);
    expect(card).not.toHaveBeenCalled();
    expect(mail).not.toHaveBeenCalled();
  });

  it('no error: one write, of the whole row', async () => {
    expect((await post()).status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0].row).toMatchObject({ is_academy: true, role: 'academy_user', approved: false, onboarding_status: 'academy_pending' });
  });
});
