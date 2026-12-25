import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R12, garmin/sync-activities: an exception after the activity list (anything the
 * per-athlete try didn't catch itself) answered `error: 'Internal error'` and logged
 * nothing — no message, no athlete, no status. With Vercel's ~12 h logs and the cron
 * discarding result bodies, the athlete's runs just stopped arriving with no trace.
 * It is now logged (athlete id, status, name, message — never the axios config, which
 * carries the Authorization header), and a credential refusal there answers
 * `authFailed` like the list-fetch branch does.
 */
const h = vi.hoisted(() => ({ thrown: null as unknown, marked: [] as string[], runsDown: false, writes: 0 }));

vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async getActivities() { return [{ activityId: 1, activityName: 'Run', activityType: 'running', startTimeLocal: '2026-12-20T06:00:00', distance: 5000, duration: 1500 }]; }
  },
}));
vi.mock('@/lib/providers/health', async (orig) => ({
  ...(await orig<object>()),
  markProviderAuthFailed: async (_s: unknown, id: string) => { h.marked.push(id); },
  // The first write after the list: a convenient place for "something below threw".
  markProviderSynced: async () => { if (h.thrown) throw h.thrown; },
}));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireCallerForAthlete: vi.fn(() => Promise.resolve({ denied: null })),
  resolveVerifiedCaller: vi.fn(() => Promise.resolve({ user: null })),
}));
function db() {
  const b: Record<string, unknown> = {};
  let table = '';
  for (const m of ['select', 'eq', 'not', 'neq', 'or', 'in', 'is', 'order', 'limit', 'returns', 'range', 'update', 'upsert', 'gte', 'lte']) b[m] = () => { if (table === 'athlete_activities' && (m === 'upsert' || m === 'update')) h.writes += 1; return b; };
  b.maybeSingle = async () => ({ data: null, error: null });
  b.then = (res: (v: unknown) => unknown) => Promise.resolve(h.runsDown && table === 'athlete_activities' ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } } : {
    data: table === 'athletes' ? [{ id: 'ath-1', name: 'Noa', garmin_auth: { email: 'x' } }] : [], error: null,
  }).then(res);
  return { from: (t: string) => { table = t; return b; } };
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db() }));

const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');
const sync = async () => (await runSyncRequest(new Request('https://madregot.app/api/garmin/sync-activities', {
  method: 'POST', body: JSON.stringify({ athleteId: 'ath-1' }),
}))).json();

let errorLog: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.marked = []; h.runsDown = false; h.writes = 0;
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  errorLog.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

const logged = () => (errorLog.mock.calls as unknown[][]).find((c) => c[0] === 'Garmin sync failed for athlete');

describe('garmin sync: the per-athlete catch-all', () => {
  it('logs a non-auth failure with the athlete id and message, answers Internal error, marks nothing', async () => {
    h.thrown = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    const body = await sync();
    expect(body.results[0]).toEqual({ athleteId: 'ath-1', name: 'Noa', synced: 0, error: 'Internal error' });
    expect(h.marked).toEqual([]);
    expect(logged()).toEqual(['Garmin sync failed for athlete', 'ath-1', { status: null, authFailed: false, error: 'Error' }, 'canceling statement due to statement timeout']);
  });

  it('a refusal there → marked, authFailed in the answer, and the Authorization header never reaches the log', async () => {
    h.thrown = Object.assign(new Error('Request failed with status code 401'), {
      name: 'AxiosError',
      response: { status: 401 },
      config: { headers: { Authorization: 'Bearer SECRET-TOKEN' } },
    });
    const body = await sync();
    expect(h.marked).toEqual(['ath-1']);
    expect(body.results[0]).toMatchObject({ authFailed: true, error: 'Internal error' });
    expect(logged()?.[2]).toEqual({ status: 401, authFailed: true, error: 'AxiosError' });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('SECRET-TOKEN');
  });
});

it('which runs are stored was not read: nothing is fetched or written as new, and the answer says it failed', async () => {
  h.thrown = null;
  h.runsDown = true;
  const body = await sync();
  expect(body.results[0]).toMatchObject({ athleteId: 'ath-1', synced: 0, error: 'Internal error' });
  expect((errorLog.mock.calls as unknown[][]).map((c) => c[0])).toContain('Garmin sync: stored runs not read:');
  expect(h.writes).toBe(0);
  expect(h.marked).toEqual([]);
});
