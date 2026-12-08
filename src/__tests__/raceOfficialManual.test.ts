import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Race day, staff: official chip times pasted by hand + the gun time (round 17, native "תוצאות רשמיות").
 *   POST /api/race-live/[eventId]/official-results { rows, dryRun }
 *   GET/PUT /api/race-live/[eventId]/start { raceStartAt }
 * The real handlers against an in-memory DB (fixtures only), the plan rules, the iOS contract, and that the
 * manual apply writes the SAME rows the cron job writes (recordOfficialResult is the one write path).
 */
vi.mock('@/lib/push', () => ({
  subscriptionsForAthletes: async () => [],
  sendPushLocalized: async () => ({ sent: 0, byAthlete: {} }),
  persistNotifications: async () => {},
}));

const requireStaffCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: (r: Request) => requireStaffCaller(r) }));

let mem: ReturnType<typeof world>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.db.client }));

import { MAX_OFFICIAL_ROWS, localDate, parseOfficialBody, planOfficialRows } from '@/lib/race-live/official-manual';
import { doneTag, recordOfficialResult, runOfficialResults } from '@/lib/race-live/official-results-server';

const { POST } = await import('@/app/api/race-live/[eventId]/official-results/route');
const START = await import('@/app/api/race-live/[eventId]/start/route');

const EVENT = '00000000-0000-4000-8000-0000000000e1';
const OTHER = '00000000-0000-4000-8000-0000000000e2';
const STAFF = '00000000-0000-4000-8000-00000000c0ac';

function world(opts: { audit?: boolean; window?: boolean } = {}) {
  const db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      race_live_config: ['event_id', 'source', 'active', 'race_start_at', 'poll_from', 'poll_to', 'updated_at'],
      events: ['id', 'name', 'location', 'race_class', 'date'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out'],
      athletes: ['id', 'name', 'gender'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'payload', 'occurred_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
      app_settings: ['key', 'value', 'updated_at'],
      ...(opts.audit === false ? {} : { race_official_audit: ['event_id', 'kind', 'athlete_id', 'bib', 'seconds', 'previous_seconds', 'previous_source', 'start_at', 'previous_start_at', 'changed_by', 'changed_at'] }),
    },
    unique: { race_splits: [['event_id', 'athlete_id', 'point']], app_settings: [['key']], race_live_config: [['event_id']] },
  });
  const t = db.tables;
  t.events.push(
    { id: EVENT, name: 'מרתון ולנסיה', location: 'Valencia', race_class: 'marathon', date: '2026-12-06' },
    { id: OTHER, name: 'חצי מרתון תל אביב', location: 'Tel Aviv', race_class: 'half', date: '2026-02-20' },
  );
  t.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, race_start_at: '2026-12-06T07:15:00.000Z',
    ...(opts.window ? { poll_from: '2026-12-06T06:30:00.000Z', poll_to: '2026-12-06T14:30:00.000Z' } : {}) });
  t.athletes.push(
    { id: 'a1', name: 'Sample Runner', gender: 'male' },
    { id: 'a2', name: 'Dana Cohen', gender: 'female' },
    { id: 'a3', name: 'Twin One', gender: null },
    { id: 'a4', name: 'Twin Two', gender: null },
    { id: 'a5', name: 'Hidden Runner', gender: null },
  );
  t.race_entries.push(
    { event_id: EVENT, athlete_id: 'a1', bib: '0001', live_opt_out: false },
    { event_id: EVENT, athlete_id: 'a2', bib: '77', live_opt_out: false },
    // Two of our entries with the same bib: a data error, never guessed.
    { event_id: EVENT, athlete_id: 'a3', bib: '500', live_opt_out: false },
    { event_id: EVENT, athlete_id: 'a4', bib: '0500', live_opt_out: false },
    { event_id: EVENT, athlete_id: 'a5', bib: '9', live_opt_out: true },
  );
  // a1's watch wrote a finish; the official time must replace it at the staff-entry rank.
  t.race_splits.push({ event_id: EVENT, athlete_id: 'a1', point: 'finish', elapsed_sec: 7790, source: 'livetrack', recorded_at: 'x' });
  return { db, t };
}

