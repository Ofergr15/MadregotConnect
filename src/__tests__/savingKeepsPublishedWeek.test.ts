// "שמירת שינויים" and the save before a publish never take a published week away from its runners: the planner sends
// no status, and PUT /api/plans then keeps the stored one. Synthetic data only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { withoutDraftsFor } from '@/lib/plans/scope';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/plan-builder/server', () => ({ recordLegacyPlanWrite: async () => {} }));
const { PUT } = await import('@/app/api/plans/route');

const page = readFileSync(join(process.cwd(), 'src/app/(app)/dashboard/plan/new/page.tsx'), 'utf8');
/** The body this function of the planner PUTs, built from its own source. */
function bodyOf(from: string, to: string): Record<string, unknown> {
  const fn = page.slice(page.indexOf(from), page.indexOf(to));
  expect(fn).toContain("method: 'PUT'");
  const literal = /JSON\.stringify\((\{[\s\S]*?\})\)/.exec(fn)![1];
  const week = { workouts: [{ dayOfWeek: 4, name: 'new words', steps: [] }] };
  return new Function('savedPlanId', 'groupedPlans', 'planId', 'next', `return (${literal})`)('p', week, 'p', week);
}
const SAVES: Array<[string, string, string]> = [
  ['"save changes"', 'const saveDraft = async', 'const deletePlan = async'],
  ['the save before a publish', 'const publishClipboards = async', "body: JSON.stringify({ action: 'publish' })"],
  ['an edit confirmed in the editor', 'const persistPlan = (', 'const handleWorkoutsChange = ('],
];

describe.each(SAVES)('%s', (_name, from, to) => {
  it.each(['pushed', 'partial', 'draft'])('a %s week keeps its status and gets the new words', async (status) => {
    db = createMemoryDb({ schema: { weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'] } });
    db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status, parsed_workouts: { workouts: [] }, created_at: '2026-12-19T00:00:00Z' });
    const res = await PUT(new Request('http://x/api/plans', { method: 'PUT', body: JSON.stringify(bodyOf(from, to)) }) as never);
    expect(res.status).toBe(200);
    expect(db.tables.weekly_plans[0].status).toBe(status);
    expect(JSON.stringify(db.tables.weekly_plans[0].parsed_workouts)).toContain('new words');
    expect(withoutDraftsFor(db.tables.weekly_plans as never[], false)).toHaveLength(status === 'draft' ? 0 : 1);
  });
});

it('the review sheet does not call that save a draft on a published week', () => {
  const sheet = readFileSync(join(process.cwd(), 'src/components/DayByDayReview.tsx'), 'utf8');
  expect(sheet).toContain("tp(props.published ? 'saveChanges' : 'saveDraft')");
  expect(page).toContain("published={currentPlan?.status === 'pushed' || currentPlan?.status === 'partial'}");
});
