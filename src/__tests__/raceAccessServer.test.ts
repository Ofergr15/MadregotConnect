import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';

const coachIdsOf = vi.fn();
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: (...a: unknown[]) => coachIdsOf(...a) }));

import { resolveRaceSeat } from '@/lib/packs/race-access-server';

const caller = (over: Partial<VerifiedCaller> = {}) =>
  ({ athleteId: 'me', isStaff: false, isSuperUser: false, role: 'runner', roles: [], ...over }) as unknown as VerifiedCaller;

/** A db whose `athletes` read resolves to `row` (null = no such athlete). */
function dbWith(row: { academy_coach_id: string | null } | null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row });
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { db: { from } as never, from, eq };
}

beforeEach(() => coachIdsOf.mockReset());

describe('resolveRaceSeat', () => {
  it('refuses a runner naming someone else, without touching the db', async () => {
    const { db, from } = dbWith({ academy_coach_id: null });
    expect(await resolveRaceSeat(db, caller(), 'other')).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it('gives a runner their own seat without a db read', async () => {
    const { db, from } = dbWith(null);
    expect(await resolveRaceSeat(db, caller(), 'me')).toBe('self');
    expect(from).not.toHaveBeenCalled();
  });

  it('gives the manager seat to an admin or the super user for anyone', async () => {
    const { db, from } = dbWith(null);
    expect(await resolveRaceSeat(db, caller({ isStaff: true, role: 'admin' }), 'x')).toBe('manager');
    expect(await resolveRaceSeat(db, caller({ isSuperUser: true }), 'x')).toBe('manager');
    expect(from).not.toHaveBeenCalled();
  });

  it('gives the coach seat to a coach of that athlete', async () => {
    coachIdsOf.mockResolvedValue(['me', 'c2']);
    const { db, eq } = dbWith({ academy_coach_id: 'me' });
    expect(await resolveRaceSeat(db, caller({ isStaff: true, role: 'coach' }), 'trainee')).toBe('coach');
    expect(eq).toHaveBeenCalledWith('id', 'trainee');
    expect(coachIdsOf).toHaveBeenCalledWith(expect.anything(), 'trainee', 'me', { orThrow: true, unless: 'me' });
  });

  it('refuses a coach who is not one of the athlete\'s coaches', async () => {
    coachIdsOf.mockResolvedValue(['someone-else']);
    const { db } = dbWith({ academy_coach_id: 'someone-else' });
    expect(await resolveRaceSeat(db, caller({ isStaff: true, role: 'coach' }), 'trainee')).toBeNull();
  });

  it('refuses when the athlete row does not exist', async () => {
    const { db } = dbWith(null);
    expect(await resolveRaceSeat(db, caller({ isStaff: true, role: 'coach' }), 'ghost')).toBeNull();
    expect(coachIdsOf).not.toHaveBeenCalled();
  });

  it('passes a null legacy coach through as null', async () => {
    coachIdsOf.mockResolvedValue([]);
    const { db } = dbWith({ academy_coach_id: null });
    await resolveRaceSeat(db, caller({ isStaff: true, role: 'coach' }), 't');
    expect(coachIdsOf).toHaveBeenCalledWith(expect.anything(), 't', null, { orThrow: true, unless: 'me' });
  });
});
