import { describe, expect, it, vi } from 'vitest';
import {
  createErrorGrouper, fingerprint, fromConsoleArgs, messageTemplate, toGroupRow, topErrors, windowDays,
  type ErrorGroupRow, type StoredGroupRow,
} from '@/lib/observability/error-groups';
import { errorGroupingEnabled, installErrorGrouping } from '@/lib/observability/error-groups-install';
import { formatLog } from '@/lib/observability/log';

/** Task 261 — Sentry-style grouping of server errors, no PII. */

const A = '7f3c2a10-1b2c-4d5e-8f90-123456789abc';
const B = '9a1b2c3d-4e5f-4a6b-9c7d-0123456789ab';

describe('messageTemplate — the shape survives, the values do not', () => {
  it('replaces ids, numbers, emails, URLs, quoted text, tokens and Hebrew words', () => {
    const t = messageTemplate(`athlete ${A} (dana.cohen@gmail.com) got 429 from https://www.strava.com/api/v3/athletes/123?x=1 for "Dana Cohen" after 3.5s token abcdefghijklmnopqrstuvwxyzABCDEF0123 שלום עולם`);
    expect(t).toBe('athlete <id> ([email]) got <n> from <url> for <str> after <n>s token <token> <he>');
    for (const leak of ['dana', 'Dana', 'gmail', 'strava.com', '123', 'שלום', 'abcdefghij']) expect(t).not.toContain(leak);
  });

  it('two errors that differ only in their values are one group', () => {
    const a = toGroupRow({ source: 'push failed', errorName: 'Error', message: `no subscription for ${A} after 2 tries` });
    const b = toGroupRow({ source: 'push failed', errorName: 'Error', message: `no subscription for ${B} after 5 tries` });
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(toGroupRow({ source: 'push failed', errorName: 'TypeError', message: 'x' }).fingerprint).not.toBe(a.fingerprint);
  });

  it('caps a long message and keeps the fingerprint stable', () => {
    expect(messageTemplate('x '.repeat(400)).length).toBeLessThanOrEqual(201);
    expect(fingerprint('s', 'E', 'm')).toBe(fingerprint('s', 'E', 'm'));
  });
});

describe('fromConsoleArgs — the usual console.error shapes', () => {
  it('prefix + Error: source is the prefix, name and message from the error', () => {
    const c = fromConsoleArgs(['Error fetching plans:', new TypeError(`Cannot read id of ${A}`)]);
    expect(c).toMatchObject({ source: 'Error fetching plans:', errorName: 'TypeError' });
    expect(toGroupRow(c!).source).toBe('Error fetching plans');
    expect(toGroupRow(c!).message).toBe('Cannot read id of <id>');
  });

  it('prefix + PostgREST error object', () => {
    const c = fromConsoleArgs(['feed read failed', { code: '42703', message: 'column x.y does not exist', details: 'Key (email)=(a@b.co)' }]);
    expect(c).toMatchObject({ source: 'feed read failed', errorName: 'Error', message: 'column x.y does not exist' });
  });

  it('a lone string splits at the first colon', () => {
    expect(fromConsoleArgs([`sync failed for ${A}: timeout after 30000ms`])).toMatchObject({ source: `sync failed for ${A}`, message: ' timeout after 30000ms' });
    expect(toGroupRow(fromConsoleArgs([`sync failed for ${A}: x`])!).source).toBe('sync failed for <id>');
  });

  it('a log.ts JSON line groups by its event and keeps the request id', () => {
    const line = formatLog('error', 'cron.step_failed', { requestId: 'req-1', step: 'strava', ...{ errorName: 'AxiosError', message: 'Request failed with status code 429' } });
    expect(fromConsoleArgs([line])).toEqual({ source: 'cron.step_failed', errorName: 'AxiosError', message: 'Request failed with status code 429', requestId: 'req-1' });
    expect(toGroupRow(fromConsoleArgs([line])!).request_id).toBe('req-1');
  });

  it('nothing to group → null', () => {
    expect(fromConsoleArgs([])).toBeNull();
    expect(fromConsoleArgs([{}])).toBeNull();
  });

  it('never stores an email, even from a name-free message', () => {
    const row = toGroupRow(fromConsoleArgs(['login failed for someone@club.co.il:', new Error('user someone@club.co.il not found')])!);
    expect(JSON.stringify(row)).not.toContain('club.co.il');
  });
});

