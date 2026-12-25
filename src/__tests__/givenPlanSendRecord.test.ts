// A club week with no version and no delivery left is still "sent" by its watch send record, also when only days of it were sent.
import { beforeEach, expect, it, vi } from 'vitest';
import { WEEK, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
const { splitGivenPlans } = await import('@/lib/plans/given-plan');

const at = '2026-12-19T00:00:00Z';
const line = (ok: boolean, over = {}) => ({ name: 'x', ok, at, ...over });
const day = (ok: boolean) => ({ 2: { ok, at, run: 'r' } });
const given = async (record: object) => {
  w.tables.app_settings.push({ key: 'week_watch_results', value: JSON.stringify({ [WEEK]: { at, by: 'x', runners: {}, ...record } }), updated_at: at });
  return (await splitGivenPlans(w.client as never, w.tables.weekly_plans as never)).given.length === 1;
};
beforeEach(() => { w = watchWorld(); w.plan(null, [2], 'x', { status: 'draft' }); });

it.each([
  ['two runners got the week', { runners: { a: line(true), b: line(true) } }, true],
  ['two got a day of it', { days: { a: day(true), b: day(true) } }, true],
  ['two had the week and miss a day now', { runners: { a: line(false, { had: true }), b: line(false, { had: true }) } }, true],
  ['one runner, in both places', { runners: { a: line(true) }, days: { a: day(true) } }, false],
  ['nobody got the day', { days: { a: day(false), b: day(false) } }, false],
])('%s', async (_case, record, sent) => { expect(await given(record)).toBe(sent); });
