import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requireDevice, deviceAuthError } from '../require-device';
import { signAccessToken } from '../device-auth';
import { resetWatchSchemaCache } from '../schema';

const NOW = Date.UTC(2026, 0, 5, 12, 0, 0);

type Row = {
  id: string;
  athlete_id: string;
  revoked_at: string | null;
  last_seen_at: string | null;
  athletes: { status: string | null } | { status: string | null }[] | null;
};

/** A chainable fake covering the schema probes, the device lookup and the last_seen update. */
function fakeDb(opts: { row?: Row | null; probeError?: boolean; lookupError?: boolean }) {
  const update = vi.fn();
  const db = {
    from(table: string) {
      if (table === 'workout_deliveries') {
        return { select: () => ({ limit: async () => ({ error: opts.probeError ? { message: 'x' } : null }) }) };
      }
      return {
        select: (cols: string) => ({
          limit: async () => ({ error: opts.probeError ? { message: 'x' } : null }),
          eq: () => ({
            maybeSingle: async () => ({
              data: opts.row ?? null,
              error: opts.lookupError ? { message: 'boom' } : null,
              cols,
            }),
          }),
        }),
        update: (patch: unknown) => {
          update(patch);
          return { eq: async () => ({ error: null }) };
        },
      };
    },
  };
  return { db: db as never, update };
}

const req = (token?: string) =>
  new Request('https://x.test/api/device/y', { headers: token ? { authorization: `Bearer ${token}` } : {} });

const goodRow = (over: Partial<Row> = {}): Row => ({
  id: 'dev-1',
  athlete_id: 'ath-1',
  revoked_at: null,
  last_seen_at: new Date(NOW - 60_000).toISOString(),
  athletes: { status: 'active' },
  ...over,
});

describe('requireDevice', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = 'k'.repeat(40);
    resetWatchSchemaCache();
  });

  const token = (athleteId = 'ath-1') => signAccessToken({ deviceId: 'dev-1', athleteId }, NOW)!.token;

  it('answers 404 while the watch schema is not applied', async () => {
    const { db } = fakeDb({ probeError: true });
    const r = await requireDevice(req(token()), { supabase: db, now: NOW });
    expect(r).toMatchObject({ ok: false, status: 404 });
  });

  it('answers 401 without a bearer', async () => {
    const { db } = fakeDb({ row: goodRow() });
    expect(await requireDevice(req(), { supabase: db, now: NOW })).toMatchObject({ ok: false, status: 401 });
  });

  it('answers 401 for an expired token', async () => {
    const { db } = fakeDb({ row: goodRow() });
    const r = await requireDevice(req(token()), { supabase: db, now: NOW + 16 * 60_000 });
    expect(r).toMatchObject({ ok: false, status: 401 });
  });

  it('accepts a valid token for an active athlete and returns both ids', async () => {
    const { db } = fakeDb({ row: goodRow() });
    const r = await requireDevice(req(token()), { supabase: db, now: NOW });
    expect(r).toMatchObject({ ok: true, device: { deviceId: 'dev-1', athleteId: 'ath-1' } });
  });

  it('accepts the embedded athlete as an array too', async () => {
    const { db } = fakeDb({ row: goodRow({ athletes: [{ status: 'active' }] }) });
    expect(await requireDevice(req(token()), { supabase: db, now: NOW })).toMatchObject({ ok: true });
  });

  it('rejects a revoked device immediately', async () => {
    const { db } = fakeDb({ row: goodRow({ revoked_at: new Date(NOW - 1000).toISOString() }) });
    expect(await requireDevice(req(token()), { supabase: db, now: NOW })).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects an unknown device', async () => {
    const { db } = fakeDb({ row: null });
    expect(await requireDevice(req(token()), { supabase: db, now: NOW })).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects a token naming a different athlete than the device row', async () => {
    const { db } = fakeDb({ row: goodRow() });
    const r = await requireDevice(req(token('someone-else')), { supabase: db, now: NOW });
    expect(r).toMatchObject({ ok: false, status: 401, error: 'Device token mismatch' });
  });

  it('answers 403 when the athlete is no longer active', async () => {
    const { db } = fakeDb({ row: goodRow({ athletes: { status: 'inactive' } }) });
    expect(await requireDevice(req(token()), { supabase: db, now: NOW })).toMatchObject({ ok: false, status: 403 });
  });

  it('answers 500 when the lookup fails', async () => {
    const { db } = fakeDb({ lookupError: true });
    expect(await requireDevice(req(token()), { supabase: db, now: NOW })).toMatchObject({ ok: false, status: 500 });
  });

  it('touches last_seen_at only when it is older than five minutes', async () => {
    const fresh = fakeDb({ row: goodRow() });
    await requireDevice(req(token()), { supabase: fresh.db, now: NOW });
    expect(fresh.update).not.toHaveBeenCalled();

    resetWatchSchemaCache();
    const stale = fakeDb({ row: goodRow({ last_seen_at: new Date(NOW - 10 * 60_000).toISOString() }) });
    await requireDevice(req(token()), { supabase: stale.db, now: NOW });
    expect(stale.update).toHaveBeenCalledWith({ last_seen_at: new Date(NOW).toISOString() });
  });

  it('deviceAuthError carries the status and message', async () => {
    const res = deviceAuthError({ status: 403, error: 'nope' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'nope' });
  });
});
