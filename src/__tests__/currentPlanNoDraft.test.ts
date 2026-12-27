import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { shiftWeekStart } from '@/lib/utils';
import { createMemoryDb } from './helpers/memory-db';

/** P-02: GET /api/public/current-plan (no session) answered the coach's unsent draft. */
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
const { GET } = await import('@/app/api/public/current-plan/route');
const { recordLegacyPlanWrite, unpublish } = await import('@/lib/plan-builder/server');

const THIS = getDisplayWeekStart(new Date());
const LAST = shiftWeekStart(THIS, -1);
const OLDER = shiftWeekStart(THIS, -2);
const list = (name: string, pace: number) => ({ workouts: [{ dayOfWeek: 2, name, description: '', steps: [{ type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace }] }] });
const packs = (name: string) => ({ group1: list(name, 240), group2: list(name, 250), group3: list(name, 260) });
let n = 0;
const week = (start: string, status: string, name: string, over: Record<string, unknown> = {}) => {
  const row = { id: `p${++n}`, coach_id: COACH_ID, athlete_id: null, week_start_date: start, status, parsed_workouts: packs(name), created_at: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`, ...over };
  db.tables.weekly_plans.push(row);
  return row;
};
const get = async () => { const r = await GET(); return { status: r.status, plan: (await r.json()).plan }; };
const nameOf = (plan: { parsed_workouts: ReturnType<typeof packs> } | null) => plan?.parsed_workouts.group1.workouts[0].name;
/** A week sent from the web planner, then saved there again as a draft: the row is overwritten. */
const sentThenDraft = async (sentBody: unknown = packs('sent')) => {
  const row = week(THIS, 'pushed', 'sent', { parsed_workouts: sentBody });
  await recordLegacyPlanWrite(db.client as never, { weekStart: THIS, athleteId: null, parsed: sentBody, status: 'pushed', planId: row.id, kind: 'pwa' });
  Object.assign(row, { status: 'draft', parsed_workouts: packs('secret') });
  return row;
};

beforeEach(() => {
  n = 0;
  db = createMemoryDb({ schema: {
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'published_by', 'publish_at', 'publish_opts', 'created_by', 'created_at', 'source', 'version', 'body'],
  } });
});

describe('GET /api/public/current-plan never answers a draft', () => {
  it('this week is a draft that was never sent: last week, not marked current', async () => {
    week(LAST, 'pushed', 'last');
    week(THIS, 'draft', 'secret');
    const { plan } = await get();
    expect(nameOf(plan)).toBe('last');
    expect(plan).toMatchObject({ week_start_date: LAST, is_current: false });
  });

  it('an older draft is skipped too, and only drafts is no plan', async () => {
    week(LAST, 'draft', 'secret');
    expect((await get())).toEqual({ status: 200, plan: null });
    week(OLDER, 'partial', 'older');
    expect(nameOf((await get()).plan)).toBe('older');
  });

  it('a sent row and a newer draft row of the same week: the sent one', async () => {
    week(THIS, 'pushed', 'sent');
    week(THIS, 'draft', 'secret');
    const { plan } = await get();
    expect(nameOf(plan)).toBe('sent');
    expect(plan.is_current).toBe(true);
  });

  it('a draft saved in the builder leaves the sent week as it is', async () => {
    const row = week(THIS, 'pushed', 'sent');
    db.tables.weekly_plan_versions.push({ id: 'd', plan_id: row.id, state: 'draft', week_start: THIS, athlete_id: null, version: 2, body: list('secret', 240), source: null });
    expect(nameOf((await get()).plan)).toBe('sent');
  });

  it('a draft saved over the sent week: the version that was sent, every pack at its own pace', async () => {
    week(LAST, 'pushed', 'last');
    await sentThenDraft();
    const { plan } = await get();
    expect(nameOf(plan)).toBe('sent');
    expect(plan).toMatchObject({ week_start_date: THIS, is_current: true });
    const pace = (g: 'group1' | 'group2' | 'group3') => plan.parsed_workouts[g].workouts[0].steps[0].targetPaceMinPerKm;
    expect([pace('group1'), pace('group2'), pace('group3')]).toEqual([240, 250, 260]);
    expect(JSON.stringify(plan)).not.toContain('secret');
  });

  it('a week taken back in the builder: last week', async () => {
    week(LAST, 'pushed', 'last');
    const row = week(THIS, 'pushed', 'sent');
    await recordLegacyPlanWrite(db.client as never, { weekStart: THIS, athleteId: null, parsed: packs('sent'), status: 'pushed', planId: row.id, kind: 'pwa' });
    await unpublish(db.client as never, THIS);
    expect(row.status).toBe('draft');
    expect(nameOf((await get()).plan)).toBe('last');
  });

  it('the sent version kept only pack 1 (the packs had different sessions): last week, not pack 1 for everybody', async () => {
    week(LAST, 'pushed', 'last');
    await sentThenDraft({ ...packs('sent'), group3: { workouts: [...list('sent', 260).workouts, ...list('extra', 260).workouts] } });
    expect(nameOf((await get()).plan)).toBe('last');
  });

  it('a deleted week is not brought back from its version', async () => {
    week(LAST, 'pushed', 'last');
    await sentThenDraft();
    db.tables.weekly_plans.pop();
    expect(nameOf((await get()).plan)).toBe('last');
  });

  it("a trainee's personal week is never the club's", async () => {
    week(THIS, 'pushed', 'personal', { athlete_id: 'someone' });
    expect((await get()).plan).toBeNull();
  });
});
