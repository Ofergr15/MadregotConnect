import { describe, it, expect, vi, beforeEach } from 'vitest';

const srv = vi.hoisted(() => ({
  paceBandOn: vi.fn(),
  effectiveBand: vi.fn(),
  readBandLayers: vi.fn(),
  writeBandLayer: vi.fn(),
  packLeaderIds: vi.fn(),
  coachIdsOf: vi.fn(),
}));
vi.mock('@/lib/pace-band/server', () => ({
  paceBandOn: srv.paceBandOn,
  effectiveBand: srv.effectiveBand,
  readBandLayers: srv.readBandLayers,
  writeBandLayer: srv.writeBandLayer,
}));
vi.mock('@/lib/packs/server', () => ({ packLeaderIds: srv.packLeaderIds }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: srv.coachIdsOf }));

import { getEffectiveBand, clubBand, packBand, traineeBand } from '@/lib/pace-band/routes';

const ID = '11111111-1111-4111-8111-111111111111';
const PACK = '22222222-2222-4222-8222-222222222222';

// A db whose every maybeSingle answers `row` — enough for the athlete / group lookups.
const dbWith = (row: unknown) => {
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.maybeSingle = async () => ({ data: row });
  return { from: () => chain } as never;
};

const caller = (over: Record<string, unknown> = {}) => ({
  email: 'x@example.test', isSuperUser: false, canApprove: false, isStaff: false,
  athleteId: ID, role: 'runner', isCoreRunner: false, ...over,
}) as never;

const json = async (r: Response) => ({ status: r.status, body: await r.json() });

beforeEach(() => {
  Object.values(srv).forEach((m) => m.mockReset());
  srv.paceBandOn.mockResolvedValue(true);
  srv.writeBandLayer.mockResolvedValue('ok');
  srv.packLeaderIds.mockResolvedValue([]);
  srv.coachIdsOf.mockResolvedValue([]);
});

