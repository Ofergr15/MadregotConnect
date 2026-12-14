import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Y4 — the youth coach's registration queue (/api/youth/registrations, /[id]/approve, /[id]/hold).
 * Pinned: coaching staff only (a runner and a youth are 403), the flag gates everything (404 feature_off),
 * a red-flag health answer holds the registration until the coach approves with healthCleared, health
 * answers are in the staff answer only and never cached, hold is idempotent, a done one is not_open,
 * and a failed youth read refuses (fails closed).
 */

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  tables: {} as Record<string, Record<string, unknown>[]>,
  flag: true,
  youth: { ids: new Set<string>(), failed: false },
  caller: { athleteId: 'coach-1', isStaff: true, isSuperUser: false, role: 'coach', email: 'c@x', canApprove: true, isCoreRunner: false } as Record<string, unknown>,
  updates: [] as Record<string, unknown>[],
}));

function fakeDb() {
  return {
    from(table: string) {
      let rows = table === 'u21_registrations' ? [...h.rows] : [...(h.tables[table] || [])];
      let patch: Record<string, unknown> | null = null;
      const b: Record<string, unknown> = {};
      const self = () => b;
      b.select = self; b.order = self; b.limit = self;
      b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return b; };
      b.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return b; };
      b.update = (p: Record<string, unknown>) => { patch = p; return b; };
      const apply = () => {
        if (!patch) return rows;
        h.updates.push(patch);
        for (const r of rows) Object.assign(r, patch);
        return rows;
      };
      b.maybeSingle = async () => ({ data: apply()[0] ?? null, error: null });
      b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: apply(), error: null }).then(res);
      return b;
    },
  };
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/u21/env-guard', () => ({ assertU21ServerEnv: () => ({ denied: null }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { ...h.caller, roles: [h.caller.role] } }),
}));
vi.mock('@/lib/youth/messages-server', async (orig) => ({ ...(await orig<object>()), youthU21On: async () => h.flag }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => h.youth }));

const ID_OK = '00000000-0000-4000-8000-000000000001';
const ID_FLAG = '00000000-0000-4000-8000-000000000002';
const ID_DONE = '00000000-0000-4000-8000-000000000003';
const reg = (id: string, extra: Row = {}): Row => ({
  id, track: 'basic', first_name: 'Noa', last_name: 'Cohen', age_band: '16-17',
  guardian_name: 'Dana Cohen', guardian_phone: '0521234567', guardian_consent: true, red_flag: false,
  flag_chest_pain: false, flag_fainting: false, flag_bone_pain: false, flag_acute_injury: false,
  intake: { chestPain: 'no', fainting: 'no', bonePain: 'no', acuteInjury: 'no', injuries: 'old ankle sprain', email: 'noa@x', phone: '0501234567' },
  status: 'pending_review', created_at: '2026-12-14T08:00:00Z', updated_at: null, ...extra,
});

const COACH = { athleteId: 'coach-1', isStaff: true, isSuperUser: false, role: 'coach', email: 'c@x', canApprove: true, isCoreRunner: false };
const RUNNER = { ...COACH, athleteId: 'runner-1', isStaff: false, role: 'runner' };

const YOUTH_1 = 'youth-1';
const YG = 'group-youth';
beforeEach(() => {
  h.flag = true;
  // One youth in the youth group, led by coach-1: coach-1 is the youth coach (Y8, lib/youth/coach-role.ts).
  h.youth = { ids: new Set([YOUTH_1]), failed: false };
  h.tables = {
    athletes: [{ id: YOUTH_1, group_id: YG, status: 'active' }],
    pack_leaders: [{ pack_id: YG, athlete_id: 'coach-1' }],
  };
  h.caller = { ...COACH };
  h.updates = [];
  h.rows = [
    reg(ID_OK),
    reg(ID_FLAG, { red_flag: true, flag_chest_pain: true, intake: { chestPain: 'yes', fainting: 'no', bonePain: 'no', acuteInjury: 'no' } }),
    reg(ID_DONE, { status: 'accepted' }),
  ];
});

