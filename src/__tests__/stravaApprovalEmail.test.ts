import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A Strava sign-in must leave an email before the approvers hear about it
 * (2026-10-19): Strava gives none, so without one approving them reaches nobody.
 * POST /api/onboarding/notify-email is where that address lands, and the first
 * one is what rings the approvers.
 */
const SYNTHETIC = 'strava_1@strava.madregot.local';
let athlete: { email: string; name: string; group_id: string | null; approved: boolean };
let request: { id: string; email: string; notify_email: string | null } | null;
const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
const inserts: Array<Record<string, unknown>> = [];

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { athleteId: 'a1' } }),
  authError: () => new Response('no', { status: 401 }),
}));
// The change record the hourly limit counts: `at` in ms, only the rows of a real change.
let changes: Array<{ athleteId: string; at: number }> = [];
let countFails = false;
let recordFails = false;
let approvedMeanwhile = false;
vi.mock('@/lib/onboarding/events', () => ({
  recordOnbEvent: async (e: { step: string; athleteId: string; meta: { changed?: boolean } }) => {
    if (recordFails) return false;
    if (approvedMeanwhile) athlete.approved = true;
    if (e.step === 'notify_email_left' && e.meta.changed) changes.push({ athleteId: e.athleteId, at: Date.now() });
    return true;
  },
  deviceFromUa: () => 'phone',
}));
const announce = vi.fn(async () => undefined);
vi.mock('@/lib/signup-queue', () => ({ announceSignupRequest: (...a: unknown[]) => announce(...(a as [])) }));
const received = vi.fn(async () => ({ ok: true }));
vi.mock('@/lib/email', () => ({ notifyRegistrationReceived: (...a: unknown[]) => received(...(a as [])) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      if (table === 'onboarding_events') {
        const f: Record<string, unknown> = {};
        const q: Record<string, unknown> = {
          select: () => q,
          eq: (k: string, v: unknown) => { f[k] = v; return q; },
          gt: (_k: string, v: string) => { f.since = Date.parse(v); return q; },
          then: (ok: (r: unknown) => unknown) => {
            const n = changes.filter((c) => c.athleteId === f.athlete_id && c.at > Number(f.since)).length;
            const right = f.step === 'notify_email_left' && f['meta->>changed'] === 'true';
            return Promise.resolve(countFails || !right ? { count: null, error: { message: 'down' } } : { count: n, error: null }).then(ok);
          },
        };
        return q;
      }
      Object.assign(chain, {
        select: self, eq: self, order: self, limit: self, not: self,
        maybeSingle: async () => ({
          data: table === 'athletes' ? { ...athlete } : table === 'signup_requests' ? request : { id: 'g3', name: 'Group 3' },
          error: null,
        }),
        update: (values: Record<string, unknown>) => {
          updates.push({ table, values });
          if (table === 'signup_requests' && request) request = { ...request, ...values } as typeof request;
          return { eq: async () => ({ error: null }) };
        },
        insert: async (row: Record<string, unknown>) => { inserts.push(row); return { error: null }; },
      });
      return chain;
    },
  }),
}));

