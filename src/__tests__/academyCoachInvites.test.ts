import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { hashToken, inviteState, maskEmail, normalizeEmail } from '@/lib/academy/coach-invite';

// ── in-memory academy_coach_invites + athletes ───────────────────────────────
type Row = Record<string, unknown>;
let invites: Row[] = [];
let missingTable = false;
const athletes: Row[] = [{ id: 'coach-1', name: 'דנה המאמנת' }, { id: 'coach-2', name: 'יוסי' }];
let seq = 0;

function builder(table: string) {
  const rows = () => (table === 'athletes' ? athletes : invites);
  const filters: Array<(r: Row) => boolean> = [];
  let op: 'select' | 'insert' | 'update' = 'select';
  let payload: Row = {};
  let one: 'single' | 'maybe' | null = null;
  let max = Infinity;
  const run = () => {
    if (missingTable && table === 'academy_coach_invites') return { data: null, error: { code: '42P01' } };
    if (op === 'insert') {
      const r = { id: `inv-${++seq}`, created_at: new Date().toISOString(), accepted_at: null, accepted_athlete_id: null, revoked_at: null, ...payload };
      invites.push(r);
      return { data: one ? r : [r], error: null };
    }
    let hit = rows().filter((r) => filters.every((f) => f(r)));
    if (op === 'update') { hit.forEach((r) => Object.assign(r, payload)); }
    hit = hit.slice(0, max);
    if (one) return { data: hit[0] ?? null, error: null };
    return { data: hit, error: null };
  };
  const b: Record<string, unknown> = {
    select: () => b,
    insert: (p: Row) => { op = 'insert'; payload = p; return b; },
    update: (p: Row) => { op = 'update'; payload = p; return b; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
    order: () => b,
    limit: (n: number) => { max = n; return b; },
    single: () => { one = 'single'; return Promise.resolve(run()); },
    maybeSingle: () => { one = 'maybe'; return Promise.resolve(run()); },
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));

const sendEmail = vi.fn();
vi.mock('@/lib/email/send', () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));

let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));

const COACH = { athleteId: 'coach-1', email: 'dana@club.test', isStaff: true, isSuperUser: false, role: 'academy_coach' };
const COACH2 = { athleteId: 'coach-2', email: 'yossi@club.test', isStaff: true, isSuperUser: false, role: 'academy_coach' };
const CLUB_COACH = { athleteId: 'cc', email: 'c@club.test', isStaff: true, isSuperUser: false, role: 'coach' };
const TRAINEE = { athleteId: 'new-1', email: 'Noa@Example.com', isStaff: false, isSuperUser: false, role: 'runner' };
const OTHER = { athleteId: 'new-2', email: 'eve@example.com', isStaff: false, isSuperUser: false, role: 'runner' };

let invitesRoute: typeof import('@/app/api/academy/coach-invites/route');
let joinRoute: typeof import('@/app/api/academy/coach-invites/join/route');
beforeAll(async () => {
  invitesRoute = await import('@/app/api/academy/coach-invites/route');
  joinRoute = await import('@/app/api/academy/coach-invites/join/route');
}, 120_000);
beforeEach(() => { invites = []; missingTable = false; sendEmail.mockClear(); });

const post = (body: unknown) => invitesRoute.POST(new Request('http://x/api/academy/coach-invites', { method: 'POST', body: JSON.stringify(body) }));
const join = (token: unknown) => joinRoute.POST(new Request('http://x/api/academy/coach-invites/join', { method: 'POST', body: JSON.stringify({ token }) }));
const tokenOf = (url: string) => new URL(url).searchParams.get('invite')!;

describe('pure helpers', () => {
  it('emails are normalised; junk is refused', () => {
    expect(normalizeEmail('  Noa@Example.COM ')).toBe('noa@example.com');
    expect(normalizeEmail('nope')).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
  });
  it('state: accepted > revoked > expired > pending', () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(inviteState({ accepted_at: 'x', revoked_at: 'y', expires_at: future })).toBe('accepted');
    expect(inviteState({ accepted_at: null, revoked_at: 'y', expires_at: future })).toBe('revoked');
    expect(inviteState({ accepted_at: null, revoked_at: null, expires_at: '2020-01-01T00:00:00Z' })).toBe('expired');
    expect(inviteState({ accepted_at: null, revoked_at: null, expires_at: future })).toBe('pending');
  });
  it('maskEmail', () => { expect(maskEmail('noa@example.com')).toBe('n***@example.com'); });
});

