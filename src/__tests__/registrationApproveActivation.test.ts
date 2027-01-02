import { describe, expect, it, vi, beforeEach } from 'vitest';
import { COACH_ID } from '@/lib/constants';

/**
 * POST /api/admin/registrations/approve, for the applicant who is ALREADY signed in.
 *
 * A Strava sign-in creates its own athlete row and queues itself (see
 * src/lib/signup-queue.ts), so by the time the coach taps Approve the person has a
 * working login and a name — they are sitting on the waiting screen. The route used
 * to treat every approval identically: mint a token, mail /join/{token}, leave them
 * 'invited'. For this applicant all three are wrong. The address on the row is ours
 * (strava_1234@strava.madregot.local), so the mail bounces and the queue reports a
 * delivery problem; and /join would only ask them for a name they already gave and a
 * group this approval just set.
 *
 * These pin the two halves that must stay apart: connected → activated outright and
 * pushed, form applicant → 'invited' and mailed, exactly as before.
 */

type Update = { table: string; patch: Record<string, unknown> };
let updates: Update[];
let inserted: Array<{ table: string; row: Record<string, unknown> }>;
/** Rows the fake DB answers with, matched on the eq() filters. */
let rows: Record<string, Array<Record<string, unknown>>>;
let mailedTo: string[];
let pushes: Array<Record<string, unknown>>;

// Nobody here waits for the academy too: that question has its own test (alsoAcademy.test.ts).
vi.mock('@/lib/academy/also-academy', () => ({ askWhereFirst: async () => null }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const find = () => (rows[table] || []).find((r) => filters.every(([c, v]) => r[c] === v)) || null;
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (col: string, val: unknown) => { filters.push([col, val]); return chain; },
        or: () => chain,
        not: () => chain,
        maybeSingle: () => Promise.resolve({ data: find(), error: null }),
        single: () => Promise.resolve({ data: find(), error: null }),
        insert: (row: Record<string, unknown>) => {
          inserted.push({ table, row });
          (rows[table] ||= []).push({ ...row, id: `new-${table}` });
          return chain;
        },
        update: (patch: Record<string, unknown>) => {
          updates.push({ table, patch });
          return chain;
        },
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(res),
      };
      return chain;
    },
  }),
}));

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({
    ok: true as const,
    user: { email: 'grosfeldofer@gmail.com', athleteId: 'admin-1', role: 'admin', canApprove: true },
  }),
  authError: (r: { status: number; error: string }) =>
    new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));

vi.mock('@/lib/email', () => ({
  notifyRegistrationApproved: vi.fn(async ({ email }: { email: string }) => {
    mailedTo.push(email);
    return { ok: true as const };
  }),
}));

vi.mock('@/lib/push', () => ({
  notifyAthlete: vi.fn(async (p: Record<string, unknown>) => { pushes.push(p); }),
}));

let release: { calls: unknown[]; answer: () => { on: boolean; released: boolean } };
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: async (who: unknown) => { release.calls.push(who); return release.answer(); } }));

const { POST } = await import('@/app/api/admin/registrations/approve/route');

const GROUP = 'group-1';
const approve = (more: object = {}) =>
  POST(new Request('https://example.test/api/admin/registrations/approve', {
    method: 'POST',
    body: JSON.stringify({ id: 'req-1', action: 'approve', groupId: GROUP, ...more }),
  }));

const athleteUpdate = () => updates.find((u) => u.table === 'athletes')?.patch;

beforeEach(() => {
  release = { calls: [], answer: () => ({ on: true, released: true }) };
  updates = [];
  inserted = [];
  mailedTo = [];
  pushes = [];
  rows = {
    signup_requests: [{ id: 'req-1', email: 'dana@gmail.com', status: 'pending', group_id: null, athlete_id: null }],
    groups: [{ id: GROUP, name: 'דבוקה 1', coach_id: COACH_ID }],
    athletes: [],
  };
});

describe('approving somebody who signed in with Strava', () => {
  beforeEach(() => {
    // What signup-queue.ts leaves behind: a real account, a synthetic address, and
    // the link from the request back to it.
    rows.signup_requests[0].email = 'strava_98765@strava.madregot.local';
    rows.signup_requests[0].athlete_id = 'athlete-strava';
    rows.athletes = [{ id: 'athlete-strava', name: 'דנה כהן', strava_auth: 'enc:...' }];
  });

  it('lets them in outright instead of leaving them invited', async () => {
    const res = await approve();
    expect(await res.json()).toMatchObject({ ok: true, status: 'approved', activated: true });
    // Somebody who was removed and signed up again is back: no leaving date any more.
    expect(athleteUpdate()).toMatchObject({ approved: true, status: 'active', group_id: GROUP, removed_at: null });
  });

  it('adopts the existing row — it must not create a second athlete', async () => {
    await approve();
    expect(inserted.filter((i) => i.table === 'athletes')).toHaveLength(0);
  });

  it('pushes them the approval rather than mailing a synthetic address', async () => {
    const res = await approve();
    expect(mailedTo).toEqual([]);
    // 'no-address' and not a failure: the queue must not show a delivery problem to
    // go and fix when nothing needed sending.
    expect(await res.json()).toMatchObject({ emailed: false, emailReason: 'no-address' });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ athleteId: 'athlete-strava', kind: 'approval', url: '/feed' });
    // ⚠️ No category, deliberately. This is the one notification a just-approved
    // account gets, and a muted management/social preference must not eat it.
    expect(pushes[0].category).toBeUndefined();
  });
});

