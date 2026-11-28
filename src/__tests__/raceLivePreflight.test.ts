import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { preflightReport, type PreflightInputs } from '@/lib/race-live/preflight';
import type { HealthReport } from '@/lib/health/evaluate';

/** Task 216: GET /api/race-live/{eventId}/preflight — one staff "ready?" answer for race day. */

const okHealth: HealthReport = {
  status: 'ok', checkedAt: '',
  checks: {
    db: { state: 'ok', ageMinutes: null, maxAgeMinutes: null },
    cron_tick: { state: 'ok', ageMinutes: 2, maxAgeMinutes: 20 },
    garmin_sync: { state: 'ok', ageMinutes: 3, maxAgeMinutes: 360 },
    strava_sync: { state: 'ok', ageMinutes: 3, maxAgeMinutes: 360 },
  },
};
const GUN = Date.parse('2026-12-06T07:15:00Z');
const base = (o: Partial<PreflightInputs> = {}): PreflightInputs => ({
  nowMs: GUN - 3600_000,
  eventDate: '2026-12-06',
  cfg: {
    active: true, source: 'feed', feed_url: 'https://x/?bib={bib}', push_enabled: true,
    poll_from: '2026-12-06T06:45:00Z', poll_to: '2026-12-06T13:45:00Z', poll_every_sec: 60,
    last_polled_at: null, last_error: null, fail_count: 0,
  },
  entries: [{ live_opt_out: false, bib: '1', livetrack_url: null }, { live_opt_out: false, bib: '2', livetrack_url: 'https://lt' }, { live_opt_out: true, bib: '3' }],
  newestPositionAt: null,
  cronPaused: false,
  health: okHealth,
  ...o,
});
const level = (r: ReturnType<typeof preflightReport>, key: string) => r.checks.find((c) => c.key === key)?.level;

describe('preflightReport', () => {
  it('a good setup the hour before: ready, every check ok', () => {
    const r = preflightReport(base());
    expect(r.ready).toBe(true);
    expect(r.checks.every((c) => c.level === 'ok')).toBe(true);
    expect(r.numbers).toMatchObject({ runners: 3, sharing: 2, optedOut: 1, withBib: 2, withLiveTrack: 1, windowSec: 7 * 3600 });
  });
  it('config: missing, inactive or a feed with no URL fails; pushes off / replay warn', () => {
    expect(preflightReport(base({ cfg: null })).ready).toBe(false);
    expect(level(preflightReport(base({ cfg: { ...base().cfg!, active: false } })), 'config')).toBe('fail');
    expect(level(preflightReport(base({ cfg: { ...base().cfg!, feed_url: null } })), 'config')).toBe('fail');
    expect(level(preflightReport(base({ cfg: { ...base().cfg!, push_enabled: false } })), 'config')).toBe('warn');
    expect(level(preflightReport(base({ cfg: { ...base().cfg!, source: 'replay' } })), 'config')).toBe('warn');
  });
  it('window: unset, reversed, shorter than 6:30 or off the race day fails', () => {
    const w = (from: string | null, to: string | null) => level(preflightReport(base({ cfg: { ...base().cfg!, poll_from: from, poll_to: to } })), 'window');
    expect(w(null, null)).toBe('fail');
    expect(w('2026-12-06T13:00:00Z', '2026-12-06T07:00:00Z')).toBe('fail');
    expect(w('2026-12-06T06:45:00Z', '2026-12-06T12:00:00Z')).toBe('fail');
    expect(w('2026-12-07T06:45:00Z', '2026-12-07T14:00:00Z')).toBe('fail');
    expect(w('2026-12-06T06:45:00Z', '2026-12-06T13:15:00Z')).toBe('ok');
  });
  it('runners: nobody sharing fails; feed runners without a bib warn', () => {
    expect(level(preflightReport(base({ entries: [] })), 'runners')).toBe('fail');
    expect(level(preflightReport(base({ entries: [{ live_opt_out: true, bib: '1' }] })), 'runners')).toBe('fail');
    expect(level(preflightReport(base({ entries: [{ live_opt_out: false, bib: null }] })), 'runners')).toBe('warn');
  });
  it('in the window: a stale or missing position warns; a poller that has not run fails', () => {
    const now = GUN + 1800_000;
    const r = preflightReport(base({ nowMs: now, newestPositionAt: new Date(now - 10 * 60_000).toISOString() }));
    expect(r.windowOpen).toBe(true);
    expect(level(r, 'positions')).toBe('warn');
    expect(level(r, 'cron')).toBe('fail');
    const fine = preflightReport(base({
      nowMs: now, newestPositionAt: new Date(now - 30_000).toISOString(),
      cfg: { ...base().cfg!, last_polled_at: new Date(now - 60_000).toISOString() },
    }));
    expect(fine.ready).toBe(true);
    expect(fine.numbers).toMatchObject({ positionAgeSec: 30, lastPollAgeSec: 60 });
  });
  it('cron_paused fails (it stops the race poller); a failing poller warns with its error', () => {
    expect(level(preflightReport(base({ cronPaused: true })), 'cron')).toBe('fail');
    const r = preflightReport(base({ cfg: { ...base().cfg!, fail_count: 3, last_error: 'HTTP 503' } }));
    expect(r.checks.find((c) => c.key === 'cron')).toMatchObject({ level: 'warn', reason: expect.stringContaining('HTTP 503') });
  });
  it('health: DB down or a late cron tick fails; a late sync only warns', () => {
    expect(level(preflightReport(base({ health: { ...okHealth, status: 'down' } })), 'health')).toBe('fail');
    const late = (k: 'cron_tick' | 'garmin_sync') => preflightReport(base({ health: { ...okHealth, status: 'degraded', checks: { ...okHealth.checks, [k]: { state: 'stale', ageMinutes: 99, maxAgeMinutes: 20 } } } }));
    expect(level(late('cron_tick'), 'health')).toBe('fail');
    expect(level(late('garmin_sync'), 'health')).toBe('warn');
  });
});

