import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const rec = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>>, failFor: new Set<string>(), ledger: new Set<string>(), ledgerFails: false }));

vi.mock('@/lib/race-live/official-results-server', () => ({
  doneTag: (eventId: string, athleteId: string) => `${eventId}:${athleteId}`,
  ledgerTags: async () => {
    if (rec.ledgerFails) throw new Error('ledger read failed');
    return rec.ledger;
  },
  recordOfficialResult: async (_db: unknown, eventId: string, row: { athleteId: string; chipSec: number }, opts: Record<string, unknown>) => {
    if (rec.failFor.has(row.athleteId)) throw new Error('boom');
    rec.calls.push({ eventId, ...row, ...opts });
  },
}));

import {
  OFFICIAL_AUDIT_TABLE, applyOfficialRows, audit, loadOfficialContext, previewOutcome,
  type OfficialContext,
} from '@/lib/race-live/official-manual-server';

const EVENT = '22222222-2222-4222-8222-222222222222';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeDb(o: { race?: string; name?: string; location?: string; auditTable?: boolean } = {}) {
  const schema: Record<string, string[]> = {
    events: ['id', 'name', 'location', 'race_class', 'date'],
    race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out'],
    athletes: ['id', 'name'],
    race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source'],
  };
  if (o.auditTable) schema[OFFICIAL_AUDIT_TABLE] = ['event_id', 'kind', 'athlete_id', 'bib', 'seconds', 'previous_seconds', 'previous_source', 'changed_by', 'changed_at'];
  const db = createMemoryDb({ schema });
  db.tables.events.push({ id: EVENT, name: o.name ?? 'Valencia Marathon', location: o.location ?? 'Valencia', race_class: o.race ?? 'marathon', date: '2026-12-06' });
  db.tables.athletes.push({ id: A, name: 'Runner A' }, { id: B, name: 'Runner B' });
  db.tables.race_entries.push(
    { event_id: EVENT, athlete_id: A, bib: '101', live_opt_out: false },
    { event_id: EVENT, athlete_id: B, bib: '202', live_opt_out: true },
  );
  db.tables.race_splits.push({ event_id: EVENT, athlete_id: B, point: 'finish', elapsed_sec: 12000, source: 'manual' });
  return db;
}

async function ctxOf(db: ReturnType<typeof makeDb>) {
  const ctx = await loadOfficialContext(db.client, EVENT);
  if (!ctx.ok) throw new Error('expected ok');
  return ctx as Extract<OfficialContext, { ok: true }>;
}

