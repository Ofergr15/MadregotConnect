import { describe, expect, it } from 'vitest';
import { hrZones, paceRangesOf } from '@/lib/me/my-data';

describe('my data', () => {
  it('five zones of the max heart rate, none without a plausible one', () => {
    expect(hrZones(190)?.map((z) => [z.fromBpm, z.toBpm])).toEqual([[95, 114], [114, 133], [133, 152], [152, 171], [171, 190]]);
    expect(hrZones(null)).toBeNull();
    expect(hrZones(300)).toBeNull();
  });
  it('pace ranges are thirds of the runs, and none with too few', () => {
    expect(paceRangesOf([300, 310])).toBeNull();
    const r = paceRangesOf([240, 250, 260, 270, 280, 290, 300, 310, 320, 330, 340, 350]);
    expect(r?.runs).toBe(12);
    expect(r?.fast.fromSecPerKm).toBe(240);
    expect(r?.easy.toSecPerKm).toBe(350);
    expect(r!.fast.toSecPerKm).toBe(r!.steady.fromSecPerKm);
  });
});
