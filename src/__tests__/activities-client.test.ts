import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchActivities, fetchActivityDetails, fetchPlanMatch } from '@/lib/activities-client';

// The `scope` / default-id half of fetchActivities is pinned in
// activitiesClientScope.test.ts; this file covers the rest of the module.

const { apiHeaders } = vi.hoisted(() => ({ apiHeaders: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiHeaders }));

const ATHLETE = '11111111-1111-1111-1111-111111111111';
const ACTIVITY = '22222222-2222-2222-2222-222222222222';
const HEADERS = { Authorization: 'Bearer synthetic' };

const fetchMock = vi.fn();

/** The single request made, with its query parsed. */
function request() {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  const { pathname, searchParams } = new URL(url, 'https://example.test');
  return { url, init, path: pathname, searchParams, query: Object.fromEntries(searchParams) };
}

beforeEach(() => {
  apiHeaders.mockReset().mockResolvedValue(HEADERS);
  fetchMock.mockReset().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'athlete_id' ? ATHLETE : null) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('fetchActivities', () => {
  it('sends every option together, with the session headers', async () => {
    await fetchActivities({
      includeGps: true, limit: 50, selfOnly: true, listOnly: true, since: '2026-03-01', until: '2026-03-08',
    });
    const { path, query, init } = request();
    expect(path).toBe('/api/activities');
    expect(query).toEqual({
      athleteId: ATHLETE, include: 'gps', limit: '50', scope: 'self', shape: 'list', since: '2026-03-01', until: '2026-03-08',
    });
    expect(init).toEqual({ headers: HEADERS });
  });

  it.each([
    [{ volumeOnly: true }, 'volume'],
    [{ listOnly: true }, 'list'],
    [{ volumeOnly: true, listOnly: true }, 'volume'], // the narrower shape wins
    [{}, undefined],
  ])('%j asks for shape %s', async (options, shape) => {
    await fetchActivities(options);
    expect(request().query.shape).toBe(shape);
  });

  it('turns sinceDays into a date-only floor, across a year boundary', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-03T10:30:00Z') });
    await fetchActivities({ sinceDays: 7 });
    expect(request().query.since).toBe('2025-12-27');
  });

  it('lets an explicit since win over sinceDays, as a single parameter', async () => {
    await fetchActivities({ sinceDays: 7, since: '2026-02-01' });
    expect(request().searchParams.getAll('since')).toEqual(['2026-02-01']);
  });

  it('treats zero and empty values as not asked for', async () => {
    await fetchActivities({ limit: 0, sinceDays: 0, since: '', until: '' });
    expect(request().query).toEqual({ athleteId: ATHLETE });
  });

  it('never touches localStorage when there is no window', async () => {
    const getItem = vi.fn();
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('localStorage', { getItem });
    await fetchActivities();
    expect(getItem).not.toHaveBeenCalled();
    expect(request().url).toBe('/api/activities');
  });
});

describe('fetchPlanMatch', () => {
  it('requests the plan match of that activity with the session headers', async () => {
    await fetchPlanMatch(ACTIVITY);
    expect(request().url).toBe(`/api/activities/${ACTIVITY}/plan-match`);
    expect(request().init).toEqual({ headers: HEADERS });
  });

  it('escapes the id so it stays one path segment', async () => {
    await fetchPlanMatch('a/b?c#d');
    expect(request().url).toBe('/api/activities/a%2Fb%3Fc%23d/plan-match');
  });
});

describe('fetchActivityDetails', () => {
  it('sends only the activity id when that is all the caller knows', async () => {
    await fetchActivityDetails(ACTIVITY);
    const { path, query, init } = request();
    expect(path).toBe('/api/activities/details');
    // Not the stored athlete_id: the run may be a teammate's.
    expect(query).toEqual({ activityId: ACTIVITY });
    expect(init).toEqual({ headers: HEADERS });
  });

  it('accepts a numeric provider id, an athlete and extra parts', async () => {
    await fetchActivityDetails(123456789, ATHLETE, 'hr,steps');
    expect(request().query).toEqual({ activityId: '123456789', athleteId: ATHLETE, include: 'hr,steps' });
  });

  it.each([[null], [undefined], ['']])('omits athleteId when it is %j', async (athleteId) => {
    await fetchActivityDetails(ACTIVITY, athleteId, '');
    expect(request().query).toEqual({ activityId: ACTIVITY });
  });

  it('escapes the id so it cannot add parameters', async () => {
    await fetchActivityDetails('1&athleteId=x');
    expect(request().query).toEqual({ activityId: '1&athleteId=x' });
  });
});

describe.each([
  ['fetchActivities', () => fetchActivities()],
  ['fetchPlanMatch', () => fetchPlanMatch(ACTIVITY)],
  ['fetchActivityDetails', () => fetchActivityDetails(ACTIVITY)],
])('%s outcomes', (_name, call) => {
  it('hands a non-2xx response back untouched', async () => {
    const refused = new Response('{"error":"forbidden"}', { status: 403 });
    fetchMock.mockResolvedValue(refused);
    expect(await call()).toBe(refused);
  });

  it('rejects on a network failure', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    await expect(call()).rejects.toThrow('offline');
  });

  it('sends nothing when the session headers cannot be read', async () => {
    apiHeaders.mockRejectedValue(new Error('no session'));
    await expect(call()).rejects.toThrow('no session');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
