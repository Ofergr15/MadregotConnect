import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  seen: 'staff' as 'owner' | 'staff' | null,
  ids: [] as string[],
  recipientCalls: 0,
}));

vi.mock('@/lib/feedback/pain-server', () => ({
  callerMaySeePain: async () => h.seen,
  painRecipientIds: async () => { h.recipientCalls += 1; return { ids: h.ids, isAcademy: false }; },
}));

import { mayFollowUp } from '@/lib/feedback/pain-followup-server';

const db = {} as never;
const caller = (over: Record<string, unknown> = {}) =>
  ({ athleteId: 'coach-1', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false, ...over }) as never;

beforeEach(() => {
  h.seen = 'staff';
  h.ids = [];
  h.recipientCalls = 0;
});

describe('mayFollowUp — who works a pain report\'s follow-up queue', () => {
  it('never the runner themself', async () => {
    h.seen = 'owner';
    expect(await mayFollowUp(db, caller({ athleteId: 'r1' }), 'r1')).toBe(false);
  });

  it('a caller with no athlete row and no super-user flag is refused', async () => {
    expect(await mayFollowUp(db, caller({ athleteId: null }), 'r1')).toBe(false);
  });

  it('someone who may not read the report is refused (not staff of that runner)', async () => {
    h.seen = null;
    expect(await mayFollowUp(db, caller(), 'r1')).toBe(false);
  });

  it('an admin or the super user is in without a routing lookup', async () => {
    expect(await mayFollowUp(db, caller({ role: 'admin', roles: ['admin'] }), 'r1')).toBe(true);
    expect(await mayFollowUp(db, caller({ athleteId: null, isSuperUser: true }), 'r1')).toBe(true);
    expect(h.recipientCalls).toBe(0);
  });

  it('an extra admin role counts, the primary role does not have to', async () => {
    expect(await mayFollowUp(db, caller({ role: 'coach', roles: ['coach', 'admin'] }), 'r1')).toBe(true);
  });

  it('a coach is in only when the alert is routed to them', async () => {
    h.ids = ['coach-1'];
    expect(await mayFollowUp(db, caller(), 'r1')).toBe(true);
    h.ids = ['coach-2'];
    expect(await mayFollowUp(db, caller(), 'r1')).toBe(false);
  });

  it('caches the recipient list per runner', async () => {
    h.ids = ['coach-1'];
    const cache = new Map<string, string[]>();
    await mayFollowUp(db, caller(), 'r1', cache);
    await mayFollowUp(db, caller(), 'r1', cache);
    expect(h.recipientCalls).toBe(1);
    expect(cache.get('r1')).toEqual(['coach-1']);
    await mayFollowUp(db, caller(), 'r2', cache);
    expect(h.recipientCalls).toBe(2);
  });
});
