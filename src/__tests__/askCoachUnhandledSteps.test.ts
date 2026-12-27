import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The evening reminder of a question nobody answered: the trainee's coaches first, a day later the leaders of their pack,
 * and nobody else. Over the real reads (coaches, leaders, people) and the cron tick's own ledger.
 */

const push = vi.hoisted(() => ({ sent: [] as Array<{ to: string; title: string; body: string; url: string; category: string; keys: string[] }>, throws: false, answer: { subscriptions: 1, delivered: 1 } as Record<string, unknown> }));
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; url: string; category: string; copy: (l: 'he') => { title: string; body: string } }) => {
    if (push.throws) throw new Error('down');
    push.sent.push({ to: o.athleteId, ...o.copy('he'), url: o.url, category: o.category, keys: Object.keys(o).sort() });
    return push.answer;
  },
}));
vi.mock('@/lib/features/server', () => ({
  enablementRows: async () => (on ? [{ feature: 'ask_coach_unhandled', scope_type: 'club', scope_id: '*', enabled: true }] : []),
  readEnablementRows: async () => ({ rows: [{ feature: 'ask_coach_close', scope_type: 'club', scope_id: '*', enabled: true }], failed: false }),
}));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<typeof import('@/lib/constants')>()), COACH_ID: 'club' }));
vi.mock('@/lib/academy/thread', async (orig) => ({ ...(await orig<typeof import('@/lib/academy/thread')>()), academyChannelId: (id: string) => `academy-${id}` }));
let asked: Record<string, string> = {};
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    queryChannels: async (f: { id: { $in: string[] } }) => f.id.$in.map((id) => id.replace('academy-', '')).filter((id) => asked[id])
      .map((id) => ({ id: `academy-${id}`, state: { messages: [{ user: { id }, created_at: asked[id], text: 'PRIVATE' }] } })),
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { runAskCoachLeaderReminders } = await import('@/lib/academy/ask-coach-unhandled-server');
const { closedKey, dueForFirstStep, dueForSecondStep, firstStepEnds } = await import('@/lib/academy/ask-coach-unhandled');
const { tickLedger } = await import('@/lib/cron/tick-ledger');

let on = true;
let db: ReturnType<typeof createMemoryDb>;
/** This read fails. */
let down: (q: { table: string; op: string; columns?: string }) => boolean = () => false;
const H = 3_600_000;
/** 20:00 in Israel. */
const E1 = Date.parse('2026-12-12T18:00:00Z');

type Person = Record<string, unknown>;
const person = (id: string, more: Person = {}) => db.tables.athletes.push({
  id, name: `Name ${id}`, coach_id: 'club', role: 'runner', extra_roles: [], is_super_user: false, approved: true, status: 'active',
  is_academy: false, group_id: null, academy_coach_id: null, is_youth: false, ...more,
});
const coach = (id: string, more: Person = {}) => person(id, { role: 'academy_coach', ...more });
const leads = (id: string, pack = 'p1') => db.tables.pack_leaders.push({ pack_id: pack, athlete_id: id });
/** A trainee who asked `hours` before the first evening. */
const asks = (id: string, hours: number, coaches: string[] = [], more: Person = {}) => {
  person(id, { is_academy: true, group_id: 'p1', academy_coach_id: coaches[0] ?? null, ...more });
  for (const c of coaches) db.tables.academy_trainee_coaches.push({ athlete_id: id, coach_id: c, since: null, created_at: null });
  asked[id] = new Date(E1 - hours * H).toISOString();
};
/** One run, `hours` after the first evening: who was told, and nothing else. */
const run = async (hours = 0) => {
  vi.setSystemTime(E1 + hours * H);
  push.sent.length = 0;
  const now = new Date();
  await runAskCoachLeaderReminders(db.client as unknown as SupabaseClient, now, tickLedger(db.client as never, () => {}));
  return push.sent.map((p) => p.to).sort();
};
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;