const req = (body: unknown) => new Request(`http://x/api/race-live/${EVENT}/official-results`, { method: 'POST', body: JSON.stringify(body) }) as never;
const post = (body: unknown, eventId = EVENT) => POST(req(body), { params: Promise.resolve({ eventId }) });
const putStart = (raceStartAt: unknown, eventId = EVENT) => START.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ raceStartAt }) }) as never, { params: Promise.resolve({ eventId }) });
const getStart = (eventId = EVENT) => START.GET(new Request('http://x') as never, { params: Promise.resolve({ eventId }) });
let callerSeq = 0;
const asStaff = () => requireStaffCaller.mockResolvedValue({ denied: null, caller: { athleteId: STAFF, email: `staff${++callerSeq}@x`, isStaff: true, isSuperUser: false } });

// The rows one runner's official time leaves behind, minus ids and clock stamps.
const STAMPS = new Set(['id', 'recorded_at', 'occurred_at', 'created_at', 'last_sent_at', 'updated_at']);
const bare = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => !STAMPS.has(k)));
const rowsOf = (athleteId: string) => ({
  s: mem.t.race_splits.filter((r) => r.athlete_id === athleteId).map(bare),
  f: mem.t.feed_items.map(bare),
  n: mem.t.scheduled_notifications.map(bare),
});

const PASTE = [
  { bib: '1', time: '2:08:58', line: 1 },     // a1 (0001), replaces the watch's 2:09:50
  { bib: '077', time: '3:41:07', line: 2 },   // a2's bib, but pasted twice (line 5) → both copies rejected
  { bib: '500', time: '3:00:00', line: 3 },   // ambiguous (a3 + a4)
  { bib: '123', time: '3:00:00', line: 4 },   // nobody
  { bib: '77', time: '3:41:07', line: 5 },    // 077 and 77 normalise alike → duplicate
  { bib: '9', time: '1:59:59', line: 6 },     // bib 9 twice → duplicate (checked before the time)
  { bib: '9', time: 'fast', line: 7 },
];

beforeEach(() => { mem = world(); asStaff(); });

describe('the plan (pure)', () => {
  it('matches by our normalised bib only, exactly one entry, and rejects with a stable reason', () => {
    const entries = mem.t.race_entries.map((e) => ({ athleteId: e.athlete_id, bib: e.bib, name: null, optOut: !!e.live_opt_out }));
    const plan = planOfficialRows([
      { bib: '1', time: '2:08:58', line: 1 },
      { bib: '500', time: '3:00:00', line: 2 },
      { bib: '123', time: '3:00:00', line: 3 },
      { bib: '9', time: '9:00:01', line: 4 },
      { bib: '9', time: '61:00', line: 5 },
      { bib: '', time: '3:00:00', line: 6 },
      { bib: '77', time: '3:41:07', line: 7 },
      { bib: '0077', time: '3:41:08', line: 8 },
    ], entries, new Map([['a1', { seconds: 7790, source: 'livetrack' }]]));
    expect(plan.map((r) => [r.line, r.status, r.reason])).toEqual([
      [1, 'change', null],
      [2, 'rejected', 'ambiguous_bib'],
      [3, 'rejected', 'unknown_bib'],
      [4, 'rejected', 'duplicate_bib'],
      [5, 'rejected', 'duplicate_bib'],
      [6, 'rejected', 'bad_bib'],
      [7, 'rejected', 'duplicate_bib'],
      [8, 'rejected', 'duplicate_bib'],
    ]);
    expect(plan[0]).toMatchObject({ seconds: 7738, runner: { athleteId: 'a1' }, current: { seconds: 7790, source: 'livetrack' } });
  });

  it('bad and implausible times, unchanged when the same manual finish is stored', () => {
    const entries = [{ athleteId: 'a1', bib: '1', name: 'R', optOut: false }, { athleteId: 'a2', bib: '2', name: 'S', optOut: false }, { athleteId: 'a3', bib: '3', name: 'T', optOut: false }];
    const plan = planOfficialRows([
      { bib: '1', time: '2:08:58', line: 1 },
      { bib: '2', time: '1:59:59', line: 2 },
      { bib: '3', time: '3:61:00', line: 3 },
    ], entries, new Map([['a1', { seconds: 7738, source: 'manual' }]]));
    expect(plan.map((r) => [r.status, r.reason, r.seconds])).toEqual([['unchanged', null, 7738], ['rejected', 'implausible_time', 7199], ['rejected', 'bad_time', null]]);
  });

  it('the body: dryRun required, rows capped, numbers accepted as bibs', () => {
    expect(parseOfficialBody({ rows: [{ bib: 1, time: '3:00:00' }] })).toMatchObject({ code: 'bad_request' });
    expect(parseOfficialBody({ rows: [], dryRun: true })).toMatchObject({ code: 'bad_request' });
    expect(parseOfficialBody({ rows: Array.from({ length: MAX_OFFICIAL_ROWS + 1 }, () => ({ bib: '1', time: '3:00:00' })), dryRun: true })).toMatchObject({ code: 'payload_too_large' });
    expect(parseOfficialBody({ rows: [{ bib: 12, time: '3:00:00' }], dryRun: false })).toEqual({ rows: [{ bib: '12', time: '3:00:00', line: 1 }], dryRun: false });
  });

  it('localDate reads the instant in the race zone', () => {
    expect(localDate('2026-12-06T07:15:00Z', 'Europe/Madrid')).toBe('2026-12-06');
    expect(localDate('2026-12-05T23:30:00Z', 'Europe/Madrid')).toBe('2026-12-06');
    expect(localDate('2026-12-05T22:30:00Z', 'Europe/Madrid')).toBe('2026-12-05');
  });
});

