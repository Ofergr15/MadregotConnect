import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assignmentFor } from '@/lib/join/assignment';
import { cleanIntake } from '@/lib/join/intake';
import { hashStatusSecret } from '@/lib/onboarding/signup-status';

/**
 * Roi 12.12 item 13 — the questionnaire ends with an assignment. The pure rule, `canAttend`
 * surviving cleanIntake, and POST /api/public/signup/status adding `assignment` only while the
 * flag `signup_assignment` is on (and never failing the status answer over it).
 */
const PACKS = [
  { id: 'g1', name: 'Group A - SUB 2:30' },
  { id: 'g2', name: 'Group B - SUB 2:35' },
  { id: 'g3', name: 'Group C - SUB 2:45' },
];

describe('assignmentFor', () => {
  it('a marathon time lands in the fastest pack it is within', () => {
    expect(assignmentFor({ bestDistance: 'marathon', bestSeconds: 2 * 3600 + 29 * 60 }, PACKS)).toMatchObject({ kind: 'pack', packId: 'g1', reason: 'fits_pack' });
    expect(assignmentFor({ bestDistance: 'marathon', bestSeconds: 2 * 3600 + 40 * 60 }, PACKS)).toMatchObject({ kind: 'pack', packId: 'g3' });
  });
  it('a half is converted to its marathon equivalent (Riegel)', () => {
    const a = assignmentFor({ bestDistance: 'half', bestSeconds: 72 * 60 }, PACKS)!;
    expect(a.kind).toBe('pack');
    expect(a.marathonEqSec).toBeGreaterThan(2 * 3600 + 30 * 60);
  });
  it('slower than every pack, or no time → frontal academy', () => {
    expect(assignmentFor({ bestDistance: 'marathon', bestSeconds: 3 * 3600 + 30 * 60 }, PACKS)).toMatchObject({ kind: 'academy_frontal', reason: 'slower_than_packs' });
    expect(assignmentFor({ noRace: true }, PACKS)).toMatchObject({ kind: 'academy_frontal', reason: 'no_time', marathonEqSec: null });
  });
  it("can't come to practices → online academy, whatever the time", () => {
    expect(assignmentFor({ bestDistance: 'marathon', bestSeconds: 2 * 3600 + 20 * 60, canAttend: false }, PACKS)).toEqual({ kind: 'academy_online', reason: 'cannot_attend', marathonEqSec: null });
  });
  it('no questionnaire → null; packs without a goal never match', () => {
    expect(assignmentFor(null, PACKS)).toBeNull();
    expect(assignmentFor({ bestDistance: 'marathon', bestSeconds: 9000 }, [{ id: 'x', name: 'Group 1' }])).toMatchObject({ kind: 'academy_frontal' });
  });
  it('cleanIntake keeps canAttend only when answered', () => {
    expect(cleanIntake({ canAttend: false })).toMatchObject({ canAttend: false });
    expect(cleanIntake({})).not.toHaveProperty('canAttend');
  });
});

// ── the route ───────────────────────────────────────────────────────────────
const SECRET = 's'.repeat(40);
const ID = '11111111-2222-3333-4444-555555555555';
let flagOn = true;
let intake: unknown = { bestDistance: 'marathon', bestSeconds: 2 * 3600 + 33 * 60 };
let intakeError: unknown = null;

function builder(table: string) {
  let cols = '';
  const b: Record<string, unknown> = {};
  b.select = (c: string) => { cols = c; return b; };
  b.eq = () => b;
  b.in = () => b;
  b.is = () => b;
  b.update = () => b;
  b.maybeSingle = () => {
    if (table === 'signup_requests' && cols === 'intake') return Promise.resolve({ data: intakeError ? null : { intake }, error: intakeError });
    if (table === 'signup_requests') return Promise.resolve({ data: { id: ID, status: 'pending', created_at: 'then', status_secret_hash: hashStatusSecret(SECRET), notify_opt_in_at: null }, error: null });
    return Promise.resolve({ data: null, error: null });
  };
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: table === 'groups' ? PACKS : [], error: null }).then(ok);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({ rows: flagOn ? [{ feature: 'signup_assignment', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: false }),
  readClubEnablementRows: async () => ({ rows: [], failed: false }),
}));

let ip = 0;
const post = async () => {
  const { POST } = await import('@/app/api/public/signup/status/route');
  return POST(new Request('http://x/api/public/signup/status', {
    method: 'POST', headers: { 'x-forwarded-for': `10.0.0.${++ip}` }, body: JSON.stringify({ id: ID, secret: SECRET }),
  }));
};

describe('POST /api/public/signup/status — assignment', () => {
  beforeEach(() => { flagOn = true; intakeError = null; intake = { bestDistance: 'marathon', bestSeconds: 2 * 3600 + 33 * 60 }; });
  it('adds the assignment while the flag is on', async () => {
    const j = await (await post()).json();
    expect(j.status).toBe('pending');
    expect(j.assignment).toMatchObject({ kind: 'pack', packId: 'g2' });
  });
  it('no field while the flag is off', async () => {
    flagOn = false;
    expect(await (await post()).json()).not.toHaveProperty('assignment');
  });
  it('an unreadable intake (pre-158) drops only the field', async () => {
    intakeError = { code: '42703', message: 'column intake does not exist' };
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('assignment');
  });
});
