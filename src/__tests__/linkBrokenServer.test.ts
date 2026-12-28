import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { garminLinkBrokenCopy } from '@/lib/notifications/copy';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';

/** Task 137d, against rows: a trainee's Garmin link broke. Who hears of it, once for each break, and never at night. */
vi.setConfig({ testTimeout: 60_000 });
const at = (t: string, day = '2026-12-24') => new Date(`${day}T${t}:00+02:00`);
const NOW = at('10:02');
const [COACH, OTHER, MANAGER, LEFT, NOA, EYAL, GIL, WELL] = Array.from({ length: 8 }, uid);
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let failRead: ((q: { table: string; op?: string; columns?: string; filters: string[] }) => boolean) | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
type Result = { subscriptions: number; delivered: number | null; lost?: true; unsure?: true };
const pushes: Array<{ athleteId: string; url: string; title: string; body: string }> = [];
let answer: Result | Error | null = null;
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; url: string; copy: (l: 'he') => { title: string; body: string } }): Promise<Result> => {
    if (answer instanceof Error) throw answer;
    if (answer?.lost && !answer.unsure) return answer;
    pushes.push({ athleteId: o.athleteId, url: o.url, ...o.copy('he') });
    return answer ?? { subscriptions: 1, delivered: 1 };
  },
}));
const { brokenSince, linkSeenTag, runLinkBrokenPush } = await import('@/lib/academy/link-broken-server');
const { tickLedger } = await import('@/lib/cron/tick-ledger');
/** One check, as it is. */
const check = (now = NOW) => { vi.setSystemTime(now); return runLinkBrokenPush(db.client as never, now, tickLedger(db.client as never, () => {})); };
/** Somebody in the club synced five minutes ago, and every break was seen two hours ago. */
const run = (now = NOW) => {
  row(WELL).garmin_last_sync_at = new Date(now.getTime() - 5 * 60_000).toISOString();
  for (const a of db.tables.athletes) {
    const since = brokenSince({ id: String(a.id), has_garmin: !!a.garmin_auth, garmin_last_sync_at: a.garmin_last_sync_at as string, garmin_auth_failed_at: a.garmin_auth_failed_at as string }, now.getTime());
    const url = since && `#ledger:${linkSeenTag(String(a.id), since)}`;
    if (url && !db.tables.scheduled_notifications.some((n) => n.url === url)) db.tables.scheduled_notifications.push({ id: uid(), url, kind: 'training_before', status: 'sent', last_sent_at: new Date(now.getTime() - 2 * 3_600_000).toISOString() });
  }
  return check(now);
};
const written = () => db.tables.scheduled_notifications.filter((n) => !String(n.url).startsWith('#ledger:link-seen:'));
const person = (id: string, more: object) => db.tables.athletes.push({ id, name: 'N', coach_id: COACH_ID, approved: true, status: 'active', role: 'runner', extra_roles: [], ...more });
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const flag = (scope_type = 'club', scope_id = '*') => db.tables.feature_enablements.push({ feature: 'coach_garmin_link_broken', scope_type, scope_id, enabled: true });
/** Refused since 05:00, last worked at 04:55. */
const BROKEN = { garmin_last_sync_at: '2026-12-24T02:55:00.000Z', garmin_auth_failed_at: '2026-12-24T03:00:00.000Z' };
const FINE = { garmin_last_sync_at: '2026-12-24T07:55:00.000Z', garmin_auth_failed_at: null };

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  clearYouthCache(); failRead = null; answer = null; pushes.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, unique: { scheduled_notifications: [['id']] }, fail: (q) => (failRead?.(q) ? { code: '57014', message: 'timeout' } : null) });
  db.tables.scheduled_notifications ??= [];
  for (const [id, role] of [[COACH, 'academy_coach'], [OTHER, 'academy_coach'], [MANAGER, 'academy_manager'], [LEFT, 'runner']]) person(id, { role, is_academy: false });
  person(NOA, { is_academy: true, academy_coach_id: COACH, garmin_auth: 'x', ...BROKEN });
  person(EYAL, { is_academy: true, academy_coach_id: OTHER, garmin_auth: 'x', ...FINE });
  person(GIL, { is_academy: true, academy_coach_id: null, garmin_auth: 'x', ...FINE });
  person(WELL, { is_academy: false, garmin_auth: 'x', ...FINE });
});

describe('who hears', () => {
  it('switch off: nobody, and nothing is written', async () => {
    expect(await run()).toBe(0);
    expect(pushes).toEqual([]);
    expect(written()).toEqual([]);
  });

  it("only the trainee's own coach, with a count and no name", async () => {
    flag();
    expect(await run()).toBe(1);
    expect(pushes).toEqual([{ athleteId: COACH, url: `/dashboard/academy/week?athleteId=${NOA}`, ...garminLinkBrokenCopy('he', { count: 1 }) }]);
  });

  it('on for another coach only: this one hears nothing, and nothing is kept for later', async () => {
    flag('athlete', OTHER);
    expect(await run()).toBe(0);
    expect(written()).toEqual([]);
  });

  it('several at once are one message, on the today tab', async () => {
    flag(); Object.assign(row(EYAL), { ...BROKEN, academy_coach_id: COACH });
    expect(await run()).toBe(1);
    expect(pushes).toMatchObject([{ athleteId: COACH, url: '/dashboard/academy?tab=today', body: expect.stringContaining('2') }]);
  });

  it('no coach, or a coach who left the staff: nobody, not the manager either', async () => {
    flag(); row(NOA).academy_coach_id = LEFT; Object.assign(row(GIL), BROKEN);
    expect(await run()).toBe(0);
  });

  it('nobody under 21', async () => {
    flag(); row(NOA).is_youth = true;
    expect(await run()).toBe(0);
  });

  it.each(['academy_teams', 'academy_online'])('both tracks: %s', async (track) => {
    flag(); row(NOA).academy_track = track;
    expect(await run()).toBe(1);
  });
});

