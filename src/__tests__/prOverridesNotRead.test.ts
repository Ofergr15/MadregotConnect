import { describe, expect, it } from 'vitest';
import { readPrOverrides } from '@/lib/prs/overrides-store';

/** The records a runner typed in. Not read is not "none": the derived time would take their place. */
const db = (error: { code: string; message: string } | null, data: unknown = null) =>
  ({ from: () => ({ select: () => ({ eq: async () => ({ data, error }) }) }) }) as unknown as Parameters<typeof readPrOverrides>[0];

describe('readPrOverrides', () => {
  it('a failed read is an error', async () => {
    await expect(readPrOverrides(db({ code: '57014', message: 'timeout' }), 'me')).rejects.toThrow('timeout');
  });
  it.each(['42P01', 'PGRST205'])('no table yet (%s): none', async (code) => {
    expect(await readPrOverrides(db({ code, message: 'no table' }), 'me')).toEqual([]);
  });
  it('read: theirs', async () => {
    const rows = [{ bucket_key: '5k', seconds: 1200, achieved_on: null, note: null, hidden: false }];
    expect(await readPrOverrides(db(null, rows), 'me')).toEqual([{ bucketKey: '5k', seconds: 1200, achievedOn: null, note: null, hidden: false }]);
  });
});
