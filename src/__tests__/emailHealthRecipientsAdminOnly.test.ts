import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ROLE-AUDIT S9 — GET /api/admin/email-health: who a failed mail was for is the admin's.
 *
 * The route stays staff-wide (the banner above the entry queue and the native ops row tell a
 * coach that mail is broken and how many sends failed), but each failure's recipients, and any
 * address inside the provider's message, go only to the primary admin, an extra-role admin and
 * the super user. A runner is still refused. The real handler runs against a fake Supabase
 * client; synthetic data only.
 */

const LOG = [
  { id: 'e-1', created_at: '2026-12-20T08:00:00Z', template: 'join-link', recipients: ['applicant@example.com'], status: 'refused', error_code: 'validation_error', error_message: 'You can only send testing emails to your own email address (owner@example.com).' },
  { id: 'e-2', created_at: '2026-12-19T08:00:00Z', template: 'welcome', recipients: ['dana@example.com', 'noy@example.com'], status: 'bounced', error_code: null, error_message: null },
  { id: 'e-3', created_at: '2026-12-18T08:00:00Z', template: 'welcome', recipients: ['ok@example.com'], status: 'sent', error_code: null, error_message: null },
];

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({ select: () => ({ gte: () => ({ order: () => ({ limit: async () => ({ data: LOG, error: null }) }) }) }) }),
  }),
}));

type Caller = { email: string; athleteId: string; isStaff: boolean; isSuperUser: boolean; role: string; roles?: readonly string[] };
let caller: Caller;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireStaffCaller: async () => ({
    denied: caller.isStaff || caller.isSuperUser ? null : new Response(JSON.stringify({ error: 'Staff access required' }), { status: 403 }),
    caller,
  }),
}));

const { GET } = await import('@/app/api/admin/email-health/route');

const as = (c: Partial<Caller> & { role: string }) => {
  caller = { email: 'me@madregot.test', athleteId: 'me', isStaff: true, isSuperUser: false, ...c };
};
type Failure = { id: string; template: string; to: string[]; status: string; message: string | null };
const read = async () => {
  const res = await GET(new Request('https://madregot.app/api/admin/email-health'));
  const text = await res.clone().text();
  return { status: res.status, text, body: (await res.json()) as { failed?: number; counts?: Record<string, number>; recent?: Failure[] } };
};

beforeEach(() => as({ role: 'coach' }));

describe('S9: staff who are not admins learn that mail failed, not who it was for', () => {
  for (const role of ['coach', 'academy_coach', 'academy_manager']) {
    it(`${role}: 200, counts and failures kept, no recipient address anywhere in the log`, async () => {
      as({ role });
      const { status, text, body } = await read();
      expect(status).toBe(200);
      expect(text).not.toContain('@example.com');
      expect(body.failed).toBe(2);
      expect(body.counts).toEqual({ refused: 1, bounced: 1, sent: 1 });
      expect(body.recent?.map((f) => [f.id, f.template, f.status, f.to])).toEqual([
        ['e-1', 'join-link', 'refused', []],
        ['e-2', 'welcome', 'bounced', []],
      ]);
      // The provider's words stay (they name the cause), the address inside them does not.
      expect(body.recent?.[0].message).toBe('You can only send testing emails to your own email address (…).');
      expect(body.recent?.[1].message).toBeNull();
    });
  }
  it('a runner is still refused outright', async () => {
    as({ role: 'runner', isStaff: false });
    expect((await read()).status).toBe(403);
  });
});

describe('S9: admins keep every recipient', () => {
  for (const [who, c] of [
    ['the primary admin', { role: 'admin' }],
    ['an extra-role admin', { role: 'coach', roles: ['coach', 'admin'] }],
    ['the super user', { role: 'runner', isStaff: false, isSuperUser: true }],
  ] as const) {
    it(who, async () => {
      as(c);
      const { status, body } = await read();
      expect(status).toBe(200);
      expect(body.recent?.map((f) => f.to)).toEqual([['applicant@example.com'], ['dana@example.com', 'noy@example.com']]);
      expect(body.recent?.[0].message).toContain('owner@example.com');
    });
  }
});
