import { fakeLedger } from './helpers/tick-ledger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T120 — "לא טופל": a trainee's thread where they wrote last and no staff reply came after.
 * Listed for staff (GET /api/academy/threads/unhandled), and after
 * ASK_COACH_LEADER_REMINDER_HOURS the trainee's coach is reminded in the evening, once per question, without the text; with no
 * coach, the leader of THAT trainee's pack. The leader's turn a day later: askCoachUnhandledSteps.test.ts. Behind `ask_coach_unhandled` (club scope).
 */

type Row = Record<string, unknown>;

const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => {
    const c = caller();
    return c.isStaff || c.isSuperUser
      ? { denied: null, caller: c }
      : { denied: new Response(JSON.stringify({ error: 'Staff access required', code: 'staff_required' }), { status: 403 }), caller: c };
  },
}));
const manager = vi.fn(() => true);
vi.mock('@/lib/academy/pairing-server', () => ({
  isAcademyManager: () => manager(),
  requireAcademyManager: async () => {
    const c = caller();
    // Same rule as the real gate: super user, admin or academy_manager (pairing-server.ts isAcademyManager).
    return c.isSuperUser || ['admin', 'academy_manager'].includes(c.role)
      ? { denied: null, caller: c }
      : { denied: new Response(JSON.stringify({ error: 'Academy manager access required' }), { status: 403 }), caller: c };
  },
}));
/** null = the coaches could not be read. */
let coachesOf: Record<string, string[] | null> = {};
vi.mock('@/lib/academy/trainee-coaches', () => ({
  traineeIdsOfCoach: async () => ['t-old'],
  coachIdsForWrite: async (_db: unknown, id: string) => (id in coachesOf ? coachesOf[id] : []),
}));

const flagOn = vi.fn(() => true);
vi.mock('@/lib/features/server', () => ({
  enablementRows: async () => (flagOn() ? [{ feature: 'ask_coach_unhandled', scope_type: 'club', scope_id: '*', enabled: true }] : []),
  readEnablementRows: async () => ({ rows: [], failed: false }), // `ask_coach_close` is off
}));

const pushes: Array<{ athleteId: string; kind: string; title: string; body: string; url: string }> = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; kind: string; url: string; copy: (l: 'he') => { title: string; body: string } }) => {
    const c = o.copy('he');
    pushes.push({ athleteId: o.athleteId, kind: o.kind, title: c.title, body: c.body, url: o.url });
    return { subscriptions: 1, delivered: 1 };
  },
}));

// 20:00 in Israel: reminders go out in the evening.
const NOW = Date.parse('2026-12-12T18:00:00Z');
const hAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const msg = (user: string, at: string, text = 'hi') => ({ user: { id: user }, created_at: at, text });

// t-old: asked 13h ago, unanswered. t-new: asked 2h ago. t-done: answered after asking.
const CHANNELS: Record<string, unknown[]> = {
  'academy-t-old': [msg('coach', hAgo(30)), msg('t-old', hAgo(13), 'כואבת לי הברך')],
  'academy-t-new': [msg('t-new', hAgo(2))],
  'academy-t-done': [msg('t-done', hAgo(20)), msg('coach', hAgo(19))],
};
vi.mock('@/lib/academy/thread', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/thread')>()),
  academyChannelId: (id: string) => `academy-${id}`,
}));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    queryChannels: async (f: { id: { $in: string[] } }) =>
      f.id.$in.filter((id) => CHANNELS[id]).map((id) => ({ id, state: { messages: CHANNELS[id] } })),
  }),
}));

const TABLES: Record<string, Row[]> = {
  athletes: [
    { id: 't-old', name: 'Noa Levi', is_academy: true, group_id: 'pack-1', coach_id: 'club' },
    { id: 't-new', name: 'Dan', is_academy: true, group_id: 'pack-1', coach_id: 'club' },
    { id: 't-done', name: 'Gal', is_academy: true, group_id: 'pack-2', coach_id: 'club' },
  ],
  pack_leaders: [
    { pack_id: 'pack-1', athlete_id: 'leader-1' },
    { pack_id: 'pack-2', athlete_id: 'leader-2' },
  ],
};
/** Who the reminder may go to, as their own rows say. */
const PEOPLE: Row[] = [
  ...['leader-1', 'leader-2'].map((id) => ({ id, role: 'runner', approved: true, status: 'active' })),
  ...['dana', 'noa'].map((id) => ({ id, role: 'academy_coach', approved: true, status: 'active' })),
];
const settingsReadFails = vi.fn(() => false);
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<typeof import('@/lib/constants')>()), COACH_ID: 'club' }));