beforeEach(() => {
  vi.useFakeTimers({ now: E1, toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  on = true; asked = {}; down = () => false; push.throws = false; push.answer = { subscriptions: 1, delivered: 1 };
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'coach_id', 'role', 'extra_roles', 'is_super_user', 'approved', 'status', 'is_academy', 'group_id', 'academy_coach_id', 'is_youth'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      pack_leaders: ['pack_id', 'athlete_id'],
      app_settings: ['key', 'value', 'updated_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'body_en', 'title_en', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
    },
    unique: { scheduled_notifications: [['id']], app_settings: [['key']] },
    fail: (q) => (down(q) ? { code: '57014', message: 'timeout' } : null),
  });
  // The club: nobody of these is ever told unless a test makes them a coach or a leader of the trainee.
  person('manager', { extra_roles: ['academy_manager'] });
  person('admin', { role: 'admin' });
  person('super', { is_super_user: true });
  person('runner', { group_id: 'p1' });
  coach('coach-other');
  person('leader-other'); leads('leader-other', 'p2');
  coach('dana');
  person('lior', { group_id: 'p1' }); leads('lior');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('first the coach, a day later the leader', () => {
  it('the first evening only the coach, the next evening only the leader, and then nobody', async () => {
    asks('t', 20, ['dana']);
    expect(await run()).toEqual(['dana']);
    expect(await run(1)).toEqual([]);
    expect(await run(24)).toEqual(['lior']);
    for (const h of [24.1, 25, 48, 72, 96, 120, 144]) expect(await run(h)).toEqual([]);
  });

  it('a question that was already a day late: the coach still comes first, and the leader not on the same evening', async () => {
    asks('t', 60, ['dana']);
    expect(await run(-0.9)).toEqual(['dana']);
    for (const h of [-0.5, 0, 1, 1.9]) expect(await run(h)).toEqual([]);
    expect(await run(23.1)).toEqual(['lior']);
  });

  it('a later evening is not enough: hours + 24 must have passed', async () => {
    asks('t', 12, ['dana']);
    expect(await run()).toEqual(['dana']);
    expect(await run(23.5)).toEqual([]);
    expect(await run(24)).toEqual(['lior']);
  });

  it('answered, or closed, after the coach was told: the leader hears nothing', async () => {
    asks('a', 20, ['dana']); asks('b', 20, ['dana']);
    expect(await run()).toEqual(['dana']);
    delete asked.a;
    db.tables.app_settings.push({ key: closedKey('b'), value: asked.b });
    expect(await run(24)).toEqual([]);
  });

  it('two coaches: both are told, together or one by one, before the leader is', async () => {
    coach('noa');
    asks('first', 20, ['dana']);
    expect(await run(-0.9)).toEqual(['dana']);
    asks('t', 12, ['dana', 'noa']); // Dana had her push of this evening
    expect(await run()).toEqual(['noa']);
    expect(await run(24)).toEqual(['dana', 'lior']); // Dana about this one, Lior about the first one
    expect(push.sent.find((p) => p.to === 'lior')!.title).toContain('Name first');
    expect(await run(48)).toEqual(['lior']);
    expect(push.sent[0].title).toContain('Name t');
  });

  it('a coach who took over is told first', async () => {
    coach('noa');
    asks('t', 20, ['dana']);
    expect(await run()).toEqual(['dana']);
    row('t').academy_coach_id = 'noa';
    db.tables.academy_trainee_coaches.splice(0, 9, { athlete_id: 't', coach_id: 'noa', since: null, created_at: null });
    expect(await run(24)).toEqual(['noa']);
    expect(await run(48)).toEqual(['lior']);
  });

  it('the coach could not be told: tried again, and the leader is not told instead', async () => {
    asks('t', 20, ['dana']);
    push.throws = true;
    expect(await run()).toEqual([]);
    push.throws = false;
    expect(await run(24)).toEqual(['dana']);
    expect(await run(48)).toEqual(['lior']);
  });

  it('neither the push nor the inbox row went: tried again, and it does not count as told', async () => {
    asks('t', 20, ['dana']);
    push.answer = { subscriptions: 1, delivered: 0, lost: true };
    expect(await run()).toEqual(['dana']);
    expect(db.tables.scheduled_notifications).toEqual([]);
    expect(await run(24)).toEqual(['dana']); // not the leader: the coach has not heard of it
    push.answer = { subscriptions: 1, delivered: 1 };
    expect(await run(24.1)).toEqual(['dana']);
    expect(await run(24.2)).toEqual([]);
    expect(await run(48)).toEqual(['lior']);
  });

  it.each([['a phone gave no answer', { delivered: 0, unsure: true }], ['the send broke in the middle', { delivered: null }]])('the same, but %s: it may be there, so it is not sent again', async (_n, more) => {
    asks('t', 20, ['dana']);
    push.answer = { subscriptions: 1, lost: true, ...more };
    expect(await run()).toEqual(['dana']);
    expect(await run(0.1)).toEqual([]);
  });

  it('a coach added after the first step closed is not reminded, and does not hold the leader back', async () => {
    coach('noa');
    asks('t', 50, ['dana']);
    expect(await run()).toEqual(['dana']);
    db.tables.academy_trainee_coaches.push({ athlete_id: 't', coach_id: 'noa', since: null, created_at: null });
    expect(await run(24)).toEqual(['lior']); // 74 hours
    expect(await run(48)).toEqual([]);
  });

  it('a coach who replaced the others after the first step closed: nobody, it stays in the staff\'s list', async () => {
    coach('noa');
    asks('t', 50, ['dana']);
    expect(await run()).toEqual(['dana']);
    row('t').academy_coach_id = 'noa';
    db.tables.academy_trainee_coaches.splice(0, 9, { athlete_id: 't', coach_id: 'noa', since: null, created_at: null });
    for (const h of [24, 48]) expect(await run(h)).toEqual([]);
  });
});

describe('no coach', () => {
  it('the leader at the first step', async () => {
    asks('t', 12);
    expect(await run()).toEqual(['lior']);
    expect(await run(24)).toEqual([]);
  });
  it('no leader either, or no pack: nobody, on any evening', async () => {
    db.tables.pack_leaders.splice(0, 9);
    asks('t', 20); asks('u', 20, [], { group_id: null });
    for (const h of [0, 24, 48]) expect(await run(h)).toEqual([]);
  });
});

describe('a list that was not read is nobody, and is asked again', () => {
  const people = (q: { table: string; columns?: string }) => q.table === 'athletes' && !!q.columns?.includes('is_super_user');
  it.each<[string, typeof down]>([
    ['the shared coaches', (q) => q.table === 'academy_trainee_coaches'],
    ['the first coach', (q) => q.table === 'athletes' && !!q.columns?.includes('academy_coach_id')],
    ['the people', people],
    ['who is under 21', (q) => q.table === 'athletes' && !!q.columns?.includes('is_youth')],
  ])('%s', async (_n, fails) => {
    asks('t', 20, ['dana']); asks('alone', 20);
    down = fails;
    expect(await run()).toEqual([]);
    down = () => false;
    expect(await run(0.1)).toEqual(['dana', 'lior']);
  });
  it('the leaders', async () => {
    asks('t', 20);
    down = (q) => q.table === 'pack_leaders';
    expect(await run()).toEqual([]);
    down = () => false;
    expect(await run(0.1)).toEqual(['lior']);
  });
  it('what the coach was told: not the leader, and not the coach again', async () => {
    asks('t', 20, ['dana']);
    await run();
    down = (q) => q.table === 'scheduled_notifications' && q.op === 'select';
    expect(await run(24)).toEqual([]);
    down = () => false;
    expect(await run(24.1)).toEqual(['lior']);
  });
  it('the hours: nobody, at either step', async () => {
    db.tables.app_settings.push({ key: 'ask_coach_unhandled_hours', value: '40' });
    asks('t', 40, ['dana']);
    expect(await run()).toEqual(['dana']);
    down = (q) => q.table === 'app_settings' && q.columns === 'value';
    asks('new', 20, [], { group_id: 'p2' }); // 44 hours by then, and no coach
    expect(await run(24)).toEqual([]);
    down = () => false;
    expect(await run(24.1)).toEqual(['leader-other', 'lior']);
  });
});

describe('the windows', () => {
  const u = (waitingHours: number) => ({ athleteId: 't', name: 'T', askedAt: '', waitingHours, lastText: null });
  it.each([[1, 72, 25, 120], [12, 72, 36, 120], [48, 72, 72, 120], [49, 73, 73, 121], [168, 192, 192, 240]])('%i hours: [h, %i) and [%i, %i)', (h, firstEnd, from, end) => {
    expect(firstStepEnds(h)).toBe(firstEnd);
    expect([h - 1, h, firstEnd - 1, firstEnd].map((w) => dueForFirstStep(u(w), h))).toEqual([false, true, true, false]);
    expect([from - 1, from, end - 1, end].map((w) => dueForSecondStep(u(w), h))).toEqual([false, true, true, false]);
  });

  it('every allowed setting, whenever it was asked: the coach on one evening, the leader on a later one, once each', async () => {
    for (const hours of [1, 2, 11, 12, 13, 23, 24, 25, 36, 47, 48, 49, 60, 72, 100, 168]) {
      for (const minute of [0, 1, 300, 1019, 1020, 1021, 1199, 1200, 1201, 1439]) {
        for (const t of Object.values(db.tables)) t.splice(0, 999);
        coach('dana'); person('lior'); leads('lior');
        db.tables.app_settings.push({ key: 'ask_coach_unhandled_hours', value: String(hours) });
        asks('t', minute / 60, ['dana']);
        const told: Array<[string, number]> = [];
        // The runs of ten evenings: at the start, in the middle and at the end of each.
        for (let day = 0; day < 10; day += 1) for (const h of [-1, 0, 1, 1.9]) for (const id of await run(day * 24 + h)) told.push([id, day]);
        expect([hours, minute, told.map(([id]) => id)]).toEqual([hours, minute, ['dana', 'lior']]);
        expect(told[1][1]).toBeGreaterThan(told[0][1]);
      }
    }
  }, 60_000);

  it('the switch goes on over old questions: one push each on the first evening, about the last 72 hours; the leader hears of those alone', async () => {
    for (let i = 0; i < 12; i += 1) asks(`old${i}`, 72 + i * 7, ['dana']);
    for (let i = 0; i < 4; i += 1) asks(`alone${i}`, 72 + i * 30);
    asks('x', 20, ['dana']); asks('y', 71, ['dana']);
    expect(await run()).toEqual(['dana']);
    expect(push.sent[0].title).toContain('2');
    expect(await run(24)).toEqual(['lior']);
    expect(push.sent[0].title).toContain('2');
    for (const h of [48, 72, 96]) expect(await run(h)).toEqual([]);
  });
});

describe('who may be told', () => {
  it('a coach who also leads the pack: once, as the coach. The other leader a day later', async () => {
    leads('dana');
    asks('t', 20, ['dana']);
    expect(await run()).toEqual(['dana']);
    expect(push.sent[0]).toMatchObject({ category: 'management', url: '/dashboard/academy?tab=threads&thread=t' });
    expect(await run(24)).toEqual(['lior']);
    expect(await run(48)).toEqual([]);
  });
  it('the coach is the only leader: nobody else on the second day', async () => {
    db.tables.pack_leaders.splice(0, 9); leads('dana');
    asks('t', 20, ['dana']);
    expect(await run()).toEqual(['dana']);
    for (const h of [24, 48]) expect(await run(h)).toEqual([]);
  });
  it('the trainee is never told about their own question', async () => {
    asks('t', 20, ['t']); leads('t');
    expect(await run()).toEqual(['lior']);
  });
  const OUT: Array<[string, Person]> = [
    ['removed', { status: 'removed' }], ['inactive', { status: 'inactive' }], ['disconnected', { status: 'disconnected' }], ['not approved', { approved: false }], ['under 21', { is_youth: true }], ['under 21 by the role alone', { extra_roles: ['u21', 'academy_coach'] }],
  ];
  it.each([...OUT, ['no longer staff', { role: 'runner' }] as [string, Person]])('a coach who is %s is not told, and is no coach: the leader is first', async (_n, more) => {
    Object.assign(row('dana'), more);
    asks('t', 20, ['dana']);
    expect(await run()).toEqual(['lior']);
    expect(await run(24)).toEqual([]);
  });
  it.each(OUT)('a leader who is %s is not told', async (_n, more) => {
    Object.assign(row('lior'), more);
    asks('t', 20, ['dana']); asks('alone', 20);
    expect(await run()).toEqual(['dana']);
    expect(await run(24)).toEqual([]);
  });
  it('a coach by an extra role, and a coach whose row still says "invited", are told', async () => {
    Object.assign(row('dana'), { role: 'runner', extra_roles: ['academy_coach'] });
    coach('noa', { status: 'invited' });
    asks('t', 20, ['dana', 'noa']);
    expect(await run()).toEqual(['dana', 'noa']);
  });
  it.each<[string, Person]>([['the mark', { is_youth: true }], ['the role alone', { role: 'u21' }], ['an extra role alone', { extra_roles: ['u21'] }]])('a trainee under 21 by %s: their coach, and then only a leader who is staff', async (_n, more) => {
    coach('staff-leader'); leads('staff-leader');
    asks('t', 20, ['dana'], more);
    expect(await run()).toEqual(['dana']);
    expect(await run(24)).toEqual(['staff-leader']);
  });
  it('switch off: nobody, and nothing is read', async () => {
    on = false; asks('t', 20, ['dana']);
    expect(await run()).toEqual([]);
    expect(db.tables.scheduled_notifications).toEqual([]);
  });
});

describe('what the leader sees', () => {
  it('the name, the profile, and never the text; nobody else is named in the push', async () => {
    asks('t', 20, ['dana']);
    await run();
    const toCoach = push.sent[0];
    await run(24);
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0]).toMatchObject({ to: 'lior', url: '/dashboard/teammate/t', category: 'coach', title: expect.stringContaining('Name t') });
    expect(JSON.stringify([toCoach, push.sent[0]])).not.toContain('PRIVATE');
    // One person per push: no copy, no second audience, no holding over the night.
    expect(push.sent[0].keys).toEqual(['actorAthleteId', 'athleteId', 'category', 'copy', 'kind', 'tag', 'url']);
  });
});
