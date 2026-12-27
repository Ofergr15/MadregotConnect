// What the app reads before a week is sent again says that days which passed are left alone
// (lib/watch/send-words.ts PAST_DAYS_STAY). That they are: watchSendOnlyAhead.test.ts.
import { expect, it, vi } from 'vitest';
import { WEEK, watchWorld } from './helpers/watch-world';

const w = watchWorld();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaff: async () => null }));
const { GET } = await import('@/app/api/plans/history/route');

it('the plan history, the list and one plan', async () => {
  const id = w.plan(null, [4], 'מועדון');
  for (const q of ['', `?planId=${id}`]) {
    const res = await GET(new Request(`http://x/api/plans/history${q}`) as never);
    expect(await res.json()).toMatchObject({ pastDaysStay: true });
  }
  expect(w.tables.weekly_plans[0].week_start_date).toBe(WEEK);
});