const list = async (qs = '') => (await import('@/app/api/youth/registrations/route')).GET(new Request(`http://x/api/youth/registrations${qs}`));
const post = (body?: unknown) => new Request('http://x', { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const approve = async (id: string, body?: unknown) =>
  (await import('@/app/api/youth/registrations/[id]/approve/route')).POST(post(body), { params: Promise.resolve({ id }) });
const hold = async (id: string, body?: unknown) =>
  (await import('@/app/api/youth/registrations/[id]/hold/route')).POST(post(body), { params: Promise.resolve({ id }) });

describe('GET /api/youth/registrations', () => {
  it('staff: the open queue, oldest first, with the health answers, never cached; no contact details', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = await res.json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([ID_OK, ID_FLAG]);
    const flagged = body.items[1];
    expect(flagged.state).toBe('held');
    expect(flagged.holdReason).toBe('health');
    expect(flagged.health.needsAttention).toBe(true);
    expect(flagged.health.redFlags).toEqual(['chest_pain']);
    expect(flagged.health.answers.find((a: { key: string }) => a.key === 'chestPain').answer).toBe('כן');
    expect(body.items[0].state).toBe('pending');
    expect(body.items[0].health.answers.find((a: { key: string }) => a.key === 'injuries').answer).toBe('old ankle sprain');
    const s = JSON.stringify(body);
    expect(s).not.toContain('noa@x');
    expect(s).not.toContain('0501234567');
  });

  it('?status=all adds the done ones; a bad status is 400', async () => {
    expect((await (await list('?status=all')).json()).items).toHaveLength(3);
    expect((await list('?status=x')).status).toBe(400);
  });

  it('a runner is 403, a youth with a staff role is 403, flag off is 404, a failed youth read is 403', async () => {
    h.caller = { ...RUNNER };
    expect((await list()).status).toBe(403);
    h.caller = { ...COACH };
    h.youth = { ids: new Set(['coach-1', YOUTH_1]), failed: false };
    expect((await list()).status).toBe(403);
    h.youth = { ids: new Set(), failed: true };
    expect((await list()).status, 'fails closed').toBe(403);
    h.youth = { ids: new Set([YOUTH_1]), failed: false };
    h.flag = false;
    const off = await list();
    expect(off.status).toBe(404);
    expect((await off.json()).code).toBe('feature_off');
  });
});

describe('POST approve / hold', () => {
  it('a clean registration is approved', async () => {
    const res = await approve(ID_OK);
    expect(res.status).toBe(200);
    expect((await res.json()).item.state).toBe('approved');
    expect(h.updates[0]).toMatchObject({ status: 'accepted' });
  });

  it('a red-flag registration is held until the coach approves with healthCleared', async () => {
    const first = await approve(ID_FLAG);
    expect(first.status).toBe(409);
    expect((await first.json()).code).toBe('health_review_required');
    expect(h.updates).toHaveLength(0);
    expect((await approve(ID_FLAG, { healthCleared: false })).status).toBe(409);
    const ok = await approve(ID_FLAG, { healthCleared: true });
    expect(ok.status).toBe(200);
    expect((await ok.json()).item.state).toBe('approved');
  });

  it('a done one is not_open; an unknown id 404; an unknown body key 400', async () => {
    expect((await (await approve(ID_DONE)).json()).code).toBe('not_open');
    expect((await approve('00000000-0000-4000-8000-0000000000ff')).status).toBe(404);
    expect((await approve('nope')).status).toBe(404);
    expect((await approve(ID_OK, { status: 'accepted' })).status).toBe(400);
  });

  it('hold: pending → held (coach); idempotent; a done one is not_open; then approve works', async () => {
    const res = await hold(ID_OK);
    expect(res.status).toBe(200);
    const item = (await res.json()).item;
    expect([item.state, item.holdReason]).toEqual(['held', 'coach']);
    expect((await hold(ID_OK)).status).toBe(200);
    expect(h.updates).toHaveLength(1);
    expect((await hold(ID_DONE)).status).toBe(409);
    expect((await hold(ID_OK, { x: 1 })).status).toBe(400);
    expect((await approve(ID_OK)).status).toBe(200);
  });

  it('writes: a runner is 403; view-as is 403 view_as', async () => {
    h.caller = { ...RUNNER };
    expect((await approve(ID_OK)).status).toBe(403);
    expect((await hold(ID_OK)).status).toBe(403);
    h.caller = { ...COACH, viewingAsBy: 'admin@x' };
    const res = await approve(ID_OK);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('view_as');
    expect(h.updates).toHaveLength(0);
  });
});

describe('Y7: parent sign-off (option A) — the server enforces it', () => {
  const ID_MINOR = '00000000-0000-4000-8000-000000000004';
  const ID_ADULT = '00000000-0000-4000-8000-000000000005';
  const items = async () => (await (await list()).json()).items as Array<Record<string, any>>;

  it('staff read the stored approval in the queue (name, phone, wording, placeholder flag)', async () => {
    const it0 = (await items()).find((i) => i.id === ID_OK)!;
    expect(it0.guardian).toEqual({
      required: true, approved: true, name: 'Dana Cohen', phone: '0521234567',
      approvalText: expect.stringContaining('אישור הורה'), wordingPlaceholder: true,
    });
  });

  it('a minor without a complete stored approval stays held (guardian) and cannot be approved, even with healthCleared', async () => {
    for (const missing of [{ guardian_consent: false }, { guardian_name: null }, { guardian_name: 'D' }, { guardian_phone: '' }, { guardian_name: 'x'.repeat(81) }]) {
      h.rows = [reg(ID_MINOR, missing)];
      h.updates = [];
      const it0 = (await items())[0];
      expect([it0.state, it0.holdReason, it0.guardian.approved]).toEqual(['held', 'guardian', false]);
      const res = await approve(ID_MINOR, { healthCleared: true });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('guardian_approval_missing');
      expect(h.updates, 'nothing written').toHaveLength(0);
    }
  });

  it('18+: no sign-off needed, no guardian fields in the item', async () => {
    h.rows = [reg(ID_ADULT, { age_band: '18-21', guardian_name: null, guardian_phone: null, guardian_consent: false })];
    const it0 = (await items())[0];
    expect(it0.guardian).toMatchObject({ required: false, name: null, phone: null });
    expect(it0.state).toBe('pending');
    expect((await approve(ID_ADULT)).status).toBe(200);
  });

  it('the register route still refuses a minor without the sign-off (the first lock)', async () => {
    const { validateU21Intake } = await import('@/lib/u21/intake');
    const birth = new Date(Date.now() - 17 * 365.25 * 86_400_000).toISOString().slice(0, 10);
    const v = validateU21Intake('basic', { firstName: 'N', lastName: 'C', email: 'n@x.co', phone: '0501234567', birthDate: birth, guardianName: 'Dana Cohen', guardianPhone: '0521234567', guardianConsent: false });
    expect(v.ok).toBe(false);
    expect(v.errors.guardianConsent).toBeTruthy();
  });
});

describe('Y8: the youth coach (a staff account leading a youth group) and admins — nobody else', () => {
  const OTHER = { ...COACH, athleteId: 'coach-2' };
  const ADMIN = { ...COACH, athleteId: 'admin-1', role: 'admin' };

  it('the youth coach and an admin get the queue (with their seat); another coach is 403 on every route', async () => {
    expect((await (await list()).json()).seat).toBe('youth_coach');
    h.caller = { ...ADMIN };
    expect((await (await list()).json()).seat).toBe('admin');
    h.caller = { ...COACH, athleteId: null, isSuperUser: true };
    expect((await list()).status, 'the super user').toBe(200);
    h.caller = { ...OTHER };
    expect((await list()).status).toBe(403);
    expect((await approve(ID_OK)).status).toBe(403);
    expect((await hold(ID_OK)).status).toBe(403);
    expect(h.updates).toHaveLength(0);
  });

  it('leading a non-youth group does not make a coach the youth coach; a youth group stops being one when its youth leave', async () => {
    h.tables.pack_leaders = [{ pack_id: 'group-adults', athlete_id: 'coach-1' }];
    expect((await list()).status).toBe(403);
    h.tables.pack_leaders = [{ pack_id: YG, athlete_id: 'coach-1' }];
    h.tables.athletes = [{ id: YOUTH_1, group_id: YG, status: 'removed' }];
    expect((await list()).status).toBe(403);
  });

  it('youthCoachSeat fails closed on a failed read (an admin still passes)', async () => {
    const { youthCoachSeat } = await import('@/lib/youth/coach-role');
    h.youth = { ids: new Set(), failed: true };
    expect(await youthCoachSeat(fakeDb() as never, COACH)).toBeNull();
    expect(await youthCoachSeat(fakeDb() as never, ADMIN)).toBe('admin');
  });
});
