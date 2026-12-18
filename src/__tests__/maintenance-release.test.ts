import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * releaseFromMaintenance on its own: what it reads, what it writes, what it answers.
 * The approve route around it is covered by approveReleasesMaintenance.test.ts.
 * The maintenance cache and the blocking rule are the real ones, so "released" is
 * checked against the gate that actually lets people in.
 */

type Row = { key: string; value: string | null; updated_at?: string };

let rows: Row[] | null;
let readError: { message: string } | null;
let writeError: { message: string } | null;
let upserts: Array<{ rows: Row[]; options: unknown }>;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      if (table !== 'app_settings') throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          in: async (_column: string, keys: string[]) =>
            readError
              ? { data: null, error: readError }
              : { data: rows && rows.filter((r) => keys.includes(r.key)), error: null },
        }),
        upsert: async (written: Row[], options: unknown) => {
          upserts.push({ rows: written, options });
          if (writeError) return { error: writeError };
          for (const row of written) rows = [...(rows || []).filter((r) => r.key !== row.key), row];
          return { error: null };
        },
      };
    },
  }),
}));

const { releaseFromMaintenance } = await import('@/lib/maintenance-release');
const { clearMaintenanceCache, maintenanceBlocks, readMaintenance } = await import('@/lib/maintenance');

const NOW = new Date('2026-01-15T10:00:00.000Z');

function settings(mode: string, allow?: string | null) {
  rows = [{ key: 'maintenance_mode', value: mode }];
  if (allow !== undefined) rows.push({ key: 'maintenance_allow', value: allow });
}

const written = () => upserts[0].rows[0].value;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  settings('on', 'admin-1,coach@example.com');
  readError = null;
  writeError = null;
  upserts = [];
  clearMaintenanceCache();
});

afterEach(() => {
  clearMaintenanceCache();
  vi.useRealTimers();
});

describe('releaseFromMaintenance while a window is open', () => {
  it('appends the id and the real address after everyone already exempt', async () => {
    const result = await releaseFromMaintenance({ id: 'runner-1', email: 'runner@example.com' });

    expect(result).toEqual({ on: true, released: true });
    expect(upserts).toEqual([
      {
        rows: [
          {
            key: 'maintenance_allow',
            value: 'admin-1,coach@example.com,runner-1,runner@example.com',
            updated_at: NOW.toISOString(),
          },
        ],
        options: { onConflict: 'key' },
      },
    ]);
  });

  it('lets the person in at once, past the cached gate answer', async () => {
    const who = { athleteId: 'runner-1' };
    expect(maintenanceBlocks(who, await readMaintenance())).toBe(true);

    await releaseFromMaintenance({ id: 'runner-1' });

    expect(maintenanceBlocks(who, await readMaintenance())).toBe(false);
    expect(maintenanceBlocks({ athleteId: 'runner-2' }, await readMaintenance())).toBe(true);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['the synthetic Strava address', 'strava_100@strava.madregot.local'],
    ['the synthetic address in capitals', 'STRAVA_100@STRAVA.MADREGOT.LOCAL '],
  ])('writes only the id when the email is %s', async (_label, email) => {
    expect(await releaseFromMaintenance({ id: 'runner-1', email })).toEqual({ on: true, released: true });
    expect(written()).toBe('admin-1,coach@example.com,runner-1');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['only separators', ' , ,'],
  ])('starts a clean list when the stored one is %s', async (_label, allow) => {
    settings('on', allow);
    await releaseFromMaintenance({ id: 'runner-1', email: 'runner@example.com' });
    expect(written()).toBe('runner-1,runner@example.com');
  });

  it('normalises case and spaces on both sides', async () => {
    settings('on', ' Admin-1 ,, COACH@example.com ');
    await releaseFromMaintenance({ id: 'Runner-1', email: ' Runner@Example.com ' });
    expect(written()).toBe('admin-1,coach@example.com,runner-1,runner@example.com');
  });

  it('adds only the handle that is missing', async () => {
    settings('on', 'runner-1,admin-1');
    expect(await releaseFromMaintenance({ id: 'runner-1', email: 'runner@example.com' })).toEqual({
      on: true,
      released: true,
    });
    expect(written()).toBe('runner-1,admin-1,runner@example.com');
  });

  it('matches whole entries, so a longer id does not count as this one', async () => {
    settings('on', 'runner-10');
    await releaseFromMaintenance({ id: 'runner-1' });
    expect(written()).toBe('runner-10,runner-1');
  });

  it('writes nothing when the person is already exempt', async () => {
    settings('on', 'RUNNER-1, runner@example.com');
    expect(await releaseFromMaintenance({ id: 'runner-1', email: 'Runner@example.com' })).toEqual({
      on: true,
      released: false,
    });
    expect(upserts).toEqual([]);
  });

  it('is idempotent and keeps earlier releases', async () => {
    await releaseFromMaintenance({ id: 'runner-1' });
    await releaseFromMaintenance({ id: 'runner-2' });
    expect(await releaseFromMaintenance({ id: 'runner-1' })).toEqual({ on: true, released: false });
    expect(upserts).toHaveLength(2);
    expect(upserts[1].rows[0].value).toBe('admin-1,coach@example.com,runner-1,runner-2');
  });
});

describe('releaseFromMaintenance while the club is open', () => {
  it.each<[string, Row[] | null]>([
    ['off', [{ key: 'maintenance_mode', value: 'off' }, { key: 'maintenance_allow', value: 'admin-1' }]],
    ['an unknown value', [{ key: 'maintenance_mode', value: 'true' }]],
    ['never set', []],
    ['not returned at all', null],
  ])('pre-authorises nobody when the mode is %s', async (_label, stored) => {
    rows = stored;
    expect(await releaseFromMaintenance({ id: 'runner-1' })).toEqual({ on: false, released: false });
    expect(upserts).toEqual([]);
  });
});

describe('releaseFromMaintenance when the database fails', () => {
  it('throws on a failed read instead of answering "no window", and writes nothing', async () => {
    readError = { message: 'read failed' };
    await expect(releaseFromMaintenance({ id: 'runner-1' })).rejects.toEqual(readError);
    expect(upserts).toEqual([]);
  });

  it('throws on a failed write, and the person stays blocked', async () => {
    writeError = { message: 'write failed' };
    await expect(releaseFromMaintenance({ id: 'runner-1' })).rejects.toEqual(writeError);
    expect(maintenanceBlocks({ athleteId: 'runner-1' }, await readMaintenance())).toBe(true);
  });
});
