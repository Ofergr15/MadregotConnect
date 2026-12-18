import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { APPROVAL_KEY, type ApprovalStore } from '@/lib/notifications/approval';

/**
 * lib/notifications/approval-server: the DB half of the pre-workout approvals (app_settings row
 * `notif_approvals`) and the quality-day lookup it shares with the 07:30 quality push. Reads and
 * writes run against the in-memory Supabase builder; the error paths use a small chainable stub.
 * loadQualityWorkout is mocked at the module boundary: qualityOf must delegate to it unchanged.
 */

const loadQualityWorkout = vi.fn();
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: (...a: unknown[]) => loadQualityWorkout(...a) }));

const { loadApprovals, saveApprovals, qualityOf } = await import('@/lib/notifications/approval-server');

const settingsDb = () => createMemoryDb({ schema: { app_settings: ['key', 'value', 'updated_at'] } });

/** A client whose every terminal call answers `result` (or throws `boom`), recording the calls. */
function stubDb(result: { data?: unknown; error?: unknown }, boom?: Error) {
  const calls: { method: string; args: unknown[] }[] = [];
  const chain: any = {};
  for (const m of ['select', 'eq']) chain[m] = (...args: unknown[]) => { calls.push({ method: m, args }); return chain; };
  chain.maybeSingle = (...args: unknown[]) => { calls.push({ method: 'maybeSingle', args }); if (boom) return Promise.reject(boom); return Promise.resolve({ data: null, error: null, ...result }); };
  chain.upsert = (...args: unknown[]) => { calls.push({ method: 'upsert', args }); if (boom) return Promise.reject(boom); return Promise.resolve({ data: null, error: null, ...result }); };
  const client: any = { from: (t: string) => { calls.push({ method: 'from', args: [t] }); return chain; } };
  return { client, calls };
}

beforeEach(() => { loadQualityWorkout.mockReset(); });

describe('loadApprovals', () => {
  it('defaults to quality mode with no decisions when there is no row', async () => {
    const db = settingsDb();
    expect(await loadApprovals(db.client)).toEqual({ mode: 'quality', days: {} });
    expect(db.log).toHaveLength(1);
    expect(db.log[0]).toMatchObject({ table: 'app_settings', op: 'select', columns: 'value' });
    expect(db.log[0].filters.join(' ')).toContain(APPROVAL_KEY);
  });

  it('reads and parses the stored row', async () => {
    const db = settingsDb();
    const stored: ApprovalStore = { mode: 'team', days: { '2026-12-20': { status: 'approved', by: 'Ofer', at: '2026-12-19T18:00:00.000Z' } } };
    db.tables.app_settings.push({ key: APPROVAL_KEY, value: JSON.stringify(stored) });
    expect(await loadApprovals(db.client)).toEqual(stored);
  });

  it('ignores other app_settings keys', async () => {
    const db = settingsDb();
    db.tables.app_settings.push({ key: 'something_else', value: JSON.stringify({ mode: 'off', days: {} }) });
    expect(await loadApprovals(db.client)).toEqual({ mode: 'quality', days: {} });
  });

  it('drops malformed days and an unknown mode', async () => {
    const db = settingsDb();
    db.tables.app_settings.push({
      key: APPROVAL_KEY,
      value: JSON.stringify({
        mode: 'everything',
        days: {
          '2026-12-20': { status: 'skipped', by: 'A', at: 'T' },
          '20-12-2026': { status: 'approved', by: 'B', at: 'T' },
          '2026-12-21': { status: 'maybe', by: 'C', at: 'T' },
          '2026-12-22': null,
        },
      }),
    });
    expect(await loadApprovals(db.client)).toEqual({ mode: 'quality', days: { '2026-12-20': { status: 'skipped', by: 'A', at: 'T' } } });
  });

  it('falls back to the default on a value that is not JSON', async () => {
    const db = settingsDb();
    db.tables.app_settings.push({ key: APPROVAL_KEY, value: '{not json' });
    expect(await loadApprovals(db.client)).toEqual({ mode: 'quality', days: {} });
  });

  it('falls back to the default on a null value', async () => {
    const { client } = stubDb({ data: { value: null } });
    expect(await loadApprovals(client)).toEqual({ mode: 'quality', days: {} });
  });

  it('throws the read error instead of answering the default', async () => {
    const error = { code: 'XX000', message: 'read failed' };
    const { client } = stubDb({ error });
    await expect(loadApprovals(client)).rejects.toBe(error);
  });

  it('throws when the table is missing', async () => {
    const db = createMemoryDb({ schema: {} });
    await expect(loadApprovals(db.client)).rejects.toMatchObject({ code: 'PGRST205' });
  });

  it('lets a rejected query propagate', async () => {
    const boom = new Error('network');
    const { client } = stubDb({}, boom);
    await expect(loadApprovals(client)).rejects.toBe(boom);
  });
});

