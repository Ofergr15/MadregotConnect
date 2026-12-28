import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { lintHebrewCopy } from '@/lib/i18n/he-copy-lint';
import { isGroupSend } from '@/lib/notifications/send-approval-kinds';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Item 153: the leader of a pack hears how many of their own pack missed several runs in a row. Thursday 2026-12-24, 10:00 in
 * Israel. The pack's week asked for runs on Sunday, Tuesday and Wednesday.
 */
vi.setConfig({ testTimeout: 60_000 });
const NOW = new Date('2026-12-24T10:02:00+02:00');
const LATER = new Date('2026-12-24T10:07:00+02:00');
const WEEK = '2026-12-20';
const [PACK, OTHER_PACK, LEADER, OTHER_LEADER, A, B, C, TRAINEE] = Array.from({ length: 8 }, uid);
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let failTable: string | null = null;
let failColumn: string | null = null;
/** Whose line of the ledger is not written. */
let failTag: string[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
interface Sent { athleteId: string; kind: string; url: string; category?: string; title: string; body: string }
const pushes: Sent[] = [];
const failing = new Set<string>();
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: Omit<Sent, 'title' | 'body'> & { copy: (l: 'he') => { title: string; body: string } }) => {
    if (failing.has(o.athleteId)) throw new Error('down');
    pushes.push({ athleteId: o.athleteId, kind: o.kind, url: o.url, category: o.category, ...o.copy('he') });
    return { subscriptions: 1, delivered: 1 };
  },
}));

const { runMissedStreakLeadersPush } = await import('@/lib/academy/missed-streak-leaders-server');
const { tickLedger } = await import('@/lib/cron/tick-ledger');
const push = (now = NOW) => {
  const ledger = tickLedger(db.client as never, () => {});
  return runMissedStreakLeadersPush(db.client as never, now, { ...ledger, claimFired: async (tag) => !failTag.some((id) => tag.includes(`${LEADER}:${id}`)) && ledger.claimFired(tag) });
};
const run = (dayOfWeek: number) => ({ dayOfWeek, name: 'ריצה קלה', description: '', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000 }] });
const club = (week = WEEK) => db.tables.weekly_plans.push({
  id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: week, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts: [run(0), run(2), run(3)] } as never),
});
const ran = (athlete_id: string, day: string) => db.tables.athlete_activities.push({
  id: uid(), athlete_id, start_time: `${day}T06:00:00Z`, distance: 8000, duration: 2800, moving_duration: 2800, average_pace: 350, activity_type: 'running', source: 'garmin',
});
const runner = (id: string, name: string, group_id: string, more: object = {}) => db.tables.athletes.push({
  id, name, group_id, coach_id: COACH_ID, is_academy: false, approved: true, status: 'active', role: 'runner', extra_roles: [], has_garmin: true, garmin_auth: 'x', garmin_last_sync_at: '2026-12-24T06:12:00Z', ...more,
});
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const leads = (athlete_id: string, pack_id: string) => db.tables.pack_leaders.push({ athlete_id, pack_id });
const flag = (feature: string, enabled = true, scope_type = 'club', scope_id = '*') => db.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled });
const setting = (on: boolean) => { db.tables.academy_settings.length = 0; db.tables.academy_settings.push({ coach_id: COACH_ID, settings: { missedStreak: { on, count: 3 } } }); };
const added = () => pushes.map((p) => [p.athleteId, Number(/(?:בדבוקה|יחד): (\d+)/.exec(p.body)?.[1])]);

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  vi.setSystemTime(NOW);
  clearYouthCache();
  failTable = null; failColumn = null; failTag = []; failing.clear(); pushes.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, unique: { scheduled_notifications: [['id']] }, fail: (q) => (q.table === failTable || (!!failColumn && q.columns?.includes(failColumn)) ? { code: '57014', message: 'timeout' } : null) });
  db.tables.groups.push({ id: PACK, name: 'דבוקה 1', coach_id: COACH_ID }, { id: OTHER_PACK, name: 'דבוקה 2', coach_id: COACH_ID });
  runner(LEADER, 'Lead', PACK); runner(OTHER_LEADER, 'Lead2', OTHER_PACK);
  runner(A, 'Avi', PACK); runner(B, 'Bar', PACK); runner(C, 'Chen', OTHER_PACK);
  runner(TRAINEE, 'Tal', PACK, { is_academy: true });
  leads(LEADER, PACK); leads(OTHER_LEADER, OTHER_PACK);
  club();
});
const allOn = () => { setting(true); flag('missed_streak_leaders'); flag('pack_leader_status'); };