const db = {
  from: (table: string) => {
    let rows = [...(TABLES[table] ?? [])];
    const q: Record<string, unknown> = {};
    Object.assign(q, {
      select: () => q,
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
      in: (c: string, vs: unknown[]) => { rows = [...rows, ...(table === 'athletes' ? PEOPLE : [])].filter((r) => vs.includes(r[c])); return q; },
      order: () => q, range: () => q,
      maybeSingle: async () => {
        if (table === 'app_settings' && settingsReadFails()) return { data: null, error: { message: 'down' } };
        return { data: rows[0] ?? null, error: null };
      },
      upsert: async (row: Row) => {
        const list = (TABLES[table] ??= []);
        const i = list.findIndex((r) => r.key === row.key);
        if (i >= 0) list[i] = row; else list.push(row);
        return { error: null };
      },
      then: (res: (r: { data: Row[]; error: null }) => unknown) => res({ data: rows, error: null }),
    });
    return q;
  },
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));

const { GET } = await import('@/app/api/academy/threads/unhandled/route');
const settingsRoute = await import('@/app/api/academy/threads/unhandled/settings/route');
const { runAskCoachLeaderReminders } = await import('@/lib/academy/ask-coach-unhandled-server');
const { ASK_COACH_LEADER_REMINDER_HOURS, dueForLeaderReminder, isUnhandled } = await import('@/lib/academy/ask-coach-unhandled');
const { snapshotFromMessages } = await import('@/lib/academy/thread');

const get = () => GET(new Request('http://x/api/academy/threads/unhandled'));

beforeEach(() => {
  pushes.length = 0;
  TABLES.app_settings = [];
  settingsReadFails.mockReturnValue(false);
  caller.mockReturnValue({ athleteId: 'mgr', isStaff: true, isSuperUser: false, role: 'admin' });
  manager.mockReturnValue(true);
  flagOn.mockReturnValue(true);
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});

describe('isUnhandled', () => {
  it('trainee spoke last = unhandled; a staff reply after it clears it', () => {
    expect(isUnhandled(snapshotFromMessages('t', 'T', [msg('t', hAgo(3))], 0))).toBe(true);
    expect(isUnhandled(snapshotFromMessages('t', 'T', [msg('t', hAgo(3)), msg('c', hAgo(1))], 0))).toBe(false);
    expect(isUnhandled(snapshotFromMessages('t', 'T', [], 0))).toBe(false);
  });

  it('the reminder threshold is one named constant, 12 hours', () => {
    expect(ASK_COACH_LEADER_REMINDER_HOURS).toBe(12);
    expect(dueForLeaderReminder({ athleteId: 't', name: 'T', askedAt: hAgo(11), waitingHours: 11, lastText: null })).toBe(false);
    expect(dueForLeaderReminder({ athleteId: 't', name: 'T', askedAt: hAgo(12), waitingHours: 12, lastText: null })).toBe(true);
  });
});

describe('GET /api/academy/threads/unhandled', () => {
  it('lists the unanswered threads only, longest-waiting first', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rows.map((r: { athleteId: string }) => r.athleteId)).toEqual(['t-old', 't-new']);
    expect(body.rows[0]).toMatchObject({ waitingHours: 13, reminderDue: true });
    expect(body.rows[1]).toMatchObject({ waitingHours: 2, reminderDue: false });
  });

  it('refuses a non-staff caller', async () => {
    caller.mockReturnValue({ athleteId: 'leader-1', isStaff: false, isSuperUser: false, role: 'runner' });
    expect((await get()).status).toBe(403);
  });

  it('a coach sees only their own trainees', async () => {
    manager.mockReturnValue(false);
    caller.mockReturnValue({ athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'academy_coach' });
    const body = await (await get()).json();
    expect(body.rows.map((r: { athleteId: string }) => r.athleteId)).toEqual(['t-old']);
    expect(body.scope).toBe('coach');
  });

  it('404 while the flag is off', async () => {
    flagOn.mockReturnValue(false);
    expect((await get()).status).toBe(404);
  });
});

