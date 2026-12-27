// The mail after a "no" goes only for a "no" given after its switch went on (feature_enablements.set_at).
// Pressing "on" again must not move that date, or a "no" that waits for its mail is lost. Synthetic only.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const THEN = '2026-12-20T10:00:00.000Z';
const make = () => createMemoryDb({
  schema: {
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    feature_enablement_audit: ['feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
    athletes: ['id', 'name'],
  },
  unique: { feature_enablements: [['feature', 'scope_type', 'scope_id']] },
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const owner = { email: 'o@example.test', athleteId: 'own', role: 'admin', roles: ['admin'], isSuperUser: true, isStaff: true, canApprove: true, isCoreRunner: false };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: owner }) }));
const { PUT } = await import('@/app/api/features/[feature]/enablements/route');
const press = async (feature: string, enabled: boolean) => {
  const r = await PUT(new Request('https://x.test/', { method: 'PUT', body: JSON.stringify({ scopeType: 'club', enabled }) }), { params: Promise.resolve({ feature }) });
  expect(r.status).toBe(200);
  return { answered: ((await r.json()) as { setAt: string }).setAt, kept: db.tables.feature_enablements[0].set_at as string };
};
beforeEach(() => { db = make(); });
const was = (feature: string, enabled: boolean) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled, set_by: 'x', set_at: THEN });

it('on while it is on: the date stays, and the press is still in the log', async () => {
  was('signup_rejection_mail', true);
  expect(await press('signup_rejection_mail', true)).toEqual({ answered: THEN, kept: THEN });
  expect(db.tables.feature_enablement_audit).toHaveLength(1);
  expect(db.tables.feature_enablement_audit[0].set_at).not.toBe(THEN);
});
it('off and on again: a new date', async () => {
  was('signup_rejection_mail', true);
  await press('signup_rejection_mail', false);
  expect((await press('signup_rejection_mail', true)).kept > THEN).toBe(true);
});
it('every other switch as before', async () => {
  was('pause_staff_only', true);
  expect((await press('pause_staff_only', true)).kept > THEN).toBe(true);
});