describe('pace-band routes', () => {
  it('answers 404 feature_off while the flag is off, for every door', async () => {
    srv.paceBandOn.mockResolvedValue(false);
    const db = dbWith({ id: ID });
    for (const r of [
      await getEffectiveBand(db, caller(), null),
      await clubBand(db, caller({ isSuperUser: true }), 'GET'),
      await packBand(db, caller({ isStaff: true }), PACK, 'GET'),
      await traineeBand(db, caller({ isStaff: true }), ID, { secPerKm: 3 }),
    ]) {
      expect(await json(r)).toEqual({ status: 404, body: { error: 'not found', code: 'feature_off' } });
    }
  });

  it('refuses every write while viewing as someone else', async () => {
    const c = caller({ isSuperUser: true, isStaff: true, viewingAsBy: 'owner@example.test' });
    const db = dbWith({ id: ID });
    expect((await json(await clubBand(db, c, 'PUT', { secPerKm: 3 }))).body.code).toBe('view_as');
    expect((await json(await packBand(db, c, PACK, 'PUT', { secPerKm: 3 }))).body.code).toBe('view_as');
    expect((await json(await traineeBand(db, c, ID, { secPerKm: 3 }))).body.code).toBe('view_as');
    expect(srv.writeBandLayer).not.toHaveBeenCalled();
  });

  describe('GET /api/pace-band', () => {
    it('400s a missing id for a caller with no athlete row, and a malformed id', async () => {
      expect((await json(await getEffectiveBand(dbWith(null), caller({ athleteId: null }), null))).body.code).toBe('athlete_required');
      expect((await json(await getEffectiveBand(dbWith(null), caller({ isStaff: true }), 'nope'))).body.code).toBe('invalid_athlete');
    });

    it("403s a runner reading a teammate's band, before any lookup", async () => {
      const other = '33333333-3333-4333-8333-333333333333';
      const out = await json(await getEffectiveBand(dbWith({ id: other }), caller(), other));
      expect(out).toMatchObject({ status: 403, body: { code: 'forbidden' } });
      expect(srv.effectiveBand).not.toHaveBeenCalled();
    });

    it('404s an athlete outside the club', async () => {
      expect((await json(await getEffectiveBand(dbWith(null), caller(), ID))).status).toBe(404);
    });

    it("returns the caller's own band with its bounds", async () => {
      srv.effectiveBand.mockResolvedValue({
        band: { secPerKm: 5, source: 'pack' }, packId: PACK,
        layers: { trainee: null, pack: 5, club: 8 }, available: true,
      });
      const out = await json(await getEffectiveBand(dbWith({ id: ID }), caller(), null));
      expect(out.status).toBe(200);
      expect(out.body).toMatchObject({
        athleteId: ID, secPerKm: 5, source: 'pack', packId: PACK, available: true,
        defaultSecPerKm: 2, maxSecPerKm: 30,
      });
    });
  });

  describe('club band', () => {
    it('lets a coach read but not write; an admin writes', async () => {
      srv.readBandLayers.mockResolvedValue({ club: 7, packs: new Map(), trainees: new Map() });
      const db = dbWith(null);
      const coach = caller({ isStaff: true, role: 'coach' });
      expect((await json(await clubBand(db, coach, 'GET'))).body).toMatchObject({ scope: 'club', secPerKm: 7, available: true });
      expect((await json(await clubBand(db, coach, 'PUT', { secPerKm: 4 }))).body.code).toBe('admin_required');
      const admin = caller({ isStaff: true, role: 'admin', athleteId: ID });
      const out = await json(await clubBand(db, admin, 'PUT', { secPerKm: 4 }));
      expect(out).toMatchObject({ status: 200, body: { scope: 'club', secPerKm: 4 } });
      expect(srv.writeBandLayer).toHaveBeenCalledWith(db, 'club', 'club', 4, ID);
    });

    it('403s a runner reading it', async () => {
      expect((await json(await clubBand(dbWith(null), caller(), 'GET'))).body.code).toBe('staff_required');
    });

    it.each([{ secPerKm: 31 }, { secPerKm: 2.5 }, { secPerKm: -1 }, { secPerKm: '3' }, {}, null])(
      'rejects the body %j with 400 invalid_band',
      async (body) => {
        const out = await json(await clubBand(dbWith(null), caller({ isSuperUser: true }), 'PUT', body));
        expect(out).toMatchObject({ status: 400, body: { code: 'invalid_band' } });
        expect(srv.writeBandLayer).not.toHaveBeenCalled();
      },
    );

    it('null clears the layer, and 503s while migration 416 is unapplied', async () => {
      srv.writeBandLayer.mockResolvedValue('unavailable');
      const out = await json(await clubBand(dbWith(null), caller({ isSuperUser: true }), 'PUT', { secPerKm: null }));
      expect(out).toMatchObject({ status: 503, body: { code: 'unavailable' } });
      expect(srv.writeBandLayer.mock.calls[0][3]).toBeNull();
    });
  });

  describe('pack band', () => {
    it('400s a malformed pack id', async () => {
      expect((await json(await packBand(dbWith(null), caller({ isStaff: true }), 'x', 'GET'))).body.code).toBe('invalid_pack');
    });

    it("lets only that pack's leader (or staff) through", async () => {
      const db = dbWith({ id: PACK, name: 'Pack A' });
      expect((await json(await packBand(db, caller(), PACK, 'PUT', { secPerKm: 3 }))).body.code).toBe('forbidden');
      srv.packLeaderIds.mockResolvedValue([ID]);
      const out = await json(await packBand(db, caller(), PACK, 'PUT', { secPerKm: 3 }));
      expect(out).toMatchObject({ status: 200, body: { scope: 'pack', id: PACK, secPerKm: 3 } });
    });

    it('does not look up leaders for staff, and 404s an unknown pack', async () => {
      expect((await json(await packBand(dbWith(null), caller({ isStaff: true }), PACK, 'GET'))).status).toBe(404);
      expect(srv.packLeaderIds).not.toHaveBeenCalled();
    });

    it('GET returns the pack layer beside the club layer', async () => {
      srv.readBandLayers.mockImplementation(async (_db, packs: string[]) =>
        packs.length ? { club: null, packs: new Map([[PACK, 6]]), trainees: new Map() } : { club: 9, packs: new Map(), trainees: new Map() });
      const out = await json(await packBand(dbWith({ id: PACK, name: 'Pack A' }), caller({ isStaff: true }), PACK, 'GET'));
      expect(out.body).toMatchObject({ scope: 'pack', id: PACK, name: 'Pack A', secPerKm: 6, clubSecPerKm: 9 });
    });
  });

  describe('trainee band', () => {
    it('400s a malformed id and 403s a runner (even a leader) before any lookup', async () => {
      expect((await json(await traineeBand(dbWith(null), caller({ isStaff: true }), 'x', { secPerKm: 1 }))).body.code).toBe('invalid_athlete');
      expect((await json(await traineeBand(dbWith({ id: ID }), caller(), ID, { secPerKm: 1 }))).body.code).toBe('staff_required');
      expect(srv.coachIdsOf).not.toHaveBeenCalled();
    });

    it("lets an academy coach write only for their own trainee", async () => {
      const db = dbWith({ id: ID });
      const coachId = '44444444-4444-4444-8444-444444444444';
      const ac = caller({ isStaff: true, role: 'academy_coach', athleteId: coachId });
      expect((await json(await traineeBand(db, ac, ID, { secPerKm: 1 }))).body.code).toBe('not_your_trainee');
      srv.coachIdsOf.mockResolvedValue([coachId]);
      expect((await json(await traineeBand(db, ac, ID, { secPerKm: 1 }))).status).toBe(200);
    });

    it('a failed coach lookup is not "not your trainee": it fails, and nothing is saved', async () => {
      srv.coachIdsOf.mockRejectedValue(new Error('boom'));
      const ac = caller({ isStaff: true, role: 'academy_coach', athleteId: PACK });
      await expect(traineeBand(dbWith({ id: ID }), ac, ID, { secPerKm: 1 })).rejects.toThrow('boom');
      expect(srv.writeBandLayer).not.toHaveBeenCalled();
    });

    it('404s an athlete outside the club', async () => {
      expect((await json(await traineeBand(dbWith(null), caller({ isSuperUser: true }), ID, { secPerKm: 1 }))).status).toBe(404);
    });
  });
});