describe('what a broken link is', () => {
  it.each([
    ['disconnected on purpose', { garmin_auth: null, garmin_last_sync_at: null, garmin_auth_failed_at: null }],
    ['refused for less than two hours', { garmin_last_sync_at: '2026-12-24T06:55:00Z', garmin_auth_failed_at: '2026-12-24T07:00:00Z' }],
    ['quiet for two days', { garmin_last_sync_at: '2026-12-22T09:00:00Z', garmin_auth_failed_at: null }],
  ])('%s: not told', async (_n, link) => {
    flag(); Object.assign(row(NOA), link);
    expect(await run()).toBe(0);
  });

  it('quiet for more than three days: told', async () => {
    flag(); Object.assign(row(NOA), { garmin_last_sync_at: '2026-12-20T09:00:00Z', garmin_auth_failed_at: null });
    expect(await run()).toBe(1);
  });

  it('Garmin was down: everybody refused, last good sync 2.5 hours ago. Nobody is told, also not while the links heal', async () => {
    flag();
    const all = [NOA, EYAL, GIL, WELL];
    for (const id of all) Object.assign(row(id), { garmin_last_sync_at: '2026-12-24T05:32:00.000Z', garmin_auth_failed_at: '2026-12-24T05:37:00.000Z' });
    expect(await check()).toBe(0);
    expect(db.tables.scheduled_notifications).toEqual([]);
    // It is back: one synced, the others are tried within the hour.
    Object.assign(row(WELL), { garmin_last_sync_at: at('11:00').toISOString(), garmin_auth_failed_at: null });
    expect(await check(at('11:02'))).toBe(0);
    for (const id of all) Object.assign(row(id), { garmin_last_sync_at: at('11:58').toISOString(), garmin_auth_failed_at: null });
    expect(await check(at('12:02'))).toBe(0);
    expect(await check(at('13:02'))).toBe(0);
    expect(pushes).toEqual([]);
  });

  it("one person's link: seen at 10:00, told at 12:00", async () => {
    flag();
    const alive = (t: string) => { row(WELL).garmin_last_sync_at = at(t).toISOString(); };
    expect(await check()).toBe(0);
    alive('10:57'); expect(await check(at('11:02'))).toBe(0);
    alive('11:57'); expect(await check(at('12:02'))).toBe(1);
    alive('12:57'); expect(await check(at('13:02'))).toBe(0);
  });
});

describe('once for each break', () => {
  it('the next hours and days say nothing; repaired and broken again is told again', async () => {
    flag();
    expect(await run()).toBe(1);
    expect(await run(at('11:02'))).toBe(0);
    // Connected again without one good sync, and refused again: the same break.
    row(NOA).garmin_auth_failed_at = '2026-12-24T10:00:00.000Z';
    for (const id of [EYAL, GIL, WELL]) row(id).garmin_last_sync_at = '2026-12-25T07:55:00.000Z';
    expect(await run(at('10:02', '2026-12-25'))).toBe(0);
    // It worked at 08:00 and was refused at 08:30.
    Object.assign(row(NOA), { garmin_last_sync_at: '2026-12-25T06:00:00.000Z', garmin_auth_failed_at: '2026-12-25T06:30:00.000Z' });
    expect(await run(at('12:02', '2026-12-25'))).toBe(1);
    expect(pushes).toHaveLength(2);
  });

  it('two servers at the same moment: one message', async () => {
    flag();
    const sent = await Promise.all([run(), run()]);
    expect(sent.sort()).toEqual([0, 1]);
    expect(pushes).toHaveLength(1);
  });

  it('it surely did not arrive: the next hour tries again. It may have arrived: it does not', async () => {
    flag();
    answer = { subscriptions: 1, delivered: 0, lost: true };
    expect(await run()).toBe(0);
    answer = new Error('before the push');
    expect(await run(at('11:02'))).toBe(0);
    answer = { subscriptions: 1, delivered: 0, lost: true, unsure: true };
    expect(await run(at('12:02'))).toBe(1);
    answer = null;
    expect(await run(at('13:02'))).toBe(0);
    expect(pushes).toHaveLength(1);
  });
});

it.each(['23:02', '03:02', '08:57', '20:02'])('at %s nothing is sent; the morning tells it', async (t) => {
  flag();
  expect(await run(at(t))).toBe(0);
  expect(written()).toEqual([]);
  expect(await run(at('10:02', '2026-12-25'))).toBe(1);
});

it.each([
  ['the switches', (q: { table: string }) => q.table === 'feature_enablements'],
  ['the people', (q: { table: string }) => q.table === 'athletes'],
  ['the last syncs', (q: { table: string; columns?: string }) => q.table === 'athletes' && !!q.columns?.includes('garmin_auth_failed_at')],
  ['the coaches', (q: { table: string }) => q.table === 'academy_trainee_coaches'],
  ['who is under 21', (q: { table: string; columns?: string; filters: string[] }) => q.table === 'athletes' && !!(q.columns?.includes('is_youth') || q.filters.some((f) => f.includes('is_youth')))],
  ['the ledger', (q: { table: string }) => q.table === 'scheduled_notifications'],
])('%s not read: nothing is sent', async (_n, fails) => {
  flag(); failRead = fails;
  await run().catch(() => 0);
  expect(pushes).toEqual([]);
  failRead = null; clearYouthCache();
  expect(await run(at('11:02'))).toBe(1);
});