describe('runAskCoachLeaderReminders', () => {
  const ledger = () => {
    const fired = new Set<string>();
    return { fired, ...fakeLedger(fired) };
  };

  it('no coach: reminds the leader of THAT pack only, past 12 hours, without the text', async () => {
    const l = ledger();
    expect(await runAskCoachLeaderReminders(db as never, new Date(NOW), l)).toBe(1);
    expect(pushes.map((p) => p.athleteId)).toEqual(['leader-1']);
    expect(pushes[0].kind).toBe('ask_coach_unhandled');
    expect(pushes[0].url).toBe('/dashboard/teammate/t-old');
    expect(pushes[0].title).toContain('Noa Levi');
    expect(`${pushes[0].title} ${pushes[0].body}`).not.toContain('ברך');
    expect([...l.fired].some((t) => t.includes('leader-1') && t.includes(hAgo(13)))).toBe(true);
  });

  it('once per question: the next tick sends nothing', async () => {
    const l = ledger();
    await runAskCoachLeaderReminders(db as never, new Date(NOW), l);
    pushes.length = 0;
    expect(await runAskCoachLeaderReminders(db as never, new Date(NOW + 5 * 60_000), l)).toBe(0);
    expect(pushes).toEqual([]);
  });

  describe('the same evening rule as the coaches', () => {
    const real = { channels: { ...CHANNELS }, athletes: [...TABLES.athletes] };
    const asks = (id: string, hoursAgo: number, pack = 'pack-1') => {
      TABLES.athletes.push({ id, name: `Name ${id}`, is_academy: true, group_id: pack, coach_id: 'club' });
      CHANNELS[`academy-${id}`] = [msg(id, hAgo(hoursAgo), 'כואבת לי הברך')];
    };
    const run = (l: ReturnType<typeof ledger>, hoursLater = 0) => runAskCoachLeaderReminders(db as never, new Date(NOW + hoursLater * 3_600_000), l);
    beforeEach(() => {
      coachesOf = {};
      TABLES.athletes.length = 0;
      for (const k of Object.keys(CHANNELS)) delete CHANNELS[k];
    });
    afterEach(() => { coachesOf = {}; Object.assign(CHANNELS, real.channels); TABLES.athletes.splice(0, Infinity, ...real.athletes); });

    it('ten old questions and one from yesterday: one push, about one', async () => {
      for (let i = 0; i < 10; i += 1) asks(`old${i}`, 100 + i);
      asks('gil', 20);
      expect(await run(ledger())).toBe(1);
      expect(pushes).toEqual([expect.objectContaining({ athleteId: 'leader-1', url: '/dashboard/teammate/gil', title: expect.stringContaining('Name gil') })]);
    });

    it('four questions are one push that says how many, without the text; the next one waits for the next evening', async () => {
      const l = ledger();
      for (const id of ['a', 'b', 'c', 'd']) asks(id, 20);
      asks('e', 11);
      await run(l);
      expect(pushes).toEqual([expect.objectContaining({ athleteId: 'leader-1', url: '/dashboard', title: expect.stringContaining('4'), body: expect.stringContaining('ועוד 1') })]);
      expect(`${pushes[0].title} ${pushes[0].body}`).not.toContain('ברך');
      pushes.length = 0;
      await run(l, 1.5);
      expect(pushes).toEqual([]);
      await run(l, 24);
      expect(pushes).toEqual([expect.objectContaining({ athleteId: 'leader-1', title: expect.stringContaining('Name e') })]);
    });

    it('not in the middle of the day', async () => {
      asks('gil', 20);
      expect(await run(ledger(), -6)).toBe(0);
      expect(pushes).toEqual([]);
    });

    it('a leader who is also a coach: one push about all of them, opening the coach chats', async () => {
      PEOPLE.push({ id: 'both', role: 'academy_coach', approved: true, status: 'active' }); TABLES.pack_leaders.push({ pack_id: 'pack-3', athlete_id: 'both' });
      asks('mine', 20, 'pack-3'); coachesOf.mine = ['both'];
      asks('pack', 20, 'pack-3');
      expect(await run(ledger())).toBe(1);
      expect(pushes).toEqual([expect.objectContaining({ athleteId: 'both', url: '/dashboard/academy?tab=threads', title: expect.stringContaining('2') })]);
    });
  });

  it('flag off: reads nothing, sends nothing', async () => {
    flagOn.mockReturnValue(false);
    expect(await runAskCoachLeaderReminders(db as never, new Date(NOW), ledger())).toBe(0);
    expect(pushes).toEqual([]);
  });
});