describe('approving somebody who filled in the form', () => {
  it('creates the athlete, keeps them invited, and mails the join link', async () => {
    const res = await approve();
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, activated: false, emailed: true });
    expect(body.joinUrl).toContain(`/join/${body.inviteToken}`);
    expect(inserted.find((i) => i.table === 'athletes')?.row).toMatchObject({
      email: 'dana@gmail.com',
      status: 'invited',
      approved: true,
      group_id: GROUP,
    });
    expect(mailedTo).toEqual(['dana@gmail.com']);
    // No push: there is no account signed in anywhere to receive it.
    expect(pushes).toEqual([]);
  });

  it('does not activate an adopted row that has no way to sign in', async () => {
    // Same collision path as the Strava case, minus the credential: they exist
    // (some other door made the row) but still owe us a watch, so 'active' here
    // would end the onboarding before it started.
    rows.athletes = [{ id: 'athlete-form', email: 'dana@gmail.com', name: null, strava_auth: null }];
    rows.signup_requests[0].athlete_id = 'athlete-form';

    const res = await approve();
    expect(await res.json()).toMatchObject({ activated: false, emailed: true });
    expect(athleteUpdate()).toMatchObject({ approved: true });
    expect(athleteUpdate()).not.toHaveProperty('status');
    expect(athleteUpdate()).not.toHaveProperty('removed_at');
    expect(pushes).toEqual([]);
  });
});

describe('the one-time session on the status poll', () => {
  const linkPatch = () =>
    updates.filter((u) => u.table === 'signup_requests').map((u) => u.patch).find((p) => 'athlete_id' in p);

  it('is left for the applicant when the approval creates their account', async () => {
    await approve();
    expect(linkPatch()).toMatchObject({ athlete_id: 'new-athletes' });
    expect(linkPatch()).not.toHaveProperty('status_grant_used_at');
  });

  it('is marked used when the approval takes over an account that already existed', async () => {
    rows.athletes = [{ id: 'athlete-form', email: 'dana@gmail.com', name: null, strava_auth: null }];
    rows.signup_requests[0].athlete_id = 'athlete-form';
    await approve();
    expect(linkPatch()).toMatchObject({ athlete_id: 'athlete-form' });
    expect(typeof linkPatch()?.status_grant_used_at).toBe('string');
  });
});

describe('the address on the approver\'s screen', () => {
  it('changed since: 409, and nothing is written or mailed', async () => {
    const res = await approve({ shownEmail: 'old@gmail.com', release: true });
    expect([res.status, (await res.json()).error]).toEqual([409, 'request-changed']);
    expect([updates, inserted, mailedTo, release.calls]).toEqual([[], [], [], []]);
  });
  it.each([['the same', { shownEmail: 'dana@gmail.com' }], ['not sent, an older screen', {}]])('%s: approved', async (_n, more) => {
    expect((await approve(more)).status).toBe(200);
    expect(mailedTo).toEqual(['dana@gmail.com']);
  });
});

describe('a maintenance window', () => {
  const withRow = () => { rows.athletes = [{ id: 'row-1', email: 'dana@gmail.com', name: 'Dana', strava_auth: null }]; rows.signup_requests[0].athlete_id = 'row-1'; };
  it('asked for, on somebody who had a row: they are let through, and the answer says so', async () => {
    withRow();
    expect(await (await approve({ release: true })).json()).toMatchObject({ ok: true, released: true, maintenance: true });
    expect(release.calls).toEqual([{ id: 'row-1', email: 'dana@gmail.com' }]);
  });
  it('not asked for, or nobody had a row: as before', async () => {
    expect(await (await approve({ release: true })).json()).not.toHaveProperty('released');
    rows.signup_requests[0].status = 'pending'; withRow();
    expect(await (await approve()).json()).not.toHaveProperty('released');
    expect(release.calls).toEqual([]);
  });
  it('the release fails: the approval stands', async () => {
    withRow();
    release.answer = () => { throw new Error('down'); };
    const res = await approve({ release: true });
    expect([res.status, await res.json()]).toEqual([200, expect.objectContaining({ status: 'approved', released: false, emailed: true })]);
  });
});
