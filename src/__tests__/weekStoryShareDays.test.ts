import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WeekStory } from '@/lib/week-story/server';

/** GET /api/week-story: the days whose hidden stats the story and its share answer go by. Synthetic data only. */
const SUNDAY = '2026-12-20';
let runs: Array<{ start_time: string; hiddenFields: string[] }> = [];
let down = false;
const story = {
  athleteId: 'me', window: { weekStart: '2026-12-13', weekEnd: '2026-12-19' }, long: null, quality: null, workouts: [], workout: null,
  numbers: { km: 40, runs: 4, seconds: 12_000, records: [{ label: '10 ק״מ', seconds: 2730, previous: null }] },
} as unknown as WeekStory;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let from = '', before = '';
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'not']) q[m] = () => q;
      q.gte = (_c: string, v: string) => { from = v; return q; };
      q.lt = (_c: string, v: string) => { before = v; return q; };
      q.maybeSingle = async () => ({ data: { default_hidden_fields: [] }, error: null });
      q.limit = async () => (down || table !== 'feed_items'
        ? { data: null, error: { code: '57014' } }
        : { data: runs.filter((r) => r.start_time >= from && r.start_time < before).map((r) => ({ payload: { hiddenFields: r.hiddenFields } })), error: null });
      return q;
    },
  }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'me', isStaff: false, isSuperUser: true, role: 'admin' } }),
}));
vi.mock('@/lib/week-story/server', () => ({ loadWeekStory: async () => story, loadWeekSummary: async () => null, weekPictureLine: async () => ({}) }));

const { GET } = await import('@/app/api/week-story/route');
const { maskWeekStory, shareHiddenSet } = await import('@/lib/share/mask');

/** The list each of the two answers carries, and the record's time in a story drawn by it. */
const both = async () => {
  const read = async (q: string) => (await GET(new Request(`https://x.test/api/week-story?${q}`))).json();
  const lists: string[][] = [(await read('at=2026-12-19')).story.shareHidden, (await read('mode=share&from=2026-12-06&to=2026-12-19')).hidden];
  return lists.map((list) => ({ list: [...list].sort(), record: maskWeekStory(story, shareHiddenSet(list)).numbers.records[0].seconds }));
};

beforeEach(() => { runs = []; down = false; });

describe('the days the hidden stats are read for', () => {
  it('the day after the week counts, in the story and in the share answer', async () => {
    runs = [{ start_time: `${SUNDAY}T07:00:00`, hiddenFields: ['heart_rate'] }];
    expect(await both()).toEqual([{ list: ['heart_rate'], record: 2730 }, { list: ['heart_rate'], record: 2730 }]);
    // A stored pace on that day is ignored (31.12.2026).
    runs = [{ start_time: `${SUNDAY}T07:00:00`, hiddenFields: ['pace'] }];
    expect(await both()).toEqual([{ list: [], record: 2730 }, { list: [], record: 2730 }]);
  });
  it('two days after does not, and nothing hidden leaves the time', async () => {
    runs = [{ start_time: '2026-12-21T07:00:00', hiddenFields: ['heart_rate'] }, { start_time: `${SUNDAY}T07:00:00`, hiddenFields: [] }];
    expect(await both()).toEqual([{ list: [], record: 2730 }, { list: [], record: 2730 }]);
  });
  it('a list that was not read hides heart rate and calories (pace is no longer in the set)', async () => {
    down = true;
    const all = { list: ['calories', 'heart_rate'], record: 2730 };
    expect(await both()).toEqual([all, all]);
  });
});