describe('POST /api/academy/coach-invites — dry run', () => {
  it('an academy coach invites: row stored with the token HASH only, mail built, never sent', async () => {
    caller = COACH;
    const res = await post({ email: 'Noa@Example.com', name: 'נועה כהן', note: 'נתראה בשני' });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ dryRun: true, sent: false, refreshed: false, invite: { email: 'noa@example.com', state: 'pending', coachId: 'coach-1' } });
    expect(body.mail.to).toBe('noa@example.com');
    expect(body.mail.subject).toContain('דנה המאמנת');
    expect(body.mail.html).toContain(body.url);
    const token = tokenOf(body.url);
    expect(invites[0].token_hash).toBe(hashToken(token));
    expect(JSON.stringify(invites[0])).not.toContain(token);
    expect(JSON.stringify(body.invite)).not.toContain('token');
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it('re-inviting the same address refreshes the one row; the old link stops working', async () => {
    caller = COACH;
    const first = await (await post({ email: 'noa@example.com' })).json();
    const second = await (await post({ email: 'noa@example.com' })).json();
    expect(second.refreshed).toBe(true);
    expect(invites).toHaveLength(1);
    caller = TRAINEE;
    expect((await join(tokenOf(first.url))).status).toBe(404);
    expect((await join(tokenOf(second.url))).status).toBe(200);
  });
  it('a club coach (not academy) and a runner are refused; a bad email is 400', async () => {
    caller = CLUB_COACH;
    expect((await post({ email: 'a@b.co' })).status).toBe(403);
    caller = TRAINEE;
    expect((await post({ email: 'a@b.co' })).status).toBe(403);
    caller = COACH;
    expect((await post({ email: 'nope' })).status).toBe(400);
  });
  it('503 while migration 375 is unapplied', async () => {
    caller = COACH; missingTable = true;
    expect((await post({ email: 'a@b.co' })).status).toBe(503);
  });
});

describe('GET / DELETE — a coach sees and revokes only their own', () => {
  it('lists own invites only; another coach cannot revoke (404)', async () => {
    caller = COACH; await post({ email: 'noa@example.com' });
    caller = COACH2; await post({ email: 'eve@example.com' });
    const list = await (await invitesRoute.GET(new Request('http://x/api/academy/coach-invites'))).json();
    expect(list.invites.map((i: { email: string }) => i.email)).toEqual(['eve@example.com']);
    const danaInvite = invites.find((r) => r.coach_id === 'coach-1')!;
    const del = (id: string) => invitesRoute.DELETE(new Request(`http://x/api/academy/coach-invites?id=${id}`, { method: 'DELETE' }));
    expect((await del(danaInvite.id as string)).status).toBe(404);
    caller = COACH;
    expect((await del(danaInvite.id as string)).status).toBe(200);
    expect(danaInvite.revoked_at).toBeTruthy();
  });
});

describe('token-scoped join', () => {
  async function invite() {
    caller = COACH;
    return tokenOf((await (await post({ email: 'noa@example.com', name: 'נועה כהן' })).json()).url);
  }
  it('public GET shows only this invite: first name, masked email, coach name', async () => {
    const token = await invite();
    const res = await joinRoute.GET(new Request(`http://x/api/academy/coach-invites/join?token=${token}`));
    expect(await res.json()).toMatchObject({ state: 'pending', firstName: 'נועה', email: 'n***@example.com', coachName: 'דנה המאמנת' });
    expect((await joinRoute.GET(new Request('http://x/api/academy/coach-invites/join?token=zz'))).status).toBe(400);
    expect((await joinRoute.GET(new Request(`http://x/api/academy/coach-invites/join?token=${'0'.repeat(32)}`))).status).toBe(404);
  });
  it('the invited address accepts (case-insensitive), once; never pairs', async () => {
    const token = await invite();
    caller = TRAINEE;
    const res = await join(token);
    expect(await res.json()).toEqual({ accepted: true, coachId: 'coach-1', pairing: 'pending_manager' });
    expect(invites[0]).toMatchObject({ accepted_athlete_id: 'new-1' });
    expect((await join(token)).status).toBe(200); // same athlete again: no-op
  });
  it('a forwarded link joins nobody else', async () => {
    const token = await invite();
    caller = OTHER;
    const res = await join(token);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('email_mismatch');
    expect(invites[0].accepted_at).toBeNull();
  });
  it('expired and revoked invites are gone (410)', async () => {
    const token = await invite();
    invites[0].expires_at = '2020-01-01T00:00:00Z';
    caller = TRAINEE;
    expect((await join(token)).status).toBe(410);
    invites[0].expires_at = new Date(Date.now() + 86_400_000).toISOString();
    invites[0].revoked_at = new Date().toISOString();
    expect((await join(token)).status).toBe(410);
  });
});