describe('saveApprovals', () => {
  it('writes the store as JSON under the approvals key, upserting on key', async () => {
    const { client, calls } = stubDb({});
    const store: ApprovalStore = { mode: 'off', days: {} };
    const before = Date.now();
    await saveApprovals(client, store);
    const up = calls.find((c) => c.method === 'upsert')!;
    const [row, opts] = up.args as [Record<string, string>, unknown];
    expect(calls[0]).toEqual({ method: 'from', args: ['app_settings'] });
    expect(opts).toEqual({ onConflict: 'key' });
    expect(row.key).toBe(APPROVAL_KEY);
    expect(JSON.parse(row.value)).toEqual(store);
    const at = Date.parse(row.updated_at);
    expect(new Date(at).toISOString()).toBe(row.updated_at);
    expect(at).toBeGreaterThanOrEqual(before - 1);
    expect(at).toBeLessThanOrEqual(Date.now() + 1);
  });

  it('round-trips through loadApprovals', async () => {
    const db = settingsDb();
    const store: ApprovalStore = { mode: 'team', days: { '2026-12-24': { status: 'skipped', by: 'coach@example.com', at: '2026-12-23T18:05:00.000Z' } } };
    await saveApprovals(db.client, store);
    expect(await loadApprovals(db.client)).toEqual(store);
  });

  it('overwrites the existing row instead of adding a second one', async () => {
    const db = settingsDb();
    await saveApprovals(db.client, { mode: 'team', days: {} });
    await saveApprovals(db.client, { mode: 'off', days: {} });
    expect(db.tables.app_settings).toHaveLength(1);
    expect(await loadApprovals(db.client)).toEqual({ mode: 'off', days: {} });
  });

  it('throws the write error', async () => {
    const error = { code: '42501', message: 'permission denied' };
    const { client } = stubDb({ error });
    await expect(saveApprovals(client, { mode: 'quality', days: {} })).rejects.toBe(error);
  });

  it('lets a rejected upsert propagate', async () => {
    const boom = new Error('network');
    const { client } = stubDb({}, boom);
    await expect(saveApprovals(client, { mode: 'quality', days: {} })).rejects.toBe(boom);
  });
});

describe('qualityOf', () => {
  it('asks loadQualityWorkout for that date with the same client and returns its answer', async () => {
    const session = { name: 'Intervals 6x800', type: 'intervals' };
    loadQualityWorkout.mockResolvedValueOnce(session);
    const client = { tag: 'db' } as any;
    expect(await qualityOf(client, '2026-12-22')).toBe(session);
    expect(loadQualityWorkout).toHaveBeenCalledTimes(1);
    expect(loadQualityWorkout).toHaveBeenCalledWith(client, '2026-12-22');
  });

  it('answers null on a day that is not a quality day', async () => {
    loadQualityWorkout.mockResolvedValueOnce(null);
    expect(await qualityOf({} as any, '2026-12-23')).toBeNull();
  });

  it('lets a failed lookup propagate', async () => {
    const boom = new Error('plan read failed');
    loadQualityWorkout.mockRejectedValueOnce(boom);
    await expect(qualityOf({} as any, '2026-12-22')).rejects.toBe(boom);
  });
});
