import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));

import { paceReadinessOf, zoneCurrent } from '../coach-tools-build';
import { ZONE_INTENSITY, resolveIntensity } from '../library';
import type { ReadinessRead } from '../readiness-server';

const centre = (T: number, z: keyof typeof ZONE_INTENSITY) => {
  const { min, max } = resolveIntensity(T, ZONE_INTENSITY[z]);
  return Math.round((min + max) / 2);
};

describe('zoneCurrent', () => {
  it('is each kind\'s zone centre for the test threshold when nothing was adjusted', () => {
    const T = 270;
    expect(zoneCurrent(T, {})).toEqual({
      reps: centre(T, 'interval'),
      tempo: centre(T, 'tempo'),
      easy: centre(T, 'easy'),
    });
  });

  it('adds the update in force per kind (negative = faster)', () => {
    const T = 270;
    const base = zoneCurrent(T, {});
    const adj = zoneCurrent(T, { reps: -5, easy: 8 });
    expect(adj.reps).toBe(base.reps! - 5);
    expect(adj.easy).toBe(base.easy! + 8);
    expect(adj.tempo).toBe(base.tempo);
  });

  it('orders the zones: reps faster than tempo faster than easy', () => {
    const z = zoneCurrent(270, {});
    expect(z.reps!).toBeLessThan(z.tempo!);
    expect(z.tempo!).toBeLessThan(z.easy!);
  });
});

describe('paceReadinessOf', () => {
  const read = (over: Record<string, unknown> = {}) => ({
    inputs: {
      pmcToday: { form: -12 },
      bandKey: 'working',
      rhr: { streak: { flag: false }, range: { low: 48, high: 56 } },
      pain7: false,
      feelFace: 3,
      ...over,
    },
    gender: 'F',
  }) as unknown as ReadinessRead;

  it('maps the readiness inputs to the pace screen\'s fields', () => {
    expect(paceReadinessOf(read())).toEqual({
      form: -12, bandKey: 'working', rhrFlag: false, rhrKnown: true, pain: false, feelKey: 'trainee.feel.faces.3', gender: 'F',
    });
  });

  it('says nothing about what it does not know yet', () => {
    const r = paceReadinessOf(read({ pmcToday: null, rhr: { streak: { flag: true }, range: null }, feelFace: null, pain7: true }));
    expect(r).toMatchObject({ form: null, rhrFlag: true, rhrKnown: false, pain: true, feelKey: null });
  });

  it('keeps a feel face of 0 (the weakest answer) instead of dropping it', () => {
    expect(paceReadinessOf(read({ feelFace: 0 })).feelKey).toBe('trainee.feel.faces.0');
  });
});
