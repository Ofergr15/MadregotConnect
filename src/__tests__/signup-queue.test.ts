import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * src/lib/signup-queue.ts: what is written to the queue, what the approvers are sent,
 * and that no failure along the way ever reaches the sign-in that triggered it.
 * Which NAME is announced is signupAlertIdentity.test.ts; synthetic data throughout.
 */

type StaffAlert = {
  kind: string;
  url: string;
  tag: string;
  category: string;
  actorAthleteId?: string | null;
  copy: (locale: 'he' | 'en') => { title: string; body: string };
};

const h = vi.hoisted(() => ({
  inserted: [] as Array<{ table: string; row: Record<string, unknown> }>,
  insertError: null as { code?: string; message?: string } | null,
  insertThrows: false,
  clientThrows: false,
  countThrows: false,
  count: 3 as number | null,
  countFilter: null as [string, unknown] | null,
  pending: { id: 'req-7' } as { id: string } | null,
  pendingError: null as { code?: string } | null,
  pendingThrows: false,
  pendingFilters: [] as Array<[string, unknown]>,
  athlete: null as { name: string | null; email: string | null } | null,
  athleteFilter: null as [string, unknown] | null,
  isTest: false,
  order: [] as string[],
  notifyStaff: vi.fn(),
  mail: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => {
    if (h.clientThrows) throw new Error('no client');
    return {
      from: (table: string) => ({
        insert: async (row: Record<string, unknown>) => {
          if (h.insertThrows) throw new Error('network down');
          h.inserted.push({ table, row });
          return { error: h.insertError };
        },
        select: (cols?: string, opts?: { head?: boolean }) => ({
          eq: (col: string, val: unknown) => {
            // The open-request id lookup (select('id') without head): a chain
            // eq → eq → order → limit → maybeSingle, read for the push url.
            if (table === 'signup_requests' && !opts?.head) {
              if (h.pendingThrows) throw new Error('lookup failed');
              h.pendingFilters.push([col, val]);
              const chain = {
                eq: (c: string, v: unknown) => { h.pendingFilters.push([c, v]); return chain; },
                order: () => chain,
                limit: () => chain,
                maybeSingle: async () => ({ data: h.pendingError ? null : h.pending, error: h.pendingError }),
              };
              return chain;
            }
            if (table === 'signup_requests') {
              if (h.countThrows) throw new Error('count failed');
              h.countFilter = [col, val];
              return Promise.resolve({ count: h.count, error: null });
            }
            h.athleteFilter = [col, val];
            return { maybeSingle: async () => ({ data: h.athlete, error: null }) };
          },
        }),
      }),
    };
  },
}));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: h.notifyStaff }));
vi.mock('@/lib/email', () => ({ notifyAdminNewSignupRequest: h.mail }));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => h.isTest }));

import { announceSignupRequest, queuePendingStravaSignup } from '@/lib/signup-queue';

const ID = 'athlete-1';
const REAL = 'dana@example.com';
const SYNTHETIC = 'strava_1234@strava.madregot.local';
const alert = () => h.notifyStaff.mock.calls[0][0] as StaffAlert;

let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  Object.assign(h, {
    inserted: [],
    insertError: null,
    insertThrows: false,
    clientThrows: false,
    countThrows: false,
    count: 3,
    countFilter: null,
    pending: { id: 'req-7' },
    pendingError: null,
    pendingThrows: false,
    pendingFilters: [],
    athlete: { name: 'Dana Example', email: REAL },
    athleteFilter: null,
    isTest: false,
    order: [],
  });
  h.notifyStaff.mockReset().mockImplementation(async () => { h.order.push('push'); });
  h.mail.mockReset().mockImplementation(async () => { h.order.push('mail'); });
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => errorLog.mockRestore());