describe("E-02: the trainee's own coaches, once an evening", () => {
  // 20:00 in Israel. Nobody here is in a pack, so no pack leader hears anything.
  const EVENING = Date.parse('2026-12-12T18:00:00Z');
  const at = (h: number) => new Date(EVENING - h * 3_600_000).toISOString();
  const real = { channels: { ...CHANNELS }, athletes: [...TABLES.athletes] };
  const fired = new Set<string>();
  /** The reminder's row, when the database takes it. */
  let saves: (t: string) => boolean = () => true;
  const save = (t: string) => { if (!saves(t)) return false; fired.add(t); return true; };
  const ledger = { already: async (t: string) => fired.has(t), claimFired: async (t: string) => save(t), releaseFired: async (t: string) => { fired.delete(t); }, markFired: async () => {} };
  const run = (hoursLater = 0) => runAskCoachLeaderReminders(db as never, new Date(EVENING + hoursLater * 3_600_000), ledger);
  const asks = (id: string, hoursAgo: number) => {
    TABLES.athletes.push({ id, name: `Name ${id}`, is_academy: true, group_id: null, coach_id: 'club' });
    CHANNELS[`academy-${id}`] = [msg(id, at(hoursAgo), 'כואבת לי הברך')];
  };
  beforeEach(() => {
    coachesOf = {}; fired.clear(); saves = () => true;
    TABLES.athletes.length = 0;
    for (const k of Object.keys(CHANNELS)) delete CHANNELS[k];
  });
  afterEach(() => { Object.assign(CHANNELS, real.channels); TABLES.athletes.splice(0, Infinity, ...real.athletes); });

  it('ten old questions and one from yesterday: one reminder, about one', async () => {
    for (let i = 0; i < 10; i += 1) { asks(`old${i}`, 100 + i); coachesOf[`old${i}`] = ['dana']; }
    asks('gil', 20); coachesOf.gil = ['dana'];
    expect(await run()).toBe(1);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ athleteId: 'dana', kind: 'ask_coach_unhandled', url: '/dashboard/academy?tab=threads&thread=gil' });
    expect(pushes[0].title).toContain('Name gil');
    expect(`${pushes[0].title} ${pushes[0].body}`).not.toContain('ברך');
  });

  it('several questions are one push that says how many; one that came later waits for the next evening', async () => {
    for (const id of ['a', 'b', 'c', 'd']) { asks(id, 20); coachesOf[id] = ['dana']; }
    asks('e', 11); coachesOf.e = ['dana', 'noa'];
    await run();
    expect(pushes.map((p) => [p.athleteId, p.url])).toEqual([['dana', '/dashboard/academy?tab=threads']]);
    expect(pushes[0].title).toContain('4');
    expect(pushes[0].body).toContain('ועוד 1');
    pushes.length = 0;
    await run(1.5); // the fifth is due now: Noa has had nothing today, Dana has
    expect(pushes.map((p) => p.athleteId)).toEqual(['noa']);
    pushes.length = 0;
    await run(24);
    expect(pushes.map((p) => [p.athleteId, p.url])).toEqual([['dana', '/dashboard/academy?tab=threads&thread=e']]);
  });

  it('the reminder could not be saved: no push, on this tick or the next, and it goes out once it can', async () => {
    asks('gil', 20); coachesOf.gil = ['dana'];
    TABLES.athletes[0].group_id = 'pack-1'; // their leader has to wait for a later evening
    saves = () => false;
    for (let i = 0; i < 3; i += 1) expect(await run(i / 12)).toBe(0);
    expect(pushes).toEqual([]);
    saves = () => true;
    await run(0.5); await run(0.6);
    expect(pushes.map((p) => p.athleteId)).toEqual(['dana']);
  });

  it('one question could not be saved: the push is about the others, and that one comes the next evening', async () => {
    for (const id of ['a', 'b']) { asks(id, 20); coachesOf[id] = ['dana']; }
    saves = (t) => !t.includes(':b:');
    await run();
    expect(pushes.map((p) => p.title)).toEqual([expect.stringContaining('Name a')]);
    saves = () => true; pushes.length = 0;
    await run(24);
    expect(pushes.map((p) => p.title)).toEqual([expect.stringContaining('Name b')]);
  });

  it('only in the evening', async () => {
    asks('gil', 20); coachesOf.gil = ['dana'];
    expect(await run(-3)).toBe(0);
    expect(await run(3)).toBe(0);
    expect(pushes).toEqual([]);
  });

  it('no coach: the pack leader, never a manager. Coaches not read: nobody yet, and the next tick asks again', async () => {
    asks('gil', 20); TABLES.athletes[0].group_id = 'pack-1';
    PEOPLE.push({ id: 'mgr', role: 'admin', extra_roles: ['academy_manager'], approved: true, status: 'active' });
    coachesOf.gil = null;
    expect(await run()).toBe(0);
    coachesOf.gil = [];
    expect(await run()).toBe(1);
    expect(pushes.map((p) => p.athleteId)).toEqual(['leader-1']);
  });

  it('flag off: nobody', async () => {
    flagOn.mockReturnValue(false);
    asks('gil', 20); coachesOf.gil = ['dana'];
    expect(await run()).toBe(0);
    expect(pushes).toEqual([]);
  });
});

