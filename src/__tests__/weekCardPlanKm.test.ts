import { describe, expect, it } from 'vitest';
import { buildWeekCard } from '@/lib/week-story/ios-card';
import { buildWeekSummary, planHasDistances, type SummaryPlan } from '@/lib/week-story/summary';

/** The week card's planned and run km (`native_week_vs_plan`): only from a plan that names distances. */
const w = { weekStart: '2026-11-16', weekEnd: '2026-11-22' };
const plan: SummaryPlan = { plannedKm: 45, km: 36.04, sessionsPlanned: 4, sessionsDone: 3, missed: [], hasDistances: true };
const card = (p: SummaryPlan | null) => buildWeekCard(buildWeekSummary({
  window: w, runs: [{ day: '2026-11-17', km: 40, seconds: 12000 }], plan: p, records: [], packRank: null,
})!, null);

describe('week card: planned and run km', () => {
  it('sends the plan week’s own two numbers, not the Monday–Sunday km', () => {
    const c = card(plan);
    expect(c.km).toBe(40);
    expect(c.vsPlan).toMatchObject({ plannedKm: 45, ranKm: 36 });
  });

  it('a plan with only times keeps its share and sends no km', () => {
    for (const p of [{ ...plan, hasDistances: false }, { ...plan, hasDistances: undefined }]) {
      expect(card(p).vsPlan).toMatchObject({ share: 36.04 / 45, plannedKm: null, ranKm: null });
    }
  });

  it('no plan, or one with no km at all: nothing', () => {
    expect(card(null).vsPlan).toBeNull();
    expect(card({ ...plan, plannedKm: 0 }).vsPlan).toBeNull();
  });

  it('a plan has distances when a session that was asked for has them', () => {
    const s = (kmFrom: 'coach' | 'measured' | 'stated' | 'derived' | 'assumed' | 'none', kmMin = 10, optional = false) => ({ kmFrom, kmMin, optional });
    expect(planHasDistances([s('derived'), s('coach')])).toBe(true);
    expect(planHasDistances([s('measured')])).toBe(true);
    expect(planHasDistances([s('derived'), s('assumed'), s('none', 0)])).toBe(false);
    expect(planHasDistances([s('coach', 10, true), s('derived')])).toBe(false);
    expect(planHasDistances([])).toBe(false);
  });
});