const { GET, POST } = await import('@/app/api/onboarding/notify-email/route');
const post = (body: unknown) => POST(new Request('http://x/api/onboarding/notify-email', { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  athlete = { email: SYNTHETIC, name: 'Omer Weisman', group_id: null, approved: false };
  request = { id: 'r1', email: SYNTHETIC, notify_email: null };
  updates.length = 0; inserts.length = 0; announce.mockClear(); received.mockClear();
  changes = []; countFails = false; recordFails = false; approvedMeanwhile = false;
});

describe('the email a Strava sign-in leaves', () => {
  it('is asked for while missing', async () => {
    const d = await (await GET(new Request('http://x'))).json();
    expect(d).toMatchObject({ needed: true, email: null });
  });

  it('is not asked for when the row already has a real address', async () => {
    athlete.email = 'omer@gmail.com';
    expect(await (await GET(new Request('http://x'))).json()).toMatchObject({ needed: false });
  });

  it('first save: stored on the request, "we got it" sent to it, approvers told once', async () => {
    const res = await post({ email: ' Omer.W@Gmail.com ', groupId: 'g3' });
    expect(res.status).toBe(200);
    expect(updates).toContainEqual({ table: 'signup_requests', values: { notify_email: 'omer.w@gmail.com' } });
    // The group they picked, on their own unplaced row; never the address.
    expect(updates).toContainEqual({ table: 'athletes', values: { group_id: 'g3' } });
    expect(updates.some((u) => u.table === 'athletes' && 'email' in u.values)).toBe(false);
    expect(received).toHaveBeenCalledWith({ email: 'omer.w@gmail.com', name: 'Omer Weisman', athleteId: 'a1', via: 'strava' });
    expect(await res.json()).toMatchObject({ ok: true, saved: true, mailed: true });
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce.mock.calls[0]).toEqual([expect.objectContaining({ contactEmail: 'omer.w@gmail.com', groupName: 'Group 3' })]);
  });

  it('fixing the address re-sends "we got it" but does not ring the approvers again', async () => {
    request!.notify_email = 'omer.w@gmial.com';
    await post({ email: 'omer.w@gmail.com' });
    expect(received).toHaveBeenCalledTimes(1);
    expect(announce).not.toHaveBeenCalled();
  });

  it('refuses something that is not an address, and the synthetic kind', async () => {
    expect((await post({ email: 'nope' })).status).toBe(400);
    expect((await post({ email: SYNTHETIC })).status).toBe(400);
    expect(announce).not.toHaveBeenCalled();
  });

  it('opens a request when there is none, so they are not invisible', async () => {
    request = null;
    await post({ email: 'omer.w@gmail.com' });
    expect(inserts[0]).toMatchObject({ athlete_id: 'a1', status: 'pending', source: 'strava-login', notify_email: 'omer.w@gmail.com' });
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('approved with no open request: says it was not saved, writes and sends nothing, and is not asked for', async () => {
    athlete.approved = true;
    request = null;
    const res = await post({ email: 'omer.w@gmail.com', groupId: 'g3' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, saved: false, error: 'already-approved' });
    expect([updates, inserts]).toEqual([[], []]);
    expect(received).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    expect(await (await GET(new Request('http://x'))).json()).toMatchObject({ needed: false });
  });

  it('approved with a request still open: the address is saved on it, with no mail and no alert', async () => {
    athlete.approved = true;
    expect(await (await post({ email: 'omer.w@gmail.com' })).json()).toMatchObject({ ok: true, saved: true });
    expect(request?.notify_email).toBe('omer.w@gmail.com');
    expect(received).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('how many times the address may change', () => {
  const to = (n: number) => post({ email: `runner${n}@example.com` });
  const mailed = () => received.mock.calls.map((c) => (c as unknown as [{ email: string }])[0].email);

  it('five changes an hour are saved and mailed; the sixth is refused with a sentence, saves nothing and mails nobody', async () => {
    for (let i = 1; i <= 5; i++) expect((await to(i)).status).toBe(200);
    expect(mailed()).toHaveLength(5);
    const res = await to(6);
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, saved: false, error: 'too-many' });
    expect(body.message).toMatch(/[֐-׿]/);
    expect(request?.notify_email).toBe('runner5@example.com');
    expect(mailed()).toHaveLength(5);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('an hour later the address can be fixed again', async () => {
    changes = Array.from({ length: 5 }, () => ({ athleteId: 'a1', at: Date.now() - 61 * 60_000 }));
    expect((await to(1)).status).toBe(200);
    expect(mailed()).toEqual(['runner1@example.com']);
  });

  it("somebody else's changes do not count", async () => {
    changes = Array.from({ length: 9 }, () => ({ athleteId: 'a2', at: Date.now() }));
    expect((await to(1)).status).toBe(200);
    expect(mailed()).toHaveLength(1);
  });

  it('the same address again mails nobody, does not count, and still answers at the limit', async () => {
    for (let i = 1; i <= 5; i++) await to(i);
    const res = await to(5);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ saved: true, mailed: false });
    expect(mailed()).toHaveLength(5);
    expect(changes).toHaveLength(5);
  });

  it('a count that could not be read: saved, approvers told, no mail', async () => {
    countFails = true;
    const res = await to(1);
    expect(await res.json()).toMatchObject({ ok: true, saved: true, mailed: false });
    expect(request?.notify_email).toBe('runner1@example.com');
    expect(received).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('a change that could not be recorded is not mailed either, or it would never be counted', async () => {
    recordFails = true;
    expect(await (await to(1)).json()).toMatchObject({ saved: true, mailed: false });
    expect(received).not.toHaveBeenCalled();
  });

  it('approved while the address was being saved: saved, but no "we got it" and no alert after the approval', async () => {
    approvedMeanwhile = true;
    expect(await (await to(1)).json()).toMatchObject({ saved: true, mailed: false });
    expect(received).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });

  it('ten at once: never more than five mails', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => to(i)));
    expect(received.mock.calls.length).toBeLessThanOrEqual(5);
  });
});
