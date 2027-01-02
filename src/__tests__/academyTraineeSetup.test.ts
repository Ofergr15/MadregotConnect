import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACHING_TYPES, isCoachingType, setupMissing } from '@/lib/academy/trainee-setup';

/**
 * The coach's "טופס התאמה" (academy-onboarding/who-fills-what.html): coaching type and band
 * are the coach's calls; the trainee can neither read nor write them through this route.
 */
describe('what the coach still has to fill in', () => {
  it('lists coaching type, band, goal and days, in that order, until set', () => {
    expect(setupMissing({ coachingType: null, bandId: null, goalType: null, availableDays: [] })).toEqual(['coachingType', 'band', 'goal', 'days']);
    expect(setupMissing({ coachingType: COACHING_TYPES[0], bandId: 'b', goalType: 'full', availableDays: [0, 2] })).toEqual([]);
  });
  it('takes only the two coaching types the academy sells', () => {
    expect(isCoachingType(COACHING_TYPES[1])).toBe(true);
    expect(isCoachingType('משהו אחר')).toBe(false);
  });
});

const caller = vi.fn();
const coaches = vi.fn(async () => true);
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: () => caller() }));
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: () => coaches(), isAcademyManager: (c: { roles?: string[] }) => !!c.roles?.includes('academy_manager') }));
const sw = { rule: false, choice: true };
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async () => sw.rule }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'academy_track_choice' && sw.choice }));
let u21: string[] = [];
vi.mock('@/lib/academy/u21', () => ({ isU21: () => false, u21Among: async () => new Set(u21) }));
let row: Record<string, unknown> = {};
const updates: Array<Record<string, unknown>> = [];
function q(result: unknown) {
  const o: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'order', 'limit']) o[k] = () => o;
  o.in = async () => ({ data: [], error: null });
  o.maybeSingle = async () => result;
  o.update = (p: Record<string, unknown>) => { updates.push(p); return { eq: () => ({ eq: async () => ({ error: null }) }) }; };
  return o;
}
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (t: string) => (t === 'academy_bands'
      ? q({ data: { id: 'b5', active: true } })
      : q({ data: { academy_intake: { medicalHistory: 'בריא' }, ...row } })),
  }),
}));

const { GET, PUT } = await import('@/app/api/academy/trainee-setup/route');
const put = (b: unknown) => PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(b) }));

beforeEach(() => { sw.rule = false; sw.choice = true; u21 = []; row = {}; caller.mockReset(); coaches.mockReset(); coaches.mockResolvedValue(true); updates.length = 0; });

describe('PUT /api/academy/trainee-setup', () => {
  it('refuses the trainee themselves', async () => {
    caller.mockResolvedValue({ denied: null, caller: { athleteId: 'yossi' } });
    expect((await put({ athleteId: 'yossi', coachingType: COACHING_TYPES[0] })).status).toBe(403);
    expect(updates).toHaveLength(0);
  });
  it('refuses somebody who is not their coach', async () => {
    caller.mockResolvedValue({ denied: null, caller: { athleteId: 'other' } });
    coaches.mockResolvedValue(false);
    expect((await put({ athleteId: 'yossi', bandId: 'b5' })).status).toBe(403);
  });
  it('their coach sets the coaching type (into the form answers, keeping the rest) and the band', async () => {
    caller.mockResolvedValue({ denied: null, caller: { athleteId: 'coach' } });
    expect((await put({ athleteId: 'yossi', coachingType: COACHING_TYPES[0], bandId: 'b5' })).status).toBe(200);
    expect(updates[0]).toEqual({ academy_intake: { medicalHistory: 'בריא', focus: COACHING_TYPES[0] }, academy_band_id: 'b5' });
  });
  it('the pairing could not be read: our own error, and nothing is written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    caller.mockResolvedValue({ denied: null, caller: { athleteId: 'coach' } });
    coaches.mockRejectedValue(new Error('pairing not read'));
    for (const res of [await put({ athleteId: 'yossi', bandId: 'b5' }), await GET(new Request('http://x/?athleteId=yossi'))]) {
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: expect.any(String), code: 'unavailable' });
    }
    expect(updates).toHaveLength(0);
    vi.mocked(console.error).mockRestore();
  });
  it('rejects a coaching type the academy does not sell', async () => {
    caller.mockResolvedValue({ denied: null, caller: { athleteId: 'coach' } });
    expect((await put({ athleteId: 'yossi', coachingType: 'x' })).status).toBe(400);
  });
});

describe('the track beside the form\'s answer (academy_track_from_form)', () => {
  const read = async (who: object) => {
    caller.mockResolvedValue({ denied: null, caller: who });
    const res = await GET(new Request('http://x/?athleteId=yossi'));
    expect(res.status).toBe(200);
    return (await res.json()).track;
  };
  const coach = { athleteId: 'coach', roles: ['academy_coach'] }, manager = { athleteId: 'boss', roles: ['academy_manager'] };
  beforeEach(() => { row = { id: 'card', is_academy: true, academy_track: 'online' }; });
  it('off: not in the answer', async () => { expect(await read(manager)).toBeUndefined(); });
  it('the coach sees it; only the manager may set it, not while viewing as somebody and not with the choice closed', async () => {
    sw.rule = true;
    expect(await read(coach)).toEqual({ value: 'online', canSet: false });
    expect(await read(manager)).toEqual({ value: 'online', canSet: true });
    expect(await read({ ...manager, viewingAsBy: 'x' })).toEqual({ value: 'online', canSet: false });
    sw.choice = false;
    expect(await read(manager)).toEqual({ value: 'online', canSet: false });
    row.academy_track = null;
    expect(await read(manager)).toEqual({ value: null, canSet: false });
    // That nobody chose is not said to a coach.
    expect(await read(coach)).toBeUndefined();
  });
  it('nothing for under 21 and outside the academy', async () => {
    sw.rule = true; u21 = ['yossi'];
    expect(await read(manager)).toBeUndefined();
    u21 = []; row.is_academy = false;
    expect(await read(manager)).toBeUndefined();
  });
});