describe('the message', () => {
  beforeEach(allOn);

  it('one a leader, a count of their own pack, without names; not themselves and not an academy trainee', async () => {
    expect(await push()).toBe(2);
    expect(added().sort()).toEqual([[LEADER, 2], [OTHER_LEADER, 1]].sort());
    for (const p of pushes) {
      expect(p).toMatchObject({ kind: 'missed_streak_leader', category: 'coach', url: `/dashboard?packWeek=${p.athleteId === LEADER ? PACK : OTHER_PACK}` });
      expect(`${p.title} ${p.body}`).not.toMatch(/Avi|Bar|Chen|Tal|Lead/);
      expect(lintHebrewCopy(`${p.title} ${p.body}`)).toEqual([]);
    }
  });

  it('injured, on a break, under 21, waiting to be approved, or data that stopped: left out, and not a word of it', async () => {
    Object.assign(row(A), { availability: 'injured' });
    runner(uid(), 'P', PACK, { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: '2026-12-22', until: '2026-12-28' }) });
    runner(uid(), 'Y', PACK, { is_youth: true });
    runner(uid(), 'U', PACK, { extra_roles: ['u21'] });
    runner(uid(), 'W', PACK, { approved: false });
    runner(uid(), 'S', PACK, { garmin_last_sync_at: '2026-12-21T06:00:00Z' });
    await push();
    const mine = pushes.find((p) => p.athleteId === LEADER)!;
    expect(added()).toContainEqual([LEADER, 1]);
    expect(mine.body).toBe('3 או יותר ברצף השבוע · נוספו היום בדבוקה: 1. הפירוט ב״השבוע של הדבוקה״');
  });

  it('a run closes it, and a race this week or last week is no miss', async () => {
    ran(A, '2026-12-23');
    db.tables.athlete_races.push({ id: uid(), athlete_id: B, name: 'R', race_date: '2026-12-18' });
    await push();
    expect(added()).toEqual([[OTHER_LEADER, 1]]);
  });

  it('once a day, and once for a streak; a new one after a run is told', async () => {
    await push();
    expect(await push(LATER)).toBe(0);
    vi.setSystemTime(new Date('2026-12-25T10:02:00+02:00'));
    expect(await push(new Date('2026-12-25T10:02:00+02:00'))).toBe(0);
    expect(pushes).toHaveLength(2);
    ran(A, '2026-12-26'); club('2026-12-27');
    for (const a of db.tables.athletes) a.garmin_last_sync_at = '2026-12-31T06:00:00Z';
    pushes.length = 0;
    vi.setSystemTime(new Date('2026-12-31T10:02:00+02:00'));
    await push(new Date('2026-12-31T10:02:00+02:00'));
    expect(added()).toEqual([[LEADER, 1]]);
  });

  it('two packs: still one message', async () => {
    leads(LEADER, OTHER_PACK);
    await push();
    // The other pack's leader is one of its runners, and is counted by this one.
    expect(added().filter(([id]) => id === LEADER)).toEqual([[LEADER, 4]]);
    const { title, body, url } = pushes.find((p) => p.athleteId === LEADER)!;
    expect(url).toBe('/dashboard'); // one count of both: no page of one pack shows it all
    expect(body).toBe('3 או יותר ברצף השבוע · נוספו היום בכל הדבוקות שלך יחד: 4. הפירוט ב״השבוע של הדבוקה״ של כל דבוקה');
    expect(lintHebrewCopy(`${title} ${body}`)).toEqual([]);
    expect(`${title} ${body}`).not.toContain('קבוצה');
  });

  const theirUrl = () => pushes.filter((p) => p.athleteId === LEADER).map((p) => p.url);
  it.each([['the first', PACK, () => { ran(C, '2026-12-23'); ran(OTHER_LEADER, '2026-12-23'); }, 2], ['the second', OTHER_PACK, () => { ran(A, '2026-12-23'); ran(B, '2026-12-23'); }, 2]] as const)(
    'two packs, and everybody counted is in %s: that pack, in the same words', async (_n, pack, only, count) => {
      leads(LEADER, OTHER_PACK); only();
      await push();
      expect([theirUrl(), added().find(([id]) => id === LEADER)]).toEqual([[`/dashboard?packWeek=${pack}`], [LEADER, count]]);
      expect(pushes.find((p) => p.athleteId === LEADER)!.body).toContain('בכל הדבוקות שלך יחד: 2');
    });
  it('two packs, told of one before: the day after, only the new ones decide where it leads', async () => {
    leads(LEADER, OTHER_PACK); ran(C, '2026-12-23'); ran(OTHER_LEADER, '2026-12-23');
    await push();
    pushes.length = 0; db.tables.athlete_activities.length = 0;
    for (const a of db.tables.athletes) a.garmin_last_sync_at = '2026-12-25T06:00:00Z';
    vi.setSystemTime(new Date('2026-12-25T10:02:00+02:00'));
    await push(new Date('2026-12-25T10:02:00+02:00'));
    expect([theirUrl(), added().find(([id]) => id === LEADER)]).toEqual([[`/dashboard?packWeek=${OTHER_PACK}`], [LEADER, 2]]);
  });
  it('whoever could not be written down is not counted, and does not decide where it leads', async () => {
    leads(LEADER, OTHER_PACK); failTag = [C, OTHER_LEADER];
    await push();
    expect([theirUrl(), added().find(([id]) => id === LEADER)]).toEqual([[`/dashboard?packWeek=${PACK}`], [LEADER, 2]]);
  });

  it('under 21 by the birth date alone: not counted, and as a leader not told', async () => {
    Object.assign(row(A), { birth_date: '2005-12-25' }); // 21 tomorrow
    Object.assign(row(B), { birth_date: '2005-12-24' }); // 21 today
    Object.assign(row(OTHER_LEADER), { birth_date: '2008-03-01' });
    expect(await push()).toBe(1);
    expect(added()).toEqual([[LEADER, 1]]);
  });

  it('birth dates not read: nobody is told, and the next run sends', async () => {
    failColumn = 'birth_date';
    await expect(push()).rejects.toBeTruthy();
    expect(pushes).toEqual([]);
    failColumn = null;
    expect(await push(LATER)).toBe(2);
  });

  it('a leader who left, is under 21, or may not open the page: not told', async () => {
    Object.assign(row(LEADER), { status: 'removed' });
    flag('pack_leader_status', false, 'athlete', OTHER_LEADER);
    expect(await push()).toBe(0);
    Object.assign(row(LEADER), { status: 'active', is_youth: true });
    clearYouthCache();
    db.tables.scheduled_notifications.length = 0;
    expect(await push()).toBe(0);
    expect(pushes).toEqual([]);
  });

  it.each(['weekly_plans', 'athlete_activities', 'athlete_races', 'pack_leaders', 'athletes'])('%s not read: nobody is told, and the next run sends', async (table) => {
    failTable = table;
    await push().catch(() => {});
    expect(pushes).toEqual([]);
    failTable = null; clearYouthCache();
    expect(await push(LATER)).toBe(2);
  });

  it('a push that failed goes out once at the next run, and nobody hears twice', async () => {
    failing.add(LEADER);
    expect(await push()).toBe(1);
    failing.clear();
    expect(await push(LATER)).toBe(1);
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_LEADER, LEADER]);
  });

  it('only in the 10:00 hour', async () => {
    expect(await push(new Date('2026-12-24T09:59:00+02:00'))).toBe(0);
    expect(await push(new Date('2026-12-24T11:00:00+02:00'))).toBe(0);
  });
});

it('one person about their own pack: not a group send, like the other messages to a leader', () => {
  expect(isGroupSend('missed_streak_leader')).toBe(isGroupSend('ask_coach_leader'));
  expect(isGroupSend('missed_streak_leader')).toBe(false);
});

describe('off: nothing is sent and nobody is looked at', () => {
  it.each<[string, () => void]>([
    ['as it ships', () => {}],
    ["the coaches' switch and the setting", () => { setting(true); flag('academy_missed_streak'); flag('pack_leader_status'); }],
    ['no page to lead to', () => { setting(true); flag('missed_streak_leaders'); }],
    ['no setting', () => { flag('missed_streak_leaders'); flag('pack_leader_status'); }],
  ])('%s', async (_name, set) => {
    set();
    expect(await push()).toBe(0);
    expect(pushes).toEqual([]);
    expect(db.tables.scheduled_notifications).toEqual([]);
    expect(db.log.some((l) => ['athletes', 'weekly_plans', 'pack_leaders', 'athlete_activities'].includes(l.table))).toBe(false);
  });
});
