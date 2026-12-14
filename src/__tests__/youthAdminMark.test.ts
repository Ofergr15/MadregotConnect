import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * S5 — POST /api/youth/registrations/[id]/mark (flag `youth_admin_mark`, default off). Only an admin marks a youth, only
 * from a registration the youth coach approved; the parent sign-off and the age are re-checked on the row; the athlete
 * must be the registrant (same email), active, not staff, no extra roles. Writes youth_health, youth_guardian_consent
 * (under 18) and, last, athletes.is_youth + role u21.
 */
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  flag: true,
  tables: {} as Record<string, Record<string, unknown>[]>,
  writes: [] as Array<{ table: string; op: string; value: unknown }>,
  caller: {} as Record<string, unknown>,
}));

function fakeDb() {
  return {
    from(table: string) {
      let rows = [...(h.tables[table] || [])];
      let patch: Row | null = null;
      const b: Row = {};
      const self = () => b;
      b.select = self;
      b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return b; };
      b.update = (p: Row) => { patch = p; h.writes.push({ table, op: 'update', value: p }); return b; };
      b.upsert = async (v: Row) => { h.writes.push({ table, op: 'upsert', value: v }); return { error: null }; };
      b.insert = async (v: Row) => { h.writes.push({ table, op: 'insert', value: v }); return { error: null }; };
      b.maybeSingle = async () => {
        if (patch) for (const r of rows) Object.assign(r, patch);
        return { data: rows[0] ?? null, error: null };
      };
      return b;
    },
  };
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/u21/env-guard', () => ({ assertU21ServerEnv: () => ({ denied: null }) }));
vi.mock('@/lib/features/server', () => ({
  enablementRows: async (f: string) => (f === 'youth_admin_mark' && h.flag ? [{ feature: f, scope_type: 'club', scope_id: '*', enabled: true }] : []),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }),
}));

const REG = '00000000-0000-4000-8000-0000000000a1';
const ATH = '00000000-0000-4000-8000-0000000000b1';
const ADMIN = { athleteId: 'admin-1', isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'], email: 'a@x', canApprove: true };
const COACH = { ...ADMIN, athleteId: 'coach-1', role: 'coach', roles: ['coach'] };

// Born 2009-06-01: 17 on 2026-12-14 (a minor → parent sign-off required).
const reg = (extra: Row = {}): Row => ({
  id: REG, track: 'basic', first_name: 'Noa', last_name: 'Cohen', email: 'Noa@X.com', birth_date: '2009-06-01', age_band: '16-17',
  guardian_name: 'Dana Cohen', guardian_phone: '0521234567', guardian_consent: true,
  red_flag: false, flag_chest_pain: false, flag_fainting: false, flag_bone_pain: false, flag_acute_injury: false,
  intake: {}, status: 'accepted', created_at: '2026-12-10T08:00:00Z', updated_at: '2026-12-12T09:00:00Z', ...extra,
});
const ath = (extra: Row = {}): Row => ({ id: ATH, email: 'noa@x.com', role: 'runner', extra_roles: [], status: 'active', is_youth: false, ...extra });

beforeEach(() => {
  h.flag = true;
  h.caller = { ...ADMIN };
  h.writes = [];
  h.tables = { u21_registrations: [reg()], athletes: [ath()] };
});

const mark = async (body: unknown = { athleteId: ATH }, id = REG) => {
  const { POST } = await import('@/app/api/youth/registrations/[id]/mark/route');
  return POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};
const codeOf = async (r: Response) => (await r.json()).code;

describe('POST /api/youth/registrations/[id]/mark', () => {
  it('admin + approved minor: health row, consent row, then is_youth + role u21; never cached', async () => {
    const res = await mark();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toMatchObject({ ok: true, athleteId: ATH, already: false, consentRecorded: true });
    expect(h.writes.map((w) => `${w.table}:${w.op}`)).toEqual(['youth_health:upsert', 'youth_guardian_consent:insert', 'athletes:update']);
    expect(h.writes[1].value).toMatchObject({ athlete_id: ATH, guardian_name: 'Dana Cohen', guardian_phone: '0521234567', method: 'in_app', consented_at: '2026-12-10T08:00:00Z' });
    expect(h.writes[2].value).toEqual({ is_youth: true, role: 'u21' });
    expect(h.tables.athletes[0]).toMatchObject({ is_youth: true, role: 'u21' });
  });

  it('18+: no consent row; a red flag records its clearance time', async () => {
    h.tables.u21_registrations = [reg({ birth_date: '2006-01-01', age_band: '18-21', guardian_name: null, guardian_phone: null, guardian_consent: false, red_flag: true, flag_fainting: true })];
    const res = await mark();
    expect(res.status).toBe(200);
    expect(h.writes.map((w) => w.table)).toEqual(['youth_health', 'athletes']);
    expect(h.writes[0].value).toMatchObject({ red_flags: ['fainting'], cleared_at: '2026-12-12T09:00:00Z' });
  });

  it('only an admin (a coach, even the youth coach, is 403 admin_only); view-as is 403; flag off is 404', async () => {
    h.caller = { ...COACH };
    expect(await codeOf(await mark())).toBe('admin_only');
    h.caller = { ...ADMIN, viewingAsBy: 'x' };
    expect(await codeOf(await mark())).toBe('view_as');
    h.caller = { ...ADMIN };
    h.flag = false;
    const off = await mark();
    expect(off.status).toBe(404);
    expect(h.writes).toEqual([]);
  });

  it('gates, each 409 with nothing written', async () => {
    const cases: Array<[Row, Row, string]> = [
      [{ status: 'pending_review' }, {}, 'not_approved'],
      [{ status: 'reviewed' }, {}, 'not_approved'],
      [{ guardian_consent: false }, {}, 'guardian_approval_missing'],
      [{ guardian_name: 'D' }, {}, 'guardian_approval_missing'],
      [{ birth_date: '2012-01-01' }, {}, 'age_out_of_range'],
      [{ birth_date: '2003-01-01', age_band: '18-21' }, {}, 'age_out_of_range'],
      [{}, { status: 'removed' }, 'athlete_inactive'],
      [{}, { role: 'coach' }, 'staff_account'],
      [{}, { extra_roles: ['academy_manager'] }, 'staff_account'],
      [{}, { extra_roles: ['pack_leader'] }, 'extra_roles'],
      [{}, { email: 'other@x.com' }, 'email_mismatch'],
      [{}, { email: null }, 'email_mismatch'],
    ];
    for (const [r, a, code] of cases) {
      h.writes = [];
      h.tables = { u21_registrations: [reg(r)], athletes: [ath(a)] };
      const res = await mark();
      expect(res.status, code).toBe(409);
      expect(await codeOf(res), JSON.stringify([r, a])).toBe(code);
      expect(h.writes).toEqual([]);
    }
  });

  it('already youth: 200 already, nothing written; bad ids are 400 / 404', async () => {
    h.tables.athletes = [ath({ is_youth: true })];
    expect(await (await mark()).json()).toMatchObject({ already: true });
    expect(h.writes).toEqual([]);
    expect((await mark({ athleteId: 'nope' })).status).toBe(400);
    expect((await mark({ athleteId: ATH, role: 'admin' })).status).toBe(400);
    expect((await mark({ athleteId: ATH }, 'nope')).status).toBe(404);
    h.tables.u21_registrations = [];
    expect((await mark()).status).toBe(404);
  });
});
