// POST /api/admin/approve: the answer says how the mail to them really went, whoever sends it. The real joiner sync runs
// here; every mail and push is stubbed. Synthetic people only, nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const h = vi.hoisted(() => ({ requestsFail: false, leftFail: false, logFail: false, mail: 'ok' as 'ok' | 'refused' | 'throws', sent: [] as string[] }));
let db: ReturnType<typeof createMemoryDb>;
const send = (kind: string) => async (u: { email: string }) => {
  if (h.mail === 'throws') throw new Error('mail is down');
  const ok = h.mail === 'ok' && !u.email.endsWith('.local');
  if (ok) h.sent.push(`${kind} ${u.email}`);
  return ok ? { ok } : { ok, code: 'secret-code', reason: `refused for ${u.email}` };
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'coach', isStaff: true, canApprove: true, isSuperUser: false, email: 'c@example.test', athleteEmail: 'c@example.test' } }),
}));
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: async () => ({ released: false, on: false }) }));
vi.mock('@/lib/email', () => ({
  notifyUserApproved: send('in'), notifyAcademyApproved: send('academy'), notifyRegistrationApproved: send('link'), notifyAdminUserApproved: async () => ({ ok: true }),
}));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => undefined }));
vi.mock('@/lib/watch/after-approval', () => ({ sendWaitingAfterApproval: () => undefined }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => undefined, deviceFromUa: () => null }));

const { POST } = await import('@/app/api/admin/approve/route');
const STAND_IN = 'strava_1@strava.madregot.local';
const approve = async (over: object) => {
  db.tables.athletes.push({
    id: 'p', name: 'Runner One', email: 'one@example.test', approved: false, approved_at: null, is_academy: false, group_id: 'g1', status: 'active',
    first_seen_at: '2026-12-01T00:00:00Z', has_garmin: false, has_strava: false, invite_token: null, ...over,
  });
  const res = await POST(new NextRequest('http://x/api/admin/approve', { method: 'POST', body: JSON.stringify({ athleteId: 'p' }) }));
  const text = await res.text();
  expect(res.status).toBe(200);
  expect(db.tables.athletes[0].approved).toBe(true);
  expect(text).not.toMatch(/secret-code|refused for/);
  const { sync } = JSON.parse(text);
  expect(Object.keys(sync).sort()).toEqual(['closedRequests', 'emailReason', 'emailed']);
  return [sync.emailed, sync.emailReason];
};
const left = (notify_email: string) => db.tables.signup_requests.push({ id: 's1', athlete_id: 'p', status: 'pending', email: STAND_IN, notify_email, created_at: '2026-12-01T00:00:00Z' });

beforeEach(() => {
  Object.assign(h, { requestsFail: false, leftFail: false, logFail: false, mail: 'ok', sent: [] });
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => {
    const s = JSON.stringify(q);
    if (h.logFail && q.table === 'email_log') return { code: '57014', message: 'timeout' };
    if (q.table !== 'signup_requests') return null;
    return (h.requestsFail && s.includes('email') && !s.includes('notify_email')) || (h.leftFail && s.includes('notify_email')) ? { code: '57014', message: 'timeout' } : null;
  } });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('signed in: the route sends the mail itself', () => {
  it('the open requests could not be read, the mail went: it went', async () => {
    h.requestsFail = true;
    expect(await approve({})).toEqual([true, null]);
    expect(h.sent).toEqual(['in one@example.test']);
  });
  it.each(['refused', 'throws'] as const)('the mail did not go (%s): the answer says so, and they are approved', async (mail) => {
    h.mail = mail;
    expect(await approve({})).toEqual([false, 'failed']);
  });
  it('through Strava: the address they left', async () => {
    left('left@example.test');
    expect(await approve({ email: STAND_IN, has_strava: true })).toEqual([true, null]);
    expect(h.sent).toEqual(['in left@example.test']);
  });
  it('through Strava, no address left', async () => {
    expect(await approve({ email: STAND_IN, has_strava: true })).toEqual([false, 'no-address']);
  });
  it('through Strava, the address they left could not be read', async () => {
    left('left@example.test'); h.leftFail = true;
    expect(await approve({ email: STAND_IN, has_strava: true })).toEqual([false, 'failed']);
  });
});

describe('an academy applicant with no watch', () => {
  const applicant = { is_academy: true, group_id: null, first_seen_at: null };
  it('sent, and not sent', async () => {
    expect(await approve(applicant)).toEqual([true, null]);
    expect(h.sent).toEqual(['academy one@example.test']);
    db.tables.athletes.length = 0; h.mail = 'refused';
    expect(await approve(applicant)).toEqual([false, 'failed']);
  });
  const strava = { ...applicant, email: STAND_IN, has_strava: true };
  it('through Strava: the address they left', async () => {
    left('left@example.test');
    expect(await approve(strava)).toEqual([true, null]);
    expect(h.sent).toEqual(['academy left@example.test']);
  });
  it('through Strava, never told and no address left', async () => {
    expect(await approve(strava)).toEqual([false, 'no-address']);
  });
  it.each(['leftFail', 'logFail'] as const)('through Strava, not readable (%s)', async (what) => {
    left('left@example.test'); h[what] = true;
    expect(await approve(strava)).toEqual([false, 'failed']);
    expect(h.sent).toEqual([]);
  });
  it('told before: no second mail, and not said to have failed', async () => {
    left('left@example.test');
    db.tables.email_log.push({ id: 'l', template: 'academy_approved', athlete_id: 'p', status: 'delivered', created_at: '2026-12-01T00:00:00Z' });
    expect(await approve({ ...applicant, email: STAND_IN, has_strava: true })).toEqual([false, null]);
    expect(h.sent).toEqual([]);
  });
});

describe('not signed in: the joiner sync sends the link, as before', () => {
  it('sent once', async () => {
    db.tables.signup_requests.push({ id: 's1', athlete_id: 'p', status: 'pending', email: 'one@example.test', created_at: '2026-12-01T00:00:00Z' });
    expect(await approve({ first_seen_at: null })).toEqual([true, null]);
    expect(h.sent).toEqual(['link one@example.test']);
  });
  it('the open requests could not be read: no mail, and the answer says so', async () => {
    h.requestsFail = true;
    expect(await approve({ first_seen_at: null })).toEqual([false, 'failed']);
    expect(h.sent).toEqual([]);
  });
});