describe('queuePendingStravaSignup', () => {
  const queue = (over: Partial<Parameters<typeof queuePendingStravaSignup>[0]> = {}) =>
    queuePendingStravaSignup({ athleteId: ID, email: REAL, stravaName: 'Dana S', ...over });

  it('writes one pending request tied to the athlete, marked as a Strava sign-in', async () => {
    expect(await queue()).toEqual({ queued: true });
    expect(h.inserted).toEqual([
      { table: 'signup_requests', row: { email: REAL, status: 'pending', athlete_id: ID, source: 'strava-login' } },
    ]);
  });

  it('announces a request with a real address at once, passing the group and Strava name on', async () => {
    h.athlete = null;
    await queue({ groupName: 'Group 2' });
    expect(h.notifyStaff).toHaveBeenCalledTimes(1);
    expect(h.mail).toHaveBeenCalledExactlyOnceWith({ email: REAL, name: 'Dana S', groupName: 'Group 2' });
  });

  it('stores a synthetic address but announces nothing yet', async () => {
    expect(await queue({ email: SYNTHETIC })).toEqual({ queued: true });
    expect(h.inserted[0].row.email).toBe(SYNTHETIC);
    expect(h.order).toEqual([]);
  });

  it('treats an already open request (23505) as queued, silently', async () => {
    h.insertError = { code: '23505' };
    expect(await queue()).toEqual({ queued: true });
    expect(h.order).toEqual([]);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it.each(['42P01', '23503', undefined])('reports any other insert error (%s) as not queued and announces nothing', async (code) => {
    h.insertError = { code, message: 'refused' };
    expect(await queue()).toEqual({ queued: false });
    expect(h.order).toEqual([]);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it.each(['insertThrows', 'clientThrows'] as const)('never throws into the sign-in (%s)', async (failure) => {
    h[failure] = true;
    await expect(queue()).resolves.toEqual({ queued: false });
    expect(h.order).toEqual([]);
  });

  it('stays queued when the announcement fails', async () => {
    h.notifyStaff.mockRejectedValue(new Error('push down'));
    expect(await queue()).toEqual({ queued: true });
  });
});

describe('announceSignupRequest', () => {
  const announce = (over: Partial<Parameters<typeof announceSignupRequest>[0]> = {}) =>
    announceSignupRequest({ athleteId: ID, email: REAL, ...over });

  it('pushes first, then emails', async () => {
    await announce();
    expect(h.order).toEqual(['push', 'mail']);
  });

  it('sends a management alert to the entry queue, tagged per person', async () => {
    await announce({ email: SYNTHETIC });
    expect(alert()).toMatchObject({
      kind: 'signup_request',
      url: '/dashboard/entry-queue?at=mine&request=req-7',
      tag: `signup-request-${SYNTHETIC}`,
      category: 'management',
      actorAthleteId: ID,
    });
  });

  it("adds this athlete's open request id to the url, read pending-only", async () => {
    h.pending = { id: 'a b/7' };
    await announce();
    expect(alert().url).toBe('/dashboard/entry-queue?at=mine&request=a%20b%2F7');
    expect(h.pendingFilters).toEqual([['athlete_id', ID], ['status', 'pending']]);
  });

  it.each([
    ['no open request', () => { h.pending = null; }],
    ['a lookup error', () => { h.pendingError = { code: '42P01' }; }],
    ['a lookup that throws', () => { h.pendingThrows = true; }],
  ])('keeps the old url on %s, and still pushes and emails', async (_label, arrange) => {
    arrange();
    await announce();
    expect(alert().url).toBe('/dashboard/entry-queue?at=mine');
    expect(h.order).toEqual(['push', 'mail']);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('counts only pending requests and reads only this athlete', async () => {
    await announce();
    expect(h.countFilter).toEqual(['status', 'pending']);
    expect(h.athleteFilter).toEqual(['id', ID]);
    expect(alert().copy('en').body).toBe('Dana Example · 3 requests waiting for approval');
  });

  it('reads an unknown pending count as one person waiting', async () => {
    h.count = null;
    await announce();
    expect(alert().copy('en').body).toBe('Dana Example is waiting for approval');
  });

  it.each([
    ['the address left on the waiting screen', 'left@example.com', 'left@example.com'],
    ['the row address when none was left', null, SYNTHETIC],
    ['the row address when it is empty', '', SYNTHETIC],
  ])('emails %s', async (_label, contactEmail, expected) => {
    await announce({ email: SYNTHETIC, contactEmail });
    expect(h.mail).toHaveBeenCalledExactlyOnceWith({ email: expected, name: 'Dana Example', groupName: null });
  });

  it('never emails the approvers about a test account', async () => {
    // The push still goes to notifyStaff, which does its own test-actor filtering.
    h.isTest = true;
    await announce();
    expect(h.order).toEqual(['push']);
  });

  it('swallows and logs a failed email after the push went out', async () => {
    h.mail.mockRejectedValue(new Error('smtp down'));
    await expect(announce()).resolves.toBeUndefined();
    expect(h.notifyStaff).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it.each(['clientThrows', 'countThrows'] as const)('never throws when the database does (%s)', async (failure) => {
    h[failure] = true;
    await expect(announce()).resolves.toBeUndefined();
    expect(h.order).toEqual([]);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });
});
