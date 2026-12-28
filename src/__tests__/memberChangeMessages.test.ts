// The messages nobody sent when somebody changed a member's thing, all behind `member_change_messages` (off by default).
// Synthetic people only; the push is a fake.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';

type Push = { athleteId: string; kind: string; category?: string; actorAthleteId: string | null; tag?: string; copy: (l: 'he' | 'en') => { title: string; body: string } };
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, push: vi.fn(async (_p: unknown) => ({})), lost: new Set<string>() }));
let mem = createMemoryDb({ schema: {} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string; dedupKey?: string }) => {
  if (p.dedupKey && !h.lost.has(p.athleteId)) mem.tables.scheduled_notifications?.push({ dedup_key: p.dedupKey, created_at: new Date().toISOString() });
  return h.push(p);
} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));

const COACH = { athleteId: 'c1', role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false };
const TRAINEE = { athleteId: 't', role: 'academy_user', roles: ['academy_user'], isStaff: false, isSuperUser: false };
const sent = () => h.push.mock.calls.map(([p]) => p as Push);
const texts = () => sent().flatMap((p) => (['he', 'en'] as const).map((l) => p.copy(l))).map((c) => `${c.title} ${c.body}`).join('\n');
const turn = (enabled: boolean) => { mem.tables.feature_enablements = [{ feature: 'member_change_messages', scope_type: 'athlete', scope_id: 't', enabled }]; };
type Route = Record<string, (r: Request) => Promise<Response>>;
const call = (route: unknown, method: string, body: unknown) =>
  (route as Route)[method](new Request('http://x/api', { method, body: JSON.stringify(body) }));

beforeEach(() => {
  h.push.mockClear(); h.lost.clear(); h.caller = COACH;
  mem = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'coach_id', 'is_academy', 'approved', 'status', 'academy_coach_id', 'academy_band_id', 'academy_bands', 'academy_pace_offset_sec', 'group_id', 'role', 'extra_roles', 'is_youth', 'garmin_auth'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'created_at', 'since'], scheduled_notifications: ['dedup_key', 'created_at'],
    academy_tests: ['id', 'athlete_id', 'status', 'protocol', 'test_date'],
    academy_goals: ['athlete_id', 'goal_type', 'target_race', 'target_race_date', 'goal_time_sec', 'event_id', 'distance_km', 'location', 'date_is_estimate', 'result_sec', 'result_activity_id', 'result_at', 'updated_by', 'updated_at'],
    academy_candidates: ['id', 'athlete_id'], events: ['id', 'name', 'date'], groups: ['id', 'name'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  }, unique: { academy_goals: [['athlete_id']] } });
  const p = (id: string, o = {}) => ({ id, name: id, coach_id: COACH_ID, is_academy: false, approved: true, status: 'active', academy_coach_id: null, group_id: null, role: 'runner', extra_roles: [], ...o });
  mem.tables.athletes.push(p('t', { name: 'Trainee', is_academy: true, academy_coach_id: 'c1' }), p('c1'), p('c2'));
  mem.tables.academy_trainee_coaches.push({ athlete_id: 't', coach_id: 'c1' }, { athlete_id: 't', coach_id: 'c2' });
});

it('the switch is off until somebody turns it on', () => {
  expect(FEATURES.member_change_messages.defaultEnabled).toBe(false);
});

/** Under 21: marked so, or by the role alone; and who it is not read. */
const YOUNG: Array<[string, () => void]> = [
  ['marked under 21', () => { trainee().is_youth = true; }],
  ['under 21 by their role', () => { trainee().extra_roles = ['u21']; }],
  ['not read to be under 21 or not', () => {
    const from = mem.client.from.bind(mem.client);
    mem.client.from = ((t: string) => {
      const q = from(t) as unknown as { select: (c: string) => unknown };
      const select = q.select.bind(q);
      q.select = (c) => { if (t === 'athletes' && c.includes('is_youth')) throw new Error('timeout'); return select(c); };
      return q;
    }) as never;
  }],
];
const trainee = () => mem.tables.athletes.find((a) => a.id === 't')!;

