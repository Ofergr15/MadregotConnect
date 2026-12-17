import { describe, it, expect } from 'vitest';
import { splitIntoGroups, mergeGroupsToUnified, applyUnifiedEditsToGroups } from '../splitGroups';
import type { ParsedWeeklyPlan, WorkoutStep } from '../types';

function step(overrides: Partial<WorkoutStep> = {}): WorkoutStep {
  return { order: 1, type: 'interval', durationType: 'time', durationValue: 45, targetType: 'pace', ...overrides };
}

const ladder = (notes: string, min: number): WorkoutStep =>
  step({ targetPaceMinPerKm: min, targetPaceMaxPerKm: min, notes });

function basePlan(): ParsedWeeklyPlan {
  return { workouts: [{ dayOfWeek: 2, name: 'Intervals', description: 'old', steps: [ladder('3:20 (3:30) ((3:40))', 200)] }] };
}

describe('applyUnifiedEditsToGroups', () => {
  it('keeps each group\'s own clipboard artifacts and overwrites name, description and steps', () => {
    const existing = splitIntoGroups(basePlan());
    existing.group1.workouts[0].clipboardImageUrl = 'g1.png';
    existing.group2.workouts[0].clipboardImageUrl = 'g2.png';
    existing.group3.workouts[0].clipboardText = 'g3 text';

    const unified = mergeGroupsToUnified(existing);
    unified.workouts[0].name = 'Renamed';
    unified.workouts[0].description = 'new';
    unified.workouts[0].steps = [ladder('3:00 (3:10) ((3:20))', 180)];

    const next = applyUnifiedEditsToGroups(existing, unified);
    expect(next.group1.workouts[0].clipboardImageUrl).toBe('g1.png');
    expect(next.group2.workouts[0].clipboardImageUrl).toBe('g2.png');
    expect(next.group3.workouts[0].clipboardText).toBe('g3 text');
    for (const g of [next.group1, next.group2, next.group3]) {
      expect(g.workouts[0].name).toBe('Renamed');
      expect(g.workouts[0].description).toBe('new');
    }
    expect(next.group1.workouts[0].steps[0].targetPaceMinPerKm).toBe(180);
    expect(next.group2.workouts[0].steps[0].targetPaceMinPerKm).toBe(190);
    expect(next.group3.workouts[0].steps[0].targetPaceMinPerKm).toBe(200);
  });

  it('does not mutate the existing plans', () => {
    const existing = splitIntoGroups(basePlan());
    const snapshot = JSON.parse(JSON.stringify(existing));
    const unified = mergeGroupsToUnified(existing);
    unified.workouts[0].name = 'Other';
    applyUnifiedEditsToGroups(existing, unified);
    expect(existing).toEqual(snapshot);
  });

  it('gives a workout added in the unified editor a fresh three-way split', () => {
    const existing = splitIntoGroups(basePlan());
    const unified = mergeGroupsToUnified(existing);
    unified.workouts.push({ dayOfWeek: 4, name: 'Tempo', steps: [ladder('4:00 (4:10) ((4:20))', 240)] });

    const next = applyUnifiedEditsToGroups(existing, unified);
    expect(next.group1.workouts).toHaveLength(2);
    expect(next.group1.workouts[1].steps[0].targetPaceMinPerKm).toBe(240);
    expect(next.group2.workouts[1].steps[0].targetPaceMinPerKm).toBe(250);
    expect(next.group3.workouts[1].steps[0].targetPaceMinPerKm).toBe(260);
    expect(next.group3.workouts[1].name).toBe('Tempo');
  });

  it('drops a workout removed in the unified editor from all three groups', () => {
    const plan = basePlan();
    plan.workouts.push({ dayOfWeek: 4, name: 'Tempo', steps: [ladder('4:00', 240)] });
    const existing = splitIntoGroups(plan);
    const unified = mergeGroupsToUnified(existing);
    unified.workouts = unified.workouts.slice(0, 1);

    const next = applyUnifiedEditsToGroups(existing, unified);
    expect(next.group1.workouts).toHaveLength(1);
    expect(next.group2.workouts).toHaveLength(1);
    expect(next.group3.workouts).toHaveLength(1);
  });

  it('is a no-op on steps when the unified plan is unedited', () => {
    const existing = splitIntoGroups(basePlan());
    const next = applyUnifiedEditsToGroups(existing, mergeGroupsToUnified(existing));
    expect(next).toEqual(existing);
  });
});
