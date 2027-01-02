import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { staffLevelOf, withPlace } from '@/lib/academy/place';

// A request for the club that staff put in the academy: no club pack, one acceptance, and everything back when it fails.
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const accept = vi.hoisted(() => vi.fn());
vi.mock('@/lib/academy/admit-server', () => ({ acceptAction: accept }));
vi.mock('@/lib/auth/apple-signup', () => ({ carryAppleSubToAthlete: async () => 'none' }));
vi.mock('@/lib/academy/u21', () => ({ u21Among: async () => new Set() }));
vi.mock('@/lib/auth/row-powers', () => ({ rowGivesMore: async () => false }));
const { academyPlaces, requestToAcademy } = await import('@/lib/academy/from-request');

const MAIL = 'dana@example.test';
const caller = { athleteId: 'boss', email: 'boss@example.test', isSuperUser: true } as unknown as VerifiedCaller;
const go = async (more: object = {}) => {
  const r = await requestToAcademy({ id: 'r1', coachIds: ['c1'], bandId: 'b5', shownEmail: MAIL, ...more }, caller);
  return { status: r.status, ...(await r.json() as Record<string, unknown>) } as Record<string, unknown>;
};
const athlete = (row: object) => db.tables.athletes.push({ coach_id: COACH_ID, extra_roles: null, approved: null, status: 'invited', invite_token: null, is_academy: false, onboarding_status: null, group_id: null, academy_band_id: null, gender: null, phone: null, ...row });
const her = () => db.tables.athletes.find((a) => a.email === MAIL);

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      signup_requests: ['id', 'email', 'group_id', 'status', 'athlete_id', 'full_name', 'phone', 'intake', 'invite_token', 'approved_at', 'approved_by', 'status_grant_used_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'status', 'role', 'extra_roles', 'approved', 'invite_token', 'is_academy', 'onboarding_status', 'group_id', 'academy_band_id', 'gender'],
      academy_bands: ['id', 'name', 'band_number', 'active', 'goal', 'pace_profile'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'athlete_id', 'accepted_at', 'archived_at', 'archived_reason', 'intake', 'updated_at'],
    },
    unique: { athletes: [['email']] },
  });
  db.tables.signup_requests.push({ id: 'r1', email: MAIL, status: 'pending', group_id: 'g2', athlete_id: null, full_name: 'Dana Levi', phone: '050-0000000', intake: null, invite_token: null });
  db.tables.academy_bands.push({ id: 'b5', name: 'Level 5', band_number: 5, active: true, goal: 'from the form', pace_profile: { description: 'sub 3' } }, { id: 'b10', name: 'Morning', band_number: 10, active: true });
  athlete({ id: 'c1', name: 'Coach', email: 'coach@example.test', role: 'academy_coach', approved: true, status: 'active' });
  accept.mockReset();
  accept.mockImplementation(async () => Response.json({ ok: true, coachName: 'Coach', paired: true, email: { ok: true } }));
});

describe('a club request into the academy', () => {
  it('the packs to choose from say what each is for: the line staff wrote, else the form\'s, else nothing', async () => {
    expect((await academyPlaces()).packs).toEqual([{ id: 'b5', n: 5, name: 'Level 5', purpose: 'sub 3' }, { id: 'b10', n: 10, name: 'Morning', purpose: null }]);
  });
  it('asked for pack 2, goes to level 5: an academy account with no club pack, and the request is closed', async () => {
    expect(await go()).toMatchObject({ status: 'approved', coachName: 'Coach', packName: 'Level 5', emailed: true });
    expect(her()).toMatchObject({ is_academy: true, group_id: null, academy_band_id: 'b5', name: 'Dana Levi' });
    expect(db.tables.signup_requests[0]).toMatchObject({ status: 'approved', athlete_id: her()!.id });
    const card = db.tables.academy_candidates[0];
    expect(card).toMatchObject({ source: 'club', athlete_id: her()!.id });
    expect(staffLevelOf(card.intake)).toBe(5);
    expect(accept.mock.calls[0][0]).toBe(card.id);
    expect(accept.mock.calls[0][2]).toMatchObject({ coachIds: ['c1'], confirmedEmail: MAIL });
  });
  it('a pack that staff opened is not one of the form\'s levels, and the trainee is in it', async () => {
    await go({ bandId: 'b10' });
    expect(her()!.academy_band_id).toBe('b10');
    expect(staffLevelOf(db.tables.academy_candidates[0].intake)).toBeNull();
  });
  it('two at once: one acceptance', async () => {
    const both = await Promise.all([go(), go()]);
    expect(both.filter((b) => b.alreadyHandled === 'approved')).toHaveLength(1);
    expect(accept).toHaveBeenCalledTimes(1);
  });
  it.each([['refused', async () => Response.json({ error: 'x' }, { status: 409 })], ['thrown', async () => { throw new Error('down'); }]])(
    'the acceptance was %s: nothing is left behind, and the request waits again', async (_n, how) => {
      accept.mockImplementation(how as never);
      await go().catch(() => null);
      expect(her()).toBeUndefined();
      expect(db.tables.academy_candidates).toHaveLength(0);
      expect(db.tables.signup_requests[0]).toMatchObject({ status: 'pending', athlete_id: null, invite_token: null, approved_at: null });
    });
  it('a waiting account is used, and comes back as it was when the acceptance fails', async () => {
    athlete({ id: 'd1', name: 'Dana', email: MAIL, role: 'runner', group_id: 'g1', approved: false });
    accept.mockImplementation(async () => Response.json({ error: 'x' }, { status: 409 }));
    await go();
    expect(her()).toMatchObject({ id: 'd1', role: 'runner', group_id: 'g1', is_academy: false, academy_band_id: null });
    accept.mockImplementation(async () => Response.json({ ok: true }));
    await go();
    expect(her()).toMatchObject({ id: 'd1', role: 'academy_user', group_id: null, is_academy: true, academy_band_id: 'b5' });
  });
  it('refuses, and writes nothing: no coach, a pack that is not there, a changed address, a member, somebody removed', async () => {
    expect(await go({ coachIds: [] })).toMatchObject({ status: 400, code: 'coach_required' });
    expect(await go({ coachIds: ['boss'] })).toMatchObject({ status: 400, code: 'coach_invalid' });
    expect(await go({ bandId: 'g2' })).toMatchObject({ status: 400, code: 'pack_invalid' });
    expect(await go({ shownEmail: 'old@example.test' })).toMatchObject({ status: 409, code: 'request-changed' });
    athlete({ id: 'd1', email: MAIL, role: 'runner', approved: true, status: 'active' });
    expect(await go()).toMatchObject({ status: 409, code: 'has_account' });
    her()!.status = 'removed';
    expect(await go()).toMatchObject({ status: 409, code: 'removed' });
    expect(accept).not.toHaveBeenCalled();
    expect(db.tables.signup_requests[0].status).toBe('pending');
  });
});

it('the level on the card is staff\'s only when staff chose it', () => {
  const who = { at: 'x', by: null };
  expect(staffLevelOf({ group: withPlace(null, { level: 4 }, who).group })).toBeNull();
  expect(staffLevelOf(withPlace({ group: 'else' }, { level: 7 }, who))).toBe(7);
  expect(staffLevelOf(withPlace(null, { level: null }, who))).toBeNull();
});
