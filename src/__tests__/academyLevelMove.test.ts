// Item 157: a trainee's academy level changed from the page of the people by level (PUT /api/academy/trainee-setup with `fromBandId`). The real
// route and the real pairing over a database in memory. Made-up people.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

let fails: (q: QueryLog) => boolean = () => false;
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'coach_id', 'name', 'is_academy', 'status', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'academy_intake'],
    academy_bands: ['id', 'name', 'active', 'pace_profile'], academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_tests: ['id', 'athlete_id', 'protocol'], workout_deliveries: ['athlete_id'], weekly_plans: ['id', 'athlete_id'],
  },
  fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null),
});
const push = vi.hoisted(() => vi.fn());
let caller: Record<string, unknown>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: push, notifyAthletes: push, sendPushDetailed: push, sendPushLocalized: push }));

const { PUT } = await import('@/app/api/academy/trainee-setup/route');
const put = async (body: object) => { const r = await PUT(new Request('http://x/api/academy/trainee-setup', { method: 'PUT', body: JSON.stringify(body) })); return { status: r.status, ...(await r.json()) }; };
const me = () => db.tables.athletes[0];
const staff = (id: string, role: string) => ({ athleteId: id, isStaff: true, isSuperUser: false, role, roles: [role] });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  push.mockClear(); fails = () => false; db.log.length = 0;
  const person = (id: string, o: object = {}) => ({ id, coach_id: COACH_ID, name: id, is_academy: true, status: 'active', academy_coach_id: 'coach', academy_band_id: 'b4', academy_pace_offset_sec: 15, academy_intake: { focus: 'x' }, ...o });
  Object.assign(db.tables, { athletes: [person('t'), person('mate')], academy_bands: [{ id: 'b4', name: 'דבוקה 4', active: true }, { id: 'b5', name: 'דבוקה 5', active: true }, { id: 'old', name: 'דבוקה 9', active: false }], academy_trainee_coaches: [], academy_tests: [] });
  caller = staff('coach', 'academy_coach');
});

describe('a level from the page of the people by level', () => {
  it.each([['their own coach', 'coach', 'academy_coach'], ['a manager', 'boss', 'academy_manager']])('%s: moved, taken out, put back; only the level changes and nobody is notified', async (_n, id, role) => {
    caller = staff(id, role); const before = { ...me() };
    expect(await put({ athleteId: 't', bandId: 'b5', fromBandId: 'b4' })).toEqual({ status: 200, ok: true, bandId: 'b5' });
    expect(me()).toEqual({ ...before, academy_band_id: 'b5' });
    expect((await put({ athleteId: 't', bandId: null, fromBandId: 'b5' })).status).toBe(200); expect(me().academy_band_id).toBeNull();
    expect((await put({ athleteId: 't', bandId: 'b4', fromBandId: null })).status).toBe(200); expect(me()).toEqual(before);
    expect(db.tables.athletes[1].academy_band_id).toBe('b4');
    expect(db.log.filter((q) => q.op !== 'select').map((q) => q.table)).toEqual(['athletes', 'athletes', 'athletes']);
    expect(push).not.toHaveBeenCalled();
  });
  it('another coach, a runner and the trainee: refused, nothing written', async () => {
    for (const c of [staff('other', 'academy_coach'), { ...staff('mate', 'runner'), isStaff: false }, { ...staff('t', 'runner'), isStaff: false }]) {
      caller = c; expect((await put({ athleteId: 't', bandId: 'b5', fromBandId: 'b4' })).status).toBe(403);
    }
    expect(me().academy_band_id).toBe('b4');
  });
  it('somebody else changed it since: 409 with the level now, also for an undo; the same press twice is saved', async () => {
    me().academy_band_id = 'b5';
    expect(await put({ athleteId: 't', bandId: null, fromBandId: 'b4' })).toMatchObject({ status: 409, code: 'level_changed', bandId: 'b5' });
    expect(await put({ athleteId: 't', bandId: 'b4', fromBandId: null })).toMatchObject({ status: 409, code: 'level_changed' });
    expect(me().academy_band_id).toBe('b5');
    expect(await put({ athleteId: 't', bandId: 'b5', fromBandId: 'b4' })).toMatchObject({ status: 200, bandId: 'b5' });
  });
  it('left the academy meanwhile, a level that is closed, a wrong body: nothing written', async () => {
    expect((await put({ athleteId: 't', bandId: 'old', fromBandId: 'b4' })).status).toBe(400);
    for (const extra of [{ fromBandId: 4 }, { fromBandId: '' }, { fromBandId: 'b4', coachingType: null }, { fromBandId: 'b4', baseline: null }]) expect((await put({ athleteId: 't', bandId: 'b5', ...extra })).status).toBe(400);
    expect((await put({ athleteId: 't', fromBandId: 'b4' })).status).toBe(400);
    me().is_academy = false; caller = staff('boss', 'academy_manager');
    expect(await put({ athleteId: 't', bandId: 'b5', fromBandId: 'b4' })).toMatchObject({ status: 409, code: 'not_in_academy' });
    expect(me()).toMatchObject({ academy_band_id: 'b4', academy_intake: { focus: 'x' } });
  });
  it('out of a level that is no longer active: moved and cleared; back into it is refused and says why', async () => {
    me().academy_band_id = 'old';
    expect(await put({ athleteId: 't', bandId: 'b5', fromBandId: null })).toMatchObject({ status: 409, code: 'level_changed', bandId: 'old' });
    expect((await put({ athleteId: 't', bandId: 'b5', fromBandId: 'old' })).status).toBe(200); expect(me().academy_band_id).toBe('b5');
    expect(await put({ athleteId: 't', bandId: 'old', fromBandId: 'b5' })).toMatchObject({ status: 400, code: 'level_inactive' }); expect(me().academy_band_id).toBe('b5');
    me().academy_band_id = 'old'; expect((await put({ athleteId: 't', bandId: null, fromBandId: 'old' })).status).toBe(200); expect(me().academy_band_id).toBeNull();
    fails = (q) => q.table === 'academy_bands';
    expect((await put({ athleteId: 't', bandId: 'b5', fromBandId: null })).status).toBe(503); expect(me().academy_band_id).toBeNull();
  });
  it('not written: 500, never "saved"', async () => {
    fails = (q) => q.table === 'athletes' && q.op === 'update';
    expect((await put({ athleteId: 't', bandId: 'b5', fromBandId: 'b4' })).status).toBe(500); expect(me().academy_band_id).toBe('b4');
  });
  it('without `fromBandId` the setup form saves as before, whatever the level was', async () => {
    me().academy_band_id = 'b5'; expect(await put({ athleteId: 't', bandId: null })).toEqual({ status: 200, ok: true }); expect(me().academy_band_id).toBeNull();
  });
  it('the switch is off', () => { expect(FEATURES.academy_level_people.defaultEnabled).toBe(false); });
});