beforeEach(() => {
  rec.calls.length = 0; rec.failFor.clear(); rec.ledger.clear(); rec.ledgerFails = false;
  vi.restoreAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('loadOfficialContext', () => {
  it('404s an unknown event', async () => {
    const db = makeDb();
    expect(await loadOfficialContext(db.client, 'nope')).toMatchObject({ ok: false, status: 404, code: 'not_found' });
  });

  it('409s an event that is not the Valencia marathon', async () => {
    expect(await loadOfficialContext(makeDb({ race: 'half' }).client, EVENT)).toMatchObject({ ok: false, status: 409, code: 'not_valencia_marathon' });
    expect(await loadOfficialContext(makeDb({ name: 'Tel Aviv Marathon', location: 'Tel Aviv' }).client, EVENT)).toMatchObject({ ok: false, status: 409 });
  });

  it('(the location alone still says Valencia)', async () => {
    const db = makeDb({ name: 'Marathon' });
    expect((await loadOfficialContext(db.client, EVENT)).ok).toBe(true);
  });

  it('returns entries with names and opt-out, and the stored finish per runner', async () => {
    const ctx = await ctxOf(makeDb());
    expect(ctx.event).toEqual({ id: EVENT, date: '2026-12-06' });
    expect(ctx.entries).toEqual([
      { athleteId: A, bib: '101', name: 'Runner A', optOut: false },
      { athleteId: B, bib: '202', name: 'Runner B', optOut: true },
    ]);
    expect(ctx.current.get(B)).toEqual({ seconds: 12000, source: 'manual' });
    expect(ctx.current.has(A)).toBe(false);
  });

  it('throws (never answers an empty board) when a read fails', async () => {
    const db = makeDb();
    delete (db.tables as Record<string, unknown>).race_splits;
    await expect(loadOfficialContext(db.client, EVENT)).rejects.toThrow(/race_splits/);
  });
});

describe('previewOutcome', () => {
  it('plans without writing anything', async () => {
    const ctx = await ctxOf(makeDb());
    const out = previewOutcome(EVENT, [
      { bib: '101', time: '3:30:00', line: 1 },
      { bib: '202', time: '3:20:00', line: 2 }, // already stored as manual 12000 s
      { bib: '999', time: '3:00:00', line: 3 },
    ], ctx);
    expect(out.dryRun).toBe(true);
    expect(out.summary).toEqual({ total: 3, change: 1, unchanged: 1, rejected: 1, applied: 0, failed: 0 });
    expect(out.rows.every((r) => r.applied === false && r.error === null)).toBe(true);
    expect(rec.calls).toHaveLength(0);
  });
});

describe('applyOfficialRows', () => {
  it('writes only change rows, with no staff push, and audits each', async () => {
    const db = makeDb({ auditTable: true });
    const ctx = await ctxOf(db);
    const out = await applyOfficialRows(db.client, EVENT, [
      { bib: '101', time: '3:30:00', line: 1 },
      { bib: '202', time: '3:20:00', line: 2 },
      { bib: 'x!', time: '3:00:00', line: 3 },
    ], ctx, 'staff-1');
    expect(out.dryRun).toBe(false);
    expect(out.summary).toMatchObject({ change: 1, unchanged: 1, rejected: 1, applied: 1, failed: 0 });
    expect(rec.calls).toEqual([expect.objectContaining({ athleteId: A, chipSec: 12600, notify: null, ledgerHas: false })]);
    expect(db.tables[OFFICIAL_AUDIT_TABLE]).toHaveLength(1);
    expect(db.tables[OFFICIAL_AUDIT_TABLE][0]).toMatchObject({ athlete_id: A, seconds: 12600, previous_seconds: null, changed_by: 'staff-1' });
  });

  it('passes ledgerHas when the cron already recorded that runner', async () => {
    const db = makeDb();
    rec.ledger.add(`${EVENT}:${A}`);
    await applyOfficialRows(db.client, EVENT, [{ bib: '101', time: '3:30:00', line: 1 }], await ctxOf(db), null);
    expect(rec.calls[0]).toMatchObject({ ledgerHas: true });
  });

  it('one runner failing is that row\'s error, the others still apply', async () => {
    const db = makeDb();
    const ctx = await ctxOf(db);
    rec.failFor.add(A);
    const out = await applyOfficialRows(db.client, EVENT, [
      { bib: '101', time: '3:30:00', line: 1 },
      { bib: '202', time: '3:10:00', line: 2 },
    ], ctx, null);
    expect(out.rows.map((r) => [r.applied, r.error])).toEqual([[false, 'write_failed'], [true, null]]);
    expect(out.summary).toMatchObject({ applied: 1, failed: 1 });
  });

  it('a failing ledger read does not stop the apply', async () => {
    const db = makeDb();
    rec.ledgerFails = true;
    const out = await applyOfficialRows(db.client, EVENT, [{ bib: '101', time: '3:30:00', line: 1 }], await ctxOf(db), null);
    expect(out.summary.applied).toBe(1);
  });
});

describe('audit', () => {
  it('stamps changed_at', async () => {
    const db = makeDb({ auditTable: true });
    await audit(db.client, { event_id: EVENT, kind: 'result' });
    expect(db.tables[OFFICIAL_AUDIT_TABLE][0].changed_at).toEqual(expect.any(String));
  });

  it('stays quiet when migration 399 is not applied, logs any other failure', async () => {
    const db = makeDb();
    await audit(db.client, { event_id: EVENT });
    expect(console.error).not.toHaveBeenCalled();
    const bad = makeDb({ auditTable: true });
    await audit(bad.client, { event_id: EVENT, nonexistent_column: 1 });
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});
