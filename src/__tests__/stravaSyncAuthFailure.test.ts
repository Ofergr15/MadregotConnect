import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R12, strava/sync-activities:
 *  - a refresh that failed for a temporary reason (429 / 5xx / timeout) marked the
 *    connection failed and answered `authFailed`, so the member was sent to reconnect a
 *    working account. Only a refusal does that now.
 *  - a 401 mid-sync (token revoked after the refresh) marked the DB but the answer had no
 *    `authFailed`, so the activities page said "up to date"; and no failure in that catch
 *    was logged anywhere — the webhook and the poll discard the body.
 */
const h = vi.hoisted(() => ({
  failure: null as null | { refused: boolean; status: number | null },
  listError: null as null | Error,
  marked: [] as string[],
  synced: [] as string[],
}));

const athlete = { id: 'ath-1', name: 'Noa', strava_auth: 'enc', data_source: 'strava', gender: 'F', birth_date: '1990-01-01' };
function db() {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'not', 'or', 'in', 'is', 'order', 'limit', 'returns', 'range', 'update', 'upsert', 'gte', 'lte']) b[m] = () => b;
  b.maybeSingle = async () => ({ data: null, error: null });
  let table = '';
  b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: table === 'athletes' ? [athlete] : [], error: null }).then(res);
  return { from: (t: string) => { table = t; return b; } };
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db() }));
vi.mock('@/lib/youth/no-gps-store', () => ({ youthGpsStoreGuard: async () => () => false, omitStoredGps: (r: unknown) => r }));
vi.mock('@/lib/encryption', () => ({ decrypt: () => ({ access_token: 't', refresh_token: 'r', expires_at: 1 }) }));
vi.mock('@/lib/strava/client', () => ({
  StravaClient: class {
    async getAllActivities() { if (h.listError) throw h.listError; return []; }
  },
}));
vi.mock('@/lib/strava/enrich', () => ({
  enrichStravaActivity: vi.fn(async () => null),
  getValidStravaToken: async (_db: unknown, _id: string, _auth: unknown, onFailure?: (f: unknown) => void) => {
    if (!h.failure) return 'token';
    onFailure?.(h.failure);
    return null;
  },
  isMissingColumnError: () => false,
  needsStravaEnrich: () => false,
}));
vi.mock('@/lib/activities/strength-sync', () => ({ syncStravaStrength: async () => 0 }));
vi.mock('@/lib/providers/health', async (orig) => ({
  ...(await orig<object>()),
  markProviderAuthFailed: async (_s: unknown, id: string) => { h.marked.push(id); },
  markProviderSynced: async (_s: unknown, id: string) => { h.synced.push(id); },
}));
vi.mock('@/lib/providers/profile', () => ({ fillMissingProfileFields: async () => [], stravaProfileFields: async () => ({}) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }), resolveVerifiedCaller: async () => ({ denied: null }) }));

const { runStravaSyncRequest } = await import('@/app/api/strava/sync-activities/route');
const sync = async () => (await runStravaSyncRequest(new Request('http://internal/test', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ athleteId: 'ath-1' }),
}))).json();

let errorLog: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.failure = null; h.listError = null; h.marked = []; h.synced = [];
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  errorLog.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('strava sync: a failed token refresh', () => {
  it('refused → marked failed, authFailed in the answer (unchanged)', async () => {
    h.failure = { refused: true, status: 400 };
    const body = await sync();
    expect(h.marked).toEqual(['ath-1']);
    expect(body.results[0]).toMatchObject({ athleteId: 'ath-1', authFailed: true, error: 'Token refresh failed' });
  });

  it('temporary (429) → NOT marked failed, no authFailed, says temporary', async () => {
    h.failure = { refused: false, status: 429 };
    const body = await sync();
    expect(h.marked).toEqual([]);
    expect(body.results[0].authFailed).toBeUndefined();
    expect(body.results[0].error).toBe('Token refresh failed (temporary)');
  });
});

describe('strava sync: a failure after the refresh', () => {
  const apiError = (status: number) => Object.assign(new Error(`Strava API error: ${status} - {}`), { status });

  it('401 on the activity list → marked, authFailed in the answer, and logged', async () => {
    h.listError = apiError(401);
    const body = await sync();
    expect(h.marked).toEqual(['ath-1']);
    expect(body.results[0]).toMatchObject({ authFailed: true, synced: 0 });
    expect(errorLog).toHaveBeenCalledWith('Strava sync failed for athlete', 'ath-1', { status: 401, authFailed: true, error: expect.stringMatching(/^\w+ 401$/) });
  });

  it('429 on the activity list → not marked, no authFailed, but logged', async () => {
    h.listError = apiError(429);
    const body = await sync();
    expect(h.marked).toEqual([]);
    expect(body.results[0].authFailed).toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith('Strava sync failed for athlete', 'ath-1', { status: 429, authFailed: false, error: expect.stringMatching(/^\w+ 429$/) });
  });
});
