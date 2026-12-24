import { describe, expect, it } from 'vitest';
import { assessWorkout, buildPlannedWorkout } from '@/lib/academy/adherence';
import { dayCards } from '@/lib/academy/day-cards';
import { todayCard } from '@/lib/academy/trainee-today';
import { gridCells } from '@/lib/coach/team-grid';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

/**
 * Item 134: the day card of the trainee's home and the day cell of the coach's grid carry both
 * ends of a range the coach wrote, in new optional fields. Everything they said before stays.
 */
const DAY = '2026-12-20', TODAY = '2026-12-24';
const steps: WorkoutStep[] = [{ order: 1, type: 'active', durationType: 'distance', durationValue: 13_000, targetType: 'pace', targetPaceMinPerKm: 360, targetPaceMaxPerKm: 360 }];
const km = (min?: number, max?: number, extra: Partial<ParsedWorkout> = {}): ParsedWorkout => ({ dayOfWeek: 0, name: 'קלה', distanceMinKm: min, distanceMaxKm: max, steps, ...extra });
const ctx = { date: DAY, referenceSec: 300, drawAtSec: 300, onWatch: false, expectedLoad: null, done: false };
const cell = (w: ParsedWorkout) => gridCells([DAY], TODAY, [assessWorkout(buildPlannedWorkout(w, DAY), null)], [])[0];

describe("the trainee's day card", () => {
  it('a written range adds both ends in metres and changes nothing else', () => {
    const { plannedMinM, plannedMaxM, ...rest } = todayCard(km(8, 13), ctx);
    expect([plannedMinM, plannedMaxM]).toEqual([8000, 13_000]);
    expect(rest).toEqual(todayCard(km(), ctx));
    expect(todayCard(km(12.5, 6.2), ctx)).toMatchObject({ plannedMinM: 6200, plannedMaxM: 12_500 });
  });
  it('one number, or no km written, adds no field', () => {
    for (const w of [km(), km(10), km(10, 10)]) {
      const c = todayCard(w, ctx);
      expect(c).not.toHaveProperty('plannedMinM');
      expect(c).not.toHaveProperty('plannedMaxM');
    }
  });
  it('the km ends do not wait for a test, unlike the time', () => {
    expect(todayCard(km(8, 13), { ...ctx, ownPace: false })).toMatchObject({ plannedMinM: 8000, plannedMaxM: 13_000, durationSec: null });
  });
  it("comes through the day cards of the trainee's own week", () => {
    const { cards } = dayCards({
      dates: [DAY], athleteId: 'a1', groupId: null, groupNames: new Map(), laneRefs: { 1: 300, 2: 300, 3: 300 } as never, tests: [], onWatch: new Set(), doneOn: () => false,
      planRows: [{ week_start_date: DAY, athlete_id: 'a1', parsed_workouts: { workouts: [km(8, 13)] } }],
    });
    expect(cards[DAY]).toMatchObject({ plannedMinM: 8000, plannedMaxM: 13_000 });
  });
});

describe("the coach's day cell", () => {
  it('a written range adds both ends in km beside the middle', () => {
    expect(cell(km(8, 13))).toMatchObject({ kind: 'planned', plannedKm: 10.5, plannedKmMin: 8, plannedKmMax: 13 });
    expect(cell(km(8, 13, { optional: true }))).toMatchObject({ optional: true, plannedKmMin: 8, plannedKmMax: 13 });
  });
  it('one number, no km written and a day with nothing planned add no field', () => {
    const rest = gridCells([DAY], TODAY, [], [])[0];
    for (const c of [cell(km(10, 10)), cell(km(10)), cell(km()), rest]) {
      expect(c).not.toHaveProperty('plannedKmMin');
      expect(c).not.toHaveProperty('plannedKmMax');
    }
  });
});
