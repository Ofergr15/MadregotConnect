// Q-192: Garmin refuses the credential on the token refresh (ClientAuthorizationException) and the
// athlete silently stopped syncing. Now every cron pass that meets it flags needs-reauth on the
// same column the auth backoff reads (`garmin_auth_failed_at`, no migration), the status API says
// so, and a good sync / reconnect clears it.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { connectionState, looksLikeAuthFailure, markProviderNeedsReauth, markProviderSynced } from '@/lib/providers/health';
import { buildDataSourcesPayload } from '@/lib/data-sources/native';
import { garminReconnect, shouldAttemptGarmin } from '@/lib/garmin/auth-backoff';

const g = vi.hoisted(() => ({ wellness: null as null | (() => Promise<unknown>), list: null as null | (() => Promise<unknown>) }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    getWellness() { return g.wellness!(); }
    getActivities() { return g.list!(); }
  },
}));
vi.mock('@/lib/badges/award-engine', () => ({ checkAndAwardBadges: async () => ({ awarded: [] }) }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ matchAthleteActivities: async () => ({ matched: 0, plans: 0 }) }));

/** What garmin-connect's OAuth2 refresh throws: the exception lives in the body, not the message. */
const refreshRefused = () => Object.assign(new Error('Request failed with status code 500'), {
  response: { status: 500, data: { message: 'ClientAuthorizationException: OAuth consumer not authorized' } },
});

describe('looksLikeAuthFailure: the refresh refusal wherever the error carries it', () => {
  it('in the HTTP body, the name or the cause', () => {
    expect(looksLikeAuthFailure(refreshRefused())).toBe(true);
    expect(looksLikeAuthFailure(Object.assign(new Error('boom'), { name: 'ClientAuthorizationException' }))).toBe(true);
    expect(looksLikeAuthFailure(new Error('refresh failed', { cause: new Error('ClientAuthorizationException') }))).toBe(true);
    expect(looksLikeAuthFailure(Object.assign(new Error('x'), { response: { status: 400, data: '{"error":"invalid_grant"}' } }))).toBe(true);
    expect(looksLikeAuthFailure(Object.assign(new Error('x'), { response: { status: 401 } }))).toBe(true);
  });
  it('a plain outage is not a refusal, even when its body mentions a token', () => {
    expect(looksLikeAuthFailure(Object.assign(new Error('Request failed with status code 503'), { response: { status: 503, data: 'upstream token service slow' } }))).toBe(false);
    expect(looksLikeAuthFailure(new Error('ETIMEDOUT'))).toBe(false);
    expect(looksLikeAuthFailure(null)).toBe(false);
  });
});

const athletesDb = () => createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'garmin_auth', 'is_academy', 'status', 'garmin_last_sync_at', 'garmin_auth_failed_at'],
    athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr', 'sleep_score', 'fetched_at'],
    athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'start_time', 'distance', 'duration'],
  },
  unique: { athlete_wellness: [['athlete_id', 'date']] },
});

describe('markProviderNeedsReauth', () => {
  it('flags once and keeps the streak\'s first failure time; never throws', async () => {
    const db = athletesDb();
    const id = uid();
    db.tables.athletes.push({ id, garmin_auth: 'x', garmin_auth_failed_at: null });
    await markProviderNeedsReauth(db.client as never, id, 'garmin');
    const first = db.tables.athletes[0].garmin_auth_failed_at as string;
    expect(first).toBeTruthy();
    db.tables.athletes[0].garmin_auth_failed_at = '2026-12-01T00:00:00.000Z';
    await markProviderNeedsReauth(db.client as never, id, 'garmin');
    expect(db.tables.athletes[0].garmin_auth_failed_at).toBe('2026-12-01T00:00:00.000Z');
    const broken = { from: () => { throw new Error('db down'); } };
    await expect(markProviderNeedsReauth(broken as never, id, 'garmin')).resolves.toBeUndefined();
  });

  it('a good sync clears it (the reconnect path nulls it too, store-auth / storeGarminTokens)', async () => {
    const db = athletesDb();
    const id = uid();
    db.tables.athletes.push({ id, garmin_auth: 'x', garmin_auth_failed_at: '2026-12-01T00:00:00.000Z' });
    await markProviderSynced(db.client as never, id, 'garmin');
    expect(db.tables.athletes[0].garmin_auth_failed_at).toBeNull();
    expect(db.tables.athletes[0].garmin_last_sync_at).toBeTruthy();
  });
});

