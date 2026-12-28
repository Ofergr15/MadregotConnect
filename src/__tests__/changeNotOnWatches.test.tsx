// @vitest-environment happy-dom
// WG-03: a change published without "update the watches" read "0 sent, 0 failed" over watches that hold the week.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';
import { WEEK, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2026-12-20') }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
const { withSentBefore } = await import('@/lib/plan-builder/server');
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');

const at = (hour: number) => `2026-12-19T${String(hour).padStart(2, '0')}:00:00Z`;
/** One workout, with each pack's pace. `n`: a whole-week change (its distance). */
const body = (n: number, paces: [number, number, number] = [270, 290, 310], o: Record<string, unknown> = {}) => {
  const d = w.workout(3, 'טמפו');
  return { workouts: [{ ...d, ...o, steps: [{ ...d.steps[0], durationValue: 5000 + n, targetPaceMinPerKm: paces[0], targetPaceMaxPerKm: paces[0], group2Pace: paces[1], group3Pace: paces[2] }] }] };
};
const version = (n: number, o: Record<string, unknown> = {}) => {
  const v = { id: `v${n}`, version: n, plan_id: 'p', week_start: WEEK, athlete_id: null, state: 'superseded', published_at: at(8 + n), source: null, body: body(n), ...o };
  w.tables.weekly_plan_versions.push(v);
  return v as never;
};
const line = (athlete_id: string, version_id: string, o: Record<string, unknown> = {}) =>
  w.tables.plan_push_status.push({ athlete_id, version_id, state: 'sent', error_code: null, error: null, attempts: 1, retry_at: null, updated_at: at(12), ...o });
const before = async (v: unknown, here: string[] = []) => (await withSentBefore(w.client as never, v as never, { athletes: here.map((athleteId) => ({ athleteId })) })).before;

beforeEach(() => {
  w = watchWorld();
  w.tables.groups.forEach((g, i) => { g.name = `דבוקה ${i + 1}`; });
  w.runner('a'); w.runner('b', { group_id: 'g2' }); w.runner('c', { group_id: 'g3' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(cleanup);

describe('what the watches hold when the last change was not sent', () => {
  it('the runners who were sent an earlier version, once each, and when', async () => {
    version(1); version(2); line('a', 'v1', { updated_at: at(9) }); line('a', 'v2'); line('b', 'v1', { updated_at: at(9) });
    line('c', 'v2', { state: 'failed' });
    expect(await before(version(3, { state: 'published' }))).toEqual({ runners: 2, version: 2, at: at(12) });
  });
  it('who has a line of this version is not counted', async () => {
    version(1); line('a', 'v1');
    expect(await before(version(2, { state: 'published' }), ['a'])).toBeUndefined();
  });
  it('a first version, a week that was taken back, and one recorded from another screen: nothing is said', async () => {
    expect(await before(version(1, { state: 'unpublished' }))).toBeUndefined();
    line('a', 'v1');
    expect(await before(version(2, { state: 'published' }))).toBeUndefined();
    w.tables.weekly_plan_versions[0].state = 'superseded';
    expect(await before(version(3, { state: 'published', source: { kind: 'planner' } }))).toBeUndefined();
  });
  it('sent by another door since: nothing is said', async () => {
    version(1); line('a', 'v1');
    const v = version(2, { state: 'published' });
    w.delivery('a', 'p', 2, { created_at: at(9) });
    expect(await before(v)).toBeDefined();
    w.delivery('a', 'p', 3, { created_at: at(11) });
    expect(await before(v)).toBeUndefined();
  });
  it.each(['plan_push_status', 'workout_deliveries', 'athletes', 'groups'])('%s not read: the summary stays as it is', async (table) => {
    version(1); line('a', 'v1');
    const v = version(2, { state: 'published' });
    expect(await before(v)).toBeDefined();
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => { if (t === table) throw new Error('timeout'); return from(t); }) as never;
    expect(await before(v)).toBeUndefined();
  });
  it('a change of one pack: only that pack is counted', async () => {
    version(1, { body: body(0) }); for (const id of ['a', 'b', 'c']) line(id, 'v1');
    expect(await before(version(2, { state: 'published', body: body(0, [265, 290, 310]) }))).toEqual({ runners: 1, version: 1, at: at(12) });
  });
  it('each from the last version sent to them: a pack that was not sent its change is still counted after another pack was', async () => {
    version(1, { body: body(0) }); for (const id of ['a', 'b', 'c']) line(id, 'v1', { updated_at: at(9) });
    version(2, { body: body(0, [265, 290, 310]) }); line('a', 'v2');
    expect(await before(version(3, { state: 'published', body: body(0, [265, 285, 310]) }))).toEqual({ runners: 1, version: 1, at: at(9) });
  });
  it('changed back to what was sent, or only a mark: nothing is said', async () => {
    version(1, { body: body(0) }); for (const id of ['a', 'b', 'c']) line(id, 'v1');
    version(2, { body: body(9) });
    expect(await before(version(3, { state: 'published', body: body(0) }))).toBeUndefined();
    expect(await before(version(4, { state: 'published', body: body(0, undefined, { important: true }) }))).toBeUndefined();
  });
  it('who left the club, or is in no pack now, is not counted', async () => {
    version(1); for (const id of ['a', 'b', 'c']) line(id, 'v1');
    const v = version(2, { state: 'published' });
    expect((await before(v))?.runners).toBe(3);
    w.tables.athletes.find((x) => x.id === 'a')!.status = 'removed';
    w.tables.athletes.find((x) => x.id === 'b')!.group_id = null;
    expect((await before(v))?.runners).toBe(1);
  });
  it('a send that had nothing for the watch: compared from it, and the week is from the one before', async () => {
    version(1, { body: body(0) }); line('a', 'v1', { updated_at: at(9) });
    version(2, { body: body(5) }); line('a', 'v2', { error: 'no workout sent' });
    expect(await before(version(3, { state: 'published', body: body(5) }))).toBeUndefined();
    expect(await before(version(4, { state: 'published', body: body(6) }))).toEqual({ runners: 1, version: 1, at: at(9) });
  });
  it("another door's version came after the last send: it can't be compared, and nothing is said", async () => {
    version(1); line('a', 'v1'); version(2, { source: { kind: 'planner' } });
    expect(await before(version(3, { state: 'published' }))).toBeUndefined();
  });
  it("a trainee's own week: any change of it, while they are in the academy", async () => {
    w.runner('A', { is_academy: true, group_id: null });
    version(1, { athlete_id: 'A' }); line('A', 'v1');
    const v = version(2, { athlete_id: 'A', state: 'published' });
    expect(await before(v)).toEqual({ runners: 1, version: 1, at: at(12) });
    w.tables.athletes.find((x) => x.id === 'A')!.status = 'removed';
    expect(await before(v)).toBeUndefined();
  });
});

describe('the week page on the website', () => {
  const page = async (push: object) => {
    const v = { id: 'v2', version: 2, state: 'published', publish_at: null, body: { workouts: [] } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ week: '2026-12-20', published: v, draft: null, push: { sent: 0, failed: 0, reconnect: 0, backoff: 0, pending: 0, athletes: [], ...push } }), { status: 200 })));
    render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>);
    await screen.findByText(en.webAdmin.week.pushTitle);
  };
  it('says what the watches hold, and not "0 sent"', async () => {
    await page({ before: { runners: 12, version: 1, at: at(12) } });
    expect(screen.getByText(/not sent to the watches of 12 runners/)).toBeTruthy();
    expect(screen.queryByText(/0 sent/)).toBeNull();
  });
  it('nothing earlier: as it was', async () => {
    await page({});
    expect(screen.getByText(/0 sent/)).toBeTruthy();
  });
});
