// Saving a week message: when the message already there could not be read, nothing is saved. It may have been sent.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const K = '11111111-1111-4111-8111-111111111111';
const db = createMemoryDb({ fail: (q) => (failing && q.table === 'academy_week_moments' && q.op === 'select' ? { code: '57014', message: 'timeout' } : null), schema: {
  athletes: ['id', 'coach_id', 'academy_coach_id'], academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  academy_week_moments: ['id', 'week_start', 'kind', 'author_id', 'body', 'goals', 'notes', 'updated_at', 'sent_at', 'scheduled_at'],
} });
let failing = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: K, isStaff: true } }) }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));
beforeEach(() => { vi.spyOn(console, 'error').mockReset().mockImplementation(() => {}); });

it('a sent message whose read failed is not written over', async () => {
  const sent = { id: 'm', week_start: '2026-12-20', kind: 'plan', author_id: K, body: 'as sent', goals: [], notes: {}, sent_at: '2026-12-19T16:00:00Z', scheduled_at: null };
  db.tables.academy_week_moments.push({ ...sent });
  const { PUT } = await import('@/app/api/academy/week-moments/route');
  const save = () => PUT(new Request('http://x/api/academy/week-moments', { method: 'PUT', body: JSON.stringify({ weekStart: '2026-12-20', kind: 'plan', body: 'new words' }) }));
  failing = true;
  expect((await save()).status).toBe(500);
  failing = false;
  expect((await save()).status).toBe(409);
  expect(db.tables.academy_week_moments).toEqual([expect.objectContaining(sent)]);
});