describe('cron passes flag needs-reauth on a refused refresh', () => {
  beforeEach(() => { g.wellness = null; g.list = null; });

  it('wellness sweep: every night refused → flagged; the backoff and reconnect state see it', async () => {
    const db = athletesDb();
    const id = uid();
    db.tables.athletes.push({ id, garmin_auth: 'x', is_academy: false, status: 'active', garmin_last_sync_at: '2026-12-10T00:00:00.000Z', garmin_auth_failed_at: null });
    g.wellness = async () => { throw refreshRefused(); };
    const { sweepWellness } = await import('@/lib/wellness/sweep');
    const r = await sweepWellness(db.client as never, '2026-12-18');
    expect(r.failed).toHaveLength(1);
    const row = db.tables.athletes[0] as { id: string; garmin_auth: string; garmin_auth_failed_at: string; garmin_last_sync_at: string };
    expect(row.garmin_auth_failed_at).toBeTruthy();
    expect(connectionState({ hasAuth: true, lastSyncAt: row.garmin_last_sync_at, authFailedAt: row.garmin_auth_failed_at })).toBe('failed');
    expect(garminReconnect(row, Date.now()).needed).toBe(true);
    // Fresh streak: still tried every tick for the first hour.
    expect(shouldAttemptGarmin(row, Date.now())).toBe(true);
  });

  it('wellness sweep: a Garmin outage is not a refusal → not flagged', async () => {
    const db = athletesDb();
    db.tables.athletes.push({ id: uid(), garmin_auth: 'x', is_academy: false, status: 'active', garmin_auth_failed_at: null });
    g.wellness = async () => { throw Object.assign(new Error('Request failed with status code 503'), { response: { status: 503 } }); };
    const { sweepWellness } = await import('@/lib/wellness/sweep');
    await sweepWellness(db.client as never, '2026-12-18');
    expect(db.tables.athletes[0].garmin_auth_failed_at).toBeNull();
  });

  it('history backfill (cron/sync): a refused list call → flagged', async () => {
    const db = athletesDb();
    db.tables.athletes.push({ id: uid(), name: 'a', garmin_auth: 'x', garmin_auth_failed_at: null });
    g.list = async () => { throw new Error('ClientAuthorizationException'); };
    const { backfillGarminHistory } = await import('@/lib/garmin/history-backfill');
    const r = await backfillGarminHistory(db.client as never, { awardBadges: false });
    expect(r.athletes[0].error).toContain('ClientAuthorization');
    expect(db.tables.athletes[0].garmin_auth_failed_at).toBeTruthy();
  });
});

describe('GET /api/me/data-sources payload exposes the flag', () => {
  it('needsReauth + reauthSince while refused; false once a later sync landed', () => {
    const failed = buildDataSourcesPayload(
      { garmin_auth: 'G', garmin_last_sync_at: '2026-12-10T00:00:00Z', garmin_auth_failed_at: '2026-12-11T00:00:00Z' },
      [], { state: 'none', imported: 0, reachedMonth: null },
    );
    expect(failed.garmin).toMatchObject({ state: 'needs_reauth', needsReauth: true, reauthSince: '2026-12-11T00:00:00Z' });
    const healed = buildDataSourcesPayload(
      { garmin_auth: 'G', garmin_last_sync_at: '2026-12-12T00:00:00Z', garmin_auth_failed_at: null },
      [], { state: 'none', imported: 0, reachedMonth: null },
      // R22 G1: "now" pinned next to the sync; nine days later a Garmin with no good sync asks for a reconnect.
      Date.parse('2026-12-12T01:00:00Z'),
    );
    expect(healed.garmin).toMatchObject({ state: 'connected', needsReauth: false, reauthSince: null });
  });
});