describe('G8: staff-set reminder hours (GET/PUT /api/academy/threads/unhandled/settings)', () => {
  const URL_ = 'http://x/api/academy/threads/unhandled/settings';
  const put = (b: unknown) => settingsRoute.PUT(new Request(URL_, { method: 'PUT', body: JSON.stringify(b) }));
  const getS = () => settingsRoute.GET(new Request(URL_));
  const ledger = () => {
    const fired = new Set<string>();
    return fakeLedger(fired);
  };

  it('no row → the default 12, marked isDefault', async () => {
    const res = await getS();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reminderHours: 12, isDefault: true, defaultHours: 12, minHours: 1, maxHours: 168 });
  });

  it('PUT stores a whole number 1..168 and GET returns it', async () => {
    const res = await put({ reminderHours: 24 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reminderHours: 24, isDefault: false });
    expect(TABLES.app_settings).toEqual([expect.objectContaining({ key: 'ask_coach_unhandled_hours', value: '24' })]);
    expect(await (await getS()).json()).toMatchObject({ reminderHours: 24, isDefault: false });
  });

  it.each([0, 169, 12.5, '12', null, -3])('PUT %s → 400 naming the field, nothing written', async (v) => {
    const res = await put({ reminderHours: v });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'bad_request', field: 'reminderHours' });
    expect(TABLES.app_settings).toEqual([]);
  });

  it('refuses a non-staff caller (both verbs) and a viewing-as write', async () => {
    caller.mockReturnValue({ athleteId: 'leader-1', isStaff: false, isSuperUser: false, role: 'runner' });
    expect((await getS()).status).toBe(403);
    expect((await put({ reminderHours: 5 })).status).toBe(403);
    caller.mockReturnValue({ athleteId: 'mgr', isStaff: true, isSuperUser: false, role: 'admin', viewingAsBy: 'owner@x' });
    const res = await put({ reminderHours: 5 });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('view_as');
    expect(TABLES.app_settings).toEqual([]);
  });

  it('M7: an academy coach / club coach may read the hours but not change them; the manager and admin may', async () => {
    for (const role of ['academy_coach', 'coach']) {
      caller.mockReturnValue({ athleteId: 'c-1', isStaff: true, isSuperUser: false, role });
      expect((await getS()).status).toBe(200);
      const res = await put({ reminderHours: 5 });
      expect(res.status).toBe(403);
      expect(TABLES.app_settings).toEqual([]);
    }
    for (const role of ['academy_manager', 'admin']) {
      caller.mockReturnValue({ athleteId: 'm-1', isStaff: true, isSuperUser: false, role });
      expect((await put({ reminderHours: 6 })).status).toBe(200);
    }
    expect(TABLES.app_settings).toEqual([expect.objectContaining({ value: '6' })]);
  });

  it('404 on both verbs while the flag is off', async () => {
    flagOn.mockReturnValue(false);
    expect((await getS()).status).toBe(404);
    expect((await put({ reminderHours: 5 })).status).toBe(404);
  });

  it('the reminder job and the list read the setting (24h: the 13h question is not due yet)', async () => {
    TABLES.app_settings = [{ key: 'ask_coach_unhandled_hours', value: '24' }];
    expect(await runAskCoachLeaderReminders(db as never, new Date(NOW), ledger())).toBe(0);
    const body = await (await get()).json();
    expect(body.reminderHours).toBe(24);
    expect(body.rows[0]).toMatchObject({ athleteId: 't-old', reminderDue: false });
    // 1h: both open questions are due, one push to pack-1's leader about the two.
    TABLES.app_settings = [{ key: 'ask_coach_unhandled_hours', value: '1' }];
    expect(await runAskCoachLeaderReminders(db as never, new Date(NOW), ledger())).toBe(1);
    expect(pushes.at(-1)?.title).toContain('2');
  });

  it('falls back to 12 on a bad stored value; on a failed read too, but then nobody is reminded', async () => {
    TABLES.app_settings = [{ key: 'ask_coach_unhandled_hours', value: 'abc' }];
    expect(await (await getS()).json()).toMatchObject({ reminderHours: 12, isDefault: true });
    expect(await runAskCoachLeaderReminders(db as never, new Date(NOW), ledger())).toBe(1);
    TABLES.app_settings = [{ key: 'ask_coach_unhandled_hours', value: '24' }];
    settingsReadFails.mockReturnValue(true);
    expect(await (await getS()).json()).toMatchObject({ reminderHours: 12, isDefault: true });
    expect(await runAskCoachLeaderReminders(db as never, new Date(NOW), ledger())).toBe(0);
  });
});