describe('a test result that was not kept (E-05)', () => {
  const reject = async () => call(await import('@/app/api/academy/tests/route'), 'PATCH', { testId: 'x', action: 'reject' });
  beforeEach(() => { mem.tables.academy_tests.push({ id: 'x', athlete_id: 't', status: 'pending', protocol: '30min', test_date: '2026-12-20' }); });

  it('off: rejected as before, nobody is told', async () => {
    expect(await (await reject()).json()).toEqual({ testId: 'x', status: 'rejected' });
    expect(mem.tables.academy_tests).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('on: the trainee hears it was not saved and what is open now, with no reason and no blame', async () => {
    turn(true);
    expect(await (await reject()).json()).toEqual({ testId: 'x', status: 'rejected' });
    expect(sent()).toEqual([expect.objectContaining({ athleteId: 't', kind: 'academy_test_rejected', actorAthleteId: 'c1', category: KIND_CATEGORY.academy_test_rejected })]);
    expect(sent()[0].copy('he')).toEqual({ title: '🎯 עדכון לגבי הטסט שלך', body: 'התוצאה לא נשמרה. אפשר לשלוח תוצאה שוב או לדבר עם צוות האימון.' });
    expect(texts()).not.toMatch(/נדחה|נדחתה|שגוי|טעות|reject|wrong/i);
  });

  it.each(YOUNG)('on, and the trainee is %s: rejected, no message', async (_n, young) => {
    turn(true); young();
    expect(await (await reject()).json()).toEqual({ testId: 'x', status: 'rejected' });
    expect(sent()).toEqual([]);
  });
});

describe('a goal somebody else changed (E-08)', () => {
  const race = { goalType: 'full', targetRace: 'Spring Race', targetRaceDate: '2027-03-05', goalTimeSec: 12_000, distanceKm: 42.195 };
  const save = async (o: Record<string, unknown> = {}) => call(await import('@/app/api/academy/goal/route'), 'PUT', { athleteId: 't', ...race, ...o });
  beforeEach(() => {
    mem.tables.academy_goals.push({ athlete_id: 't', goal_type: 'full', target_race: 'Spring Race', target_race_date: '2027-03-05', goal_time_sec: 12_600, event_id: null, distance_km: 42.195, location: null, date_is_estimate: false, result_sec: null });
  });

  it('off: saved, nobody is told', async () => {
    expect((await save()).status).toBe(200);
    expect(mem.tables.academy_goals[0].goal_time_sec).toBe(12_000);
    expect(sent()).toEqual([]);
  });

  it('on: the trainee is told what the goal is now', async () => {
    turn(true);
    await save();
    expect(sent()).toEqual([expect.objectContaining({ athleteId: 't', kind: 'academy_goal_changed', actorAthleteId: 'c1', category: KIND_CATEGORY.academy_goal_changed })]);
    expect(sent()[0].copy('he')).toEqual({ title: '🎯 המטרה שלך עודכנה', body: 'Spring Race · 42.2 · 5.3 · יעד 3:20:00. לכל שאלה אפשר לפנות לצוות האימון.' });
  });

  it.each(YOUNG)('on, and the trainee is %s: saved, no message', async (_n, young) => {
    turn(true); young();
    expect((await save()).status).toBe(200);
    expect(mem.tables.academy_goals[0].goal_time_sec).toBe(12_000);
    expect(sent()).toEqual([]);
  });

  it('on: saving the same goal again is not news', async () => {
    turn(true);
    await save({ goalTimeSec: 12_600 });
    expect(sent()).toEqual([]);
  });

  it('on: a club race that moved in the calendar meanwhile is not a change somebody made', async () => {
    turn(true);
    mem.tables.events.push({ id: 'e1', name: 'Spring Race', date: '2027-03-12' });
    Object.assign(mem.tables.academy_goals[0], { event_id: 'e1' });
    await save({ eventId: 'e1', goalTimeSec: 12_600 });
    expect(sent()).toEqual([]);
  });

  it('on: the trainee who changed their own is not told, their coaches are, as before', async () => {
    turn(true); h.caller = TRAINEE;
    await save();
    expect(sent().map((p) => [p.athleteId, p.kind]).sort()).toEqual([['c1', 'academy_goal_set'], ['c2', 'academy_goal_set']]);
  });

  it('the trainee saves their own goal again with nothing changed: the coaches heard it once; a new target is told', async () => {
    h.caller = TRAINEE;
    await save(); await save();
    expect(sent()).toHaveLength(2);
    await save({ goalTimeSec: 11_400 });
    expect(sent()).toHaveLength(4);
  });

  it('their own goal, and one coach was not told of it: saved again, that coach hears', async () => {
    h.caller = TRAINEE; mem.tables.academy_goals.length = 0; h.lost.add('c2');
    await save(); h.lost.clear();
    await save(); await save();
    expect(sent().map((p) => p.athleteId).sort()).toEqual(['c1', 'c2', 'c2']);
  });

  it('a first goal of their own is told', async () => {
    h.caller = TRAINEE; mem.tables.academy_goals.length = 0;
    await save();
    expect(sent()).toHaveLength(2);
  });
});

describe('out of a pack, into no other (A-05)', () => {
  const leave = async (o: Record<string, unknown> = {}) => (await import('@/lib/groups/pack-move')).afterPackMove(mem.client as never, {
    athleteId: 't', fromGroupId: 'g1', toGroupId: null, fromDate: '2026-12-24', by: 'coach', byAthleteId: 'c1', historyWritten: true, skipWatch: true, ...o,
  } as never);

  it('off: nobody is told', async () => { await leave(); expect(sent()).toEqual([]); });

  it('on: the runner is told, and that the workouts on the watch stay', async () => {
    turn(true);
    await leave();
    expect(sent()).toEqual([expect.objectContaining({ athleteId: 't', kind: 'pack_moved', actorAthleteId: 'c1', tag: 'pack-moved' })]);
    expect(sent()[0].copy('he')).toEqual({ title: '👟 השיוך שלך לדבוקה עודכן', body: 'כרגע אין לך דבוקה קבועה. האימונים שכבר בשעון נשארים. לכל שאלה אפשר לפנות לצוות האימון.' });
  });

  it.each(YOUNG)('on, and the runner is %s: no message', async (_n, young) => {
    turn(true); young();
    await leave();
    expect(sent()).toEqual([]);
  });

  it('on, and what is on the watch was not read: nothing is said about the watch', async () => {
    turn(true);
    const from = mem.client.from.bind(mem.client);
    mem.client.from = ((t: string) => { if (t === 'weekly_plans') throw new Error('timeout'); return from(t); }) as never;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await leave({ skipWatch: false });
    expect(sent()).toHaveLength(1);
    expect(sent()[0].copy('he').body).toBe('כרגע אין לך דבוקה קבועה. לכל שאלה אפשר לפנות לצוות האימון.');
    expect(sent()[0].copy('en').body).toBe('You have no fixed pack right now. Ask your coach with any question.');
  });

  it('never says that the workouts stay when some were sent again', async () => {
    const { packLeftCopy } = await import('@/lib/notifications/copy');
    expect(packLeftCopy('he', { resent: true }).body).toBe('כרגע אין לך דבוקה קבועה. חלק מהאימונים בשעון עודכנו. לכל שאלה אפשר לפנות לצוות האימון.');
    expect(packLeftCopy('en', { resent: true }).body).not.toContain('stay');
  });

  it('on: not when they left it themselves, and not somebody removed from the club', async () => {
    turn(true);
    await leave({ by: 'self', byAthleteId: 't' });
    mem.tables.athletes.find((a) => a.id === 't')!.status = 'removed';
    await leave();
    expect(sent()).toEqual([]);
  });
});

describe('the time of a goal race (R23-01)', () => {
  const result = async (resultSec = 12_345) => call(await import('@/app/api/academy/goal/result/route'), 'POST', { athleteId: 't', resultSec });
  beforeEach(() => {
    h.caller = TRAINEE;
    mem.tables.academy_goals.push({ athlete_id: 't', target_race: 'Spring Race', result_sec: null });
  });

  it('off: saved, nobody is told', async () => {
    expect((await result()).status).toBe(200);
    expect(mem.tables.academy_goals[0].result_sec).toBe(12_345);
    expect(sent()).toEqual([]);
  });

  it("on: each of the trainee's own coaches gets the race and the time", async () => {
    turn(true);
    expect((await result()).status).toBe(200);
    expect(sent().map((p) => [p.athleteId, p.kind, p.actorAthleteId, p.category]).sort()).toEqual([['c1', 'academy_goal_result', 't', KIND_CATEGORY.academy_goal_result], ['c2', 'academy_goal_result', 't', KIND_CATEGORY.academy_goal_result]]);
    expect(sent()[0].copy('he')).toEqual({ title: '🏁 תוצאת מרוץ · Trainee', body: 'Spring Race · 3:25:45' });
  });

  it.each(YOUNG)('on, and the trainee is %s: saved, and no coach gets their name, race or time', async (_n, young) => {
    turn(true); young();
    expect((await result()).status).toBe(200);
    expect(mem.tables.academy_goals[0].result_sec).toBe(12_345);
    expect(sent()).toEqual([]);
  });

  it('on: never to somebody under 21 who is linked as a coach', async () => {
    turn(true);
    mem.tables.athletes.find((a) => a.id === 'c2')!.is_youth = true;
    await result();
    expect(sent().map((p) => p.athleteId)).toEqual(['c1']);
  });

  it('on: the same time again is not news, a corrected one is', async () => {
    turn(true);
    await result(); h.push.mockClear();
    await result();
    expect(sent()).toEqual([]);
    await result(12_300);
    expect(sent()).toHaveLength(2);
  });

  it('on: a time the coach typed goes to nobody', async () => {
    turn(true); h.caller = COACH;
    expect((await result()).status).toBe(200);
    expect(sent()).toEqual([]);
  });

  it('on: a trainee with no coach: saved, nobody is told', async () => {
    turn(true);
    mem.tables.academy_trainee_coaches.length = 0;
    mem.tables.athletes.find((a) => a.id === 't')!.academy_coach_id = null;
    expect((await result()).status).toBe(200);
    expect(sent()).toEqual([]);
  });
});