// ── the route ────────────────────────────────────────────────────────────────
const EVENT = uid();
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { GET } = await import('@/app/api/race-live/[eventId]/preflight/route');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const as = (c: Record<string, unknown> | null) => resolveVerifiedCaller.mockResolvedValue(
  c ? { denied: null, caller: { athleteId: uid(), isStaff: false, isSuperUser: false, ...c } } : { denied: new Response(null, { status: 401 }), caller: null });

describe('GET /api/race-live/{eventId}/preflight', () => {
  beforeEach(() => {
    db = createMemoryDb({
      schema: {
        events: ['id', 'date'],
        race_live_config: ['event_id', 'active', 'source', 'feed_url', 'push_enabled', 'poll_from', 'poll_to', 'poll_every_sec', 'last_polled_at', 'last_error', 'fail_count'],
        race_entries: ['event_id', 'athlete_id', 'live_opt_out', 'bib', 'livetrack_url'],
        race_positions: ['event_id', 'athlete_id', 'at'],
        app_settings: ['key', 'value'],
        cron_tick_locks: ['tick_at'],
        athletes: ['id', 'garmin_last_sync_at', 'strava_last_sync_at'],
      },
    });
    const now = Date.now();
    db.tables.events.push({ id: EVENT, date: new Date(now + 3600_000).toISOString().slice(0, 10) });
    db.tables.race_live_config.push({
      event_id: EVENT, active: true, source: 'manual', feed_url: null, push_enabled: true,
      poll_from: new Date(now + 3600_000).toISOString(), poll_to: new Date(now + 3600_000 + 7 * 3600_000).toISOString(),
      poll_every_sec: 60, last_polled_at: null, last_error: null, fail_count: 0,
    });
    db.tables.race_entries.push({ event_id: EVENT, athlete_id: uid(), live_opt_out: false, bib: '7', livetrack_url: null });
    db.tables.cron_tick_locks.push({ tick_at: new Date(now - 60_000).toISOString() });
    db.tables.athletes.push({ id: uid(), garmin_last_sync_at: new Date(now - 60_000).toISOString(), strava_last_sync_at: new Date(now - 60_000).toISOString() });
  });

  it('401 without a session, 403 for a member', async () => {
    as(null);
    expect((await GET(new Request('http://x') as never, ctx)).status).toBe(401);
    as({});
    expect((await GET(new Request('http://x') as never, ctx)).status).toBe(403);
  });
  it('staff get the report', async () => {
    as({ isStaff: true });
    const res = await GET(new Request('http://x') as never, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.ready).toBe(true);
    expect(body.checks.map((c: { key: string }) => c.key)).toEqual(['config', 'window', 'runners', 'positions', 'cron', 'health']);
    expect(body.numbers.sharing).toBe(1);
  });
  it('cron_paused on → not ready', async () => {
    db.tables.app_settings.push({ key: 'cron_paused', value: 'on' });
    as({ isSuperUser: true });
    const body = await (await GET(new Request('http://x') as never, ctx)).json();
    expect(body.ready).toBe(false);
    expect(body.checks.find((c: { key: string }) => c.key === 'cron').level).toBe('fail');
  });
});