describe('createErrorGrouper — batches, one write in flight', () => {
  const at = new Date('2026-11-28T10:00:00Z');

  it('merges repeats into one row with a count and writes in batches', async () => {
    const batches: ErrorGroupRow[][] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const write = vi.fn(async (rows: ErrorGroupRow[]) => { batches.push(rows.map((r) => ({ ...r }))); if (batches.length === 1) await gate; return 'ok' as const; });
    const g = createErrorGrouper(write, () => at);
    g.capture({ source: 's', errorName: 'E', message: `a ${A}` });   // first write starts
    for (let i = 0; i < 5; i++) g.capture({ source: 's', errorName: 'E', message: `a ${B}` });
    g.capture({ source: 'other', errorName: 'E', message: 'b' });
    expect(write).toHaveBeenCalledTimes(1);
    release();
    await g.flush();
    await g.flush();
    expect(write).toHaveBeenCalledTimes(2);
    expect(batches[0]).toHaveLength(1);
    expect(batches[1].map((r) => [r.source, r.count]).sort()).toEqual([['other', 1], ['s', 5]]);
    expect(batches[1][0].day).toBe('2026-11-28');
  });

  it('a missing table switches it off; a failed write pauses', async () => {
    let t = at.getTime();
    const missing = createErrorGrouper(async () => 'missing', () => new Date(t));
    missing.capture({ source: 's', errorName: 'E', message: '' });
    await missing.flush();
    expect(missing.isDisabled()).toBe(true);

    const write = vi.fn(async () => 'failed' as const);
    const failing = createErrorGrouper(write, () => new Date(t));
    failing.capture({ source: 's', errorName: 'E', message: '' });
    await failing.flush();
    failing.capture({ source: 's', errorName: 'E', message: '' });
    await failing.flush();
    expect(write).toHaveBeenCalledTimes(1);   // paused
    t += 61_000;
    await failing.flush();
    expect(write).toHaveBeenCalledTimes(2);
  });
});

describe('installErrorGrouping — wraps console.error without changing what is printed', () => {
  it('prints the original arguments and counts once, re-entrancy safe', async () => {
    const printed: unknown[][] = [];
    const fake = { error: (...a: unknown[]) => { printed.push(a); } } as unknown as Console;
    const rows: ErrorGroupRow[] = [];
    const g = installErrorGrouping(fake, async (r) => { rows.push(...r); fake.error('inside the writer'); return 'ok'; });
    const err = new Error('boom 42');
    fake.error('route failed:', err);
    await g.flush();
    await g.flush();
    expect(printed[0]).toEqual(['route failed:', err]);
    expect(rows.find((r) => r.source === 'route failed')).toMatchObject({ error_name: 'Error', message: 'boom <n>', count: 1 });
    expect(installErrorGrouping(fake)).toBe(g); // installed once
  });

  it('is off outside production and with ERROR_GROUPING=off', () => {
    const keys = { SUPABASE_SERVICE_ROLE_KEY: 'k', NEXT_PUBLIC_SUPABASE_URL: 'u' };
    expect(errorGroupingEnabled({ ...keys, NODE_ENV: 'production' })).toBe(true);
    expect(errorGroupingEnabled({ ...keys, NODE_ENV: 'production', ERROR_GROUPING: 'off' })).toBe(false);
    expect(errorGroupingEnabled({ ...keys, NODE_ENV: 'development' })).toBe(false);
    expect(errorGroupingEnabled({ ...keys, NODE_ENV: 'production', VITEST: 'true' })).toBe(false);
    expect(errorGroupingEnabled({ NODE_ENV: 'production' })).toBe(false);
  });
});

describe('topErrors — the staff page list', () => {
  const days = windowDays(7, new Date('2026-11-28T10:00:00Z'));
  const row = (fp: string, day: string, count: number, last = `${day}T10:00:00Z`): StoredGroupRow => ({
    fingerprint: fp, day, source: fp, error_name: 'Error', message: 'm', count, first_seen: `${day}T09:00:00Z`, last_seen: last, sample_request_id: null,
  });

  it('seven Israel days ending today, oldest first', () => {
    expect(days).toEqual(['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28']);
  });

  it('sums per group, a bar per day, most frequent first, new vs seen before', () => {
    const out = topErrors([row('a', '2026-11-27', 3), row('a', '2026-11-28', 4), row('b', '2026-11-22', 10), row('c', '2026-11-01', 99)], days, new Set(['b']));
    expect(out.map((g) => [g.fingerprint, g.total, g.isNew])).toEqual([['b', 10, false], ['a', 7, true]]);
    expect(out[1].byDay).toEqual([0, 0, 0, 0, 0, 3, 4]);
    expect(out[1].firstSeen).toBe('2026-11-27T09:00:00Z');
  });
});