describe('POST /api/race-live/[eventId]/official-results', () => {
  it('staff only: the gate answers before any read', async () => {
    requireStaffCaller.mockResolvedValue({ denied: Response.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 }), caller: {} });
    const res = await post({ rows: PASTE, dryRun: true });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('staff_required');
  });

  it('dry run: the preview, row by row, and nothing written', async () => {
    const before = JSON.stringify(mem.t);
    const res = await post({ rows: PASTE, dryRun: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('race-live.official-results', body);
    expect(body.dryRun).toBe(true);
    expect(body.rows.map((r: { line: number; status: string; reason: string | null }) => [r.line, r.status, r.reason])).toEqual([
      [1, 'change', null],
      [2, 'rejected', 'duplicate_bib'],
      [3, 'rejected', 'ambiguous_bib'],
      [4, 'rejected', 'unknown_bib'],
      [5, 'rejected', 'duplicate_bib'],
      [6, 'rejected', 'duplicate_bib'],
      [7, 'rejected', 'duplicate_bib'],
    ]);
    expect(body.rows[0]).toMatchObject({ bib: '1', seconds: 7738, runner: { athleteId: 'a1', name: 'Sample Runner', optedOut: false }, current: { seconds: 7790, source: 'livetrack' }, applied: false });
    expect(body.summary).toEqual({ total: 7, change: 1, unchanged: 0, rejected: 6, applied: 0, failed: 0 });
    expect(JSON.stringify(mem.t)).toBe(before);
  });

  it('apply: matched rows only, through the job\'s write path, audited, idempotent', async () => {
    const rows = [{ bib: '1', time: '2:08:58' }, { bib: '77', time: '3:41:07' }, { bib: '123', time: '3:00:00' }];
    const res = await post({ rows, dryRun: false });
    const body = await res.json();
    expectIosContract('race-live.official-results', body);
    expect(body.summary).toEqual({ total: 3, change: 2, unchanged: 0, rejected: 1, applied: 2, failed: 0 });
    expect(body.rows.map((r: { applied: boolean }) => r.applied)).toEqual([true, true, false]);
    const fins = mem.t.race_splits.filter((r) => r.point === 'finish').map((r) => [r.athlete_id, r.elapsed_sec, r.source]).sort();
    expect(fins).toEqual([['a1', 7738, 'manual'], ['a2', 13267, 'manual']]);
    expect(mem.t.feed_items.map((f) => [f.author_athlete_id, f.payload.chipSec]).sort()).toEqual([['a1', 7738], ['a2', 13267]]);
    // The ledger "once" row: the cron will not look these runners up (or push them) later.
    expect(mem.t.scheduled_notifications.map((n) => n.url).sort()).toEqual([`#ledger:${doneTag(EVENT, 'a1')}`, `#ledger:${doneTag(EVENT, 'a2')}`]);
    expect(mem.t.race_official_audit).toEqual([
      expect.objectContaining({ kind: 'result', athlete_id: 'a1', seconds: 7738, previous_seconds: 7790, previous_source: 'livetrack', changed_by: STAFF }),
      expect.objectContaining({ kind: 'result', athlete_id: 'a2', seconds: 13267, previous_seconds: null, changed_by: STAFF }),
    ]);

    // The same paste again: everything matched is unchanged, nothing written.
    const snapshot = JSON.stringify({ s: mem.t.race_splits, f: mem.t.feed_items, n: mem.t.scheduled_notifications, a: mem.t.race_official_audit });
    const again = await (await post({ rows, dryRun: false })).json();
    expect(again.summary).toEqual({ total: 3, change: 0, unchanged: 2, rejected: 1, applied: 0, failed: 0 });
    expect(JSON.stringify({ s: mem.t.race_splits, f: mem.t.feed_items, n: mem.t.scheduled_notifications, a: mem.t.race_official_audit })).toBe(snapshot);
  });

  it('writes the same rows the cron job writes for the same runner and time', async () => {
    await post({ rows: [{ bib: '1', time: '2:08:58' }], dryRun: false });
    const manual = rowsOf('a1');
    mem = world();
    await recordOfficialResult(mem.db.client as never, EVENT, { athleteId: 'a1', bib: '0001', chipSec: 7738, name: 'Sample Runner' }, { notify: null });
    const cron = rowsOf('a1');
    expect(manual).toEqual(cron);
  });

  it('a pasted runner is final for the cron: not asked again', async () => {
    mem.t.feature_enablements.push({ feature: 'race_official_results', scope_type: 'club', scope_id: '*', enabled: true });
    await post({ rows: [{ bib: '1', time: '2:08:58' }, { bib: '77', time: '3:41:07' }], dryRun: false });
    const calls: string[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => { calls.push(new URLSearchParams(String(init.body)).get('txtdorsal') ?? ''); return new Response('<table></table>', { status: 200 }); }) as unknown as typeof fetch;
    await runOfficialResults(mem.db.client as never, { nowMs: Date.parse('2026-12-06T11:30:00+01:00'), fetcher, notify: vi.fn(async () => ({ recipients: 0, sent: 0 })), sleep: async () => {}, clock: () => 0 });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((b) => b === '500' || b === '0500')).toBe(true);
  });

  it('before migration 399 the apply still saves (the audit write is skipped)', async () => {
    mem = world({ audit: false });
    const body = await (await post({ rows: [{ bib: '1', time: '2:08:58' }], dryRun: false })).json();
    expect(body.summary.applied).toBe(1);
  });

  it('a runner whose write fails is that row\'s error; the others still save', async () => {
    const real = mem.db.client.from.bind(mem.db.client);
    let n = 0;
    (mem.db.client as { from: unknown }).from = (table: string) => {
      const q = real(table);
      if (table !== 'race_splits') return q;
      const upsert = q.upsert.bind(q);
      q.upsert = (...a: unknown[]) => (++n === 1 ? Promise.resolve({ data: null, error: { message: 'boom' } }) : upsert(...(a as [never])));
      return q;
    };
    const body = await (await post({ rows: [{ bib: '1', time: '2:08:58' }, { bib: '77', time: '3:41:07' }], dryRun: false })).json();
    expect(body.rows.map((r: { applied: boolean; error: string | null }) => [r.applied, r.error])).toEqual([[false, 'write_failed'], [true, null]]);
    expect(body.summary).toMatchObject({ applied: 1, failed: 1 });
  });

  it('stable error codes: bad body 400, too many rows 413, unknown event 404, not Valencia 409', async () => {
    expect((await (await post({ rows: [{ bib: '1', time: '3:00:00' }] })).json()).code).toBe('bad_request');
    const big = await post({ rows: Array.from({ length: MAX_OFFICIAL_ROWS + 1 }, () => ({ bib: '1', time: '3:00:00' })), dryRun: true });
    expect([big.status, (await big.json()).code]).toEqual([413, 'payload_too_large']);
    const missing = await post({ rows: [{ bib: '1', time: '3:00:00' }], dryRun: true }, '00000000-0000-4000-8000-0000000000ff');
    expect([missing.status, (await missing.json()).code]).toEqual([404, 'not_found']);
    const other = await post({ rows: [{ bib: '1', time: '3:00:00' }], dryRun: true }, OTHER);
    expect([other.status, (await other.json()).code]).toEqual([409, 'not_valencia_marathon']);
  });

  it('rate limited per caller: 429 with code rate_limited', async () => {
    requireStaffCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'rate-test', email: 'r@x', isStaff: true } });
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await post({ rows: [{ bib: '1', time: '3:00:00' }], dryRun: true })).status;
    expect(last).toBe(429);
  });

  it('a DB failure is a fixed 500 body (internalErrorBody), never the error text', async () => {
    (mem.db.client as { from: unknown }).from = () => { throw new Error('secret detail a1@example.com'); };
    const res = await post({ rows: [{ bib: '1', time: '3:00:00' }], dryRun: true });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'save failed', code: 'internal' });
  });
});

