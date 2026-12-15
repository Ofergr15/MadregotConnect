import { describe, expect, it } from 'vitest';
import { workPaceOf } from '@/lib/academy/work-pace';

type Verdict = Parameters<typeof workPaceOf>[0];
type Efforts = NonNullable<Parameters<typeof workPaceOf>[1]>;

const rep = (o: Record<string, unknown>) => ({ graded: true, type: 'interval', actualPace: 270, plannedPaceMin: 265, plannedPaceMax: 275, ...o });
const verdict = (reps: unknown[]) => ({ reps }) as unknown as Verdict;
const efforts = (requirements: unknown[]) => ({ requirements }) as unknown as Efforts;

describe('workPaceOf', () => {
  it('averages graded interval/active reps and takes the band from the first', () => {
    const v = verdict([rep({ actualPace: 270 }), rep({ type: 'active', actualPace: 275, plannedPaceMin: 260 })]);
    expect(workPaceOf(v, null)).toEqual({ actual: 273, min: 265, max: 275 });
  });

  it('ignores warm-ups, ungraded reps and reps without a pace', () => {
    const v = verdict([
      rep({ type: 'warmup', actualPace: 400 }),
      rep({ graded: false }),
      rep({ actualPace: null }),
      rep({ plannedPaceMin: null }),
      rep({ actualPace: 300 }),
    ]);
    expect(workPaceOf(v, null)).toEqual({ actual: 300, min: 265, max: 275 });
  });

  it('falls back to the min when the planned max is missing', () => {
    expect(workPaceOf(verdict([rep({ plannedPaceMax: null })]), null)?.max).toBe(265);
  });

  it('uses the first verifiable non-warm-up effort requirement when no rep qualifies', () => {
    const e = efforts([
      { verifiable: true, stepType: 'warmup', paces: [400], paceMin: 390, paceMax: 410 },
      { verifiable: false, stepType: 'interval', paces: [250], paceMin: 1, paceMax: 2 },
      { verifiable: true, stepType: 'interval', paces: [], paceMin: 1, paceMax: 2 },
      { verifiable: true, stepType: 'interval', paces: [250, 255], paceMin: 245, paceMax: 255 },
    ]);
    expect(workPaceOf(verdict([]), e)).toEqual({ actual: 253, min: 245, max: 255 });
  });

  it('returns null with no evidence', () => {
    expect(workPaceOf(verdict([]), null)).toBeNull();
    expect(workPaceOf(verdict([]), efforts([]))).toBeNull();
  });
});