describe('GET/PUT /api/race-live/[eventId]/start', () => {
  it('GET: the stored gun in both zones', async () => {
    const body = await (await getStart()).json();
    expectIosContract('race-live.start.get', body);
    expect(body).toEqual({ eventId: EVENT, eventDate: '2026-12-06', startAt: '2026-12-06T07:15:00.000Z', local: { israel: '09:15', spain: '08:15' } });
  });

  it('PUT: moves the gun, writes only race_start_at, audited; the same value again changes nothing', async () => {
    const res = await putStart('2026-12-06T08:20:00+01:00');
    const body = await res.json();
    expectIosContract('race-live.start.put', body);
    expect(body).toMatchObject({ ok: true, changed: true, startAt: '2026-12-06T07:20:00.000Z', local: { israel: '09:20', spain: '08:20' } });
    expect(mem.t.race_live_config[0]).toMatchObject({ race_start_at: '2026-12-06T07:20:00.000Z', source: 'manual', active: true });
    expect(mem.t.race_official_audit).toEqual([expect.objectContaining({ kind: 'start', start_at: '2026-12-06T07:20:00.000Z', previous_start_at: '2026-12-06T07:15:00.000Z', changed_by: STAFF })]);
    const again = await (await putStart('2026-12-06T07:20:00Z')).json();
    expect(again.changed).toBe(false);
    expect(mem.t.race_official_audit).toHaveLength(1);
  });

  it('PUT: refuses a time with no zone, another day in Valencia, a window conflict, a non-Valencia event', async () => {
    expect([(await putStart('2026-12-06T08:15')).status]).toEqual([400]);
    // 00:30 on the 7th in Valencia is 23:30 UTC on the 6th — still the wrong Valencia day.
    const late = await putStart('2026-12-06T23:30:00Z');
    expect([late.status, (await late.json()).code]).toEqual([422, 'start_not_on_event_date']);
    mem = world({ window: true });
    asStaff();
    const clash = await putStart('2026-12-06T09:30:00+01:00');   // poll_to 14:30Z < 08:30Z + 6:30
    expect([clash.status, (await clash.json()).code]).toEqual([422, 'window_conflict']);
    const other = await putStart('2026-02-20T07:00:00+02:00', OTHER);
    expect([other.status, (await other.json()).code]).toEqual([409, 'not_valencia_marathon']);
  });

  it('staff only', async () => {
    requireStaffCaller.mockResolvedValue({ denied: Response.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 }), caller: {} });
    expect((await putStart('2026-12-06T08:15:00+01:00')).status).toBe(403);
    expect((await getStart()).status).toBe(403);
  });
});
