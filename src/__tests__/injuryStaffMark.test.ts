import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, type ReadCall } from './helpers/failing-reads';

// Task 51, first part: who on staff marks an injury and clears it, with `injury_staff_only` on. A club runner: the club's
// coaches and the admins. An academy trainee: their own coach, the academy managers and the admins. Under 21: nobody.
// Invented people only.

let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean = () => false;
let caller: Record<string, unknown>;
const notify = vi.fn(async () => {});
const alert = vi.fn(async () => 1);
const log = vi.fn();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t, c) => fails(t, c)) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: notify }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/feedback/pain-server', async (o) => ({ ...(await o<object>()), sendPainAlert: alert }));

const { GET, PUT } = await import('@/app/api/athletes/[id]/availability/route');
const { GET: PAIN_GET, POST } = await import('@/app/api/pain-reports/route');
const { isUnder21 } = await import('@/lib/athletes/injury-right');
const { CLUB_SCOPE_ID } = await import('@/lib/features/flags');
const { COACH_ID } = await import('@/lib/constants');

const as = (athleteId: string, roles: string[], more: object = {}) => ({ athleteId, role: roles[0], roles, isStaff: roles[0] !== 'runner', isSuperUser: false, ...more });
const CLUB_COACH = as('coach', ['coach']);
const OWN = as('own', ['academy_coach']);
const SHARED = as('shared', ['academy_coach']);
const OTHER = as('other', ['academy_coach']);
const MANAGER = as('manager', ['coach', 'academy_manager']);
const ADMIN = as('admin', ['admin']);
const SUPER = as('super', ['runner'], { isSuperUser: true });

const person = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const put = async (id: string, body: object) => {
  const res = await PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }), ctx(id));
  return { status: res.status, body: await res.json() };
};
const get = async (id: string) => {
  const res = await GET(new Request('http://x'), ctx(id));
  return { status: res.status, body: await res.json() };
};
const injure = (id: string) => Object.assign(person(id), { availability: 'injured', availability_set_by: 'coach', availability_since: '2026-12-23T22:30:00Z' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T09:00:00Z'));
  log.mockClear(); notify.mockClear(); alert.mockClear();
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(log);
  fails = () => false;
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'email', 'avatar_url', 'coach_id', 'group_id', 'status', 'approved', 'role', 'extra_roles', 'is_academy', 'academy_coach_id', 'birth_date', 'is_youth',
      'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'created_at', 'approved_at'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    pain_reports: ['id', 'athlete_id', 'area', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'status', 'resolved_by', 'created_at', 'edited_at', 'withdrawn_at', 'resolved_at', 'seen_at', 'seen_by', 'last_followup_on', 'escalated_at'],
  } });
  const base = { coach_id: COACH_ID, status: 'active', approved: true, role: 'runner', is_academy: false, is_youth: false, availability: 'active', birth_date: '1990-05-01' };
  db.tables.athletes.push(
    { ...base, id: 'club', name: 'Club' },
    { ...base, id: 'trainee', name: 'Trainee', is_academy: true, academy_coach_id: 'own' },
    { ...base, id: 'coach', name: 'Coach', role: 'coach' },
    { ...base, id: 'other', name: 'Other', role: 'academy_coach', is_academy: true, academy_coach_id: 'own' });
  db.tables.academy_trainee_coaches.push({ athlete_id: 'trainee', coach_id: 'own', since: '2026-01-01' }, { athlete_id: 'trainee', coach_id: 'shared', since: '2026-02-01' });
  for (const feature of ['injury_staff_only', 'feedback_pain']) db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const off = () => { db.tables.feature_enablements = db.tables.feature_enablements.filter((r) => r.feature !== 'injury_staff_only'); };

const may: Array<[string, string, object]> = [
  ['club', 'a club coach', CLUB_COACH], ['club', 'an admin', ADMIN], ['club', 'the super user', SUPER],
  ['trainee', 'their own coach', OWN], ['trainee', 'their second coach', SHARED], ['trainee', 'an academy manager', MANAGER],
  ['trainee', 'an admin', ADMIN], ['trainee', 'the super user', SUPER],
];
const mayNot: Array<[string, string, object]> = [
  ['trainee', 'a club coach', CLUB_COACH], ['trainee', 'another academy coach', OTHER], ['club', 'an academy coach', OTHER],
];

describe('who may', () => {
  it.each(may)('%s: %s marks and clears, and nobody is told', async (id, _who, who) => {
    caller = who as never;
    expect((await get(id)).body).toEqual({ availability: 'active', setBy: null, mayMark: true });
    expect(await put(id, { availability: 'injured' })).toEqual({ status: 200, body: { availability: 'injured', setBy: 'coach', injurySetByStaff: true } });
    expect((await get(id)).body).toEqual({ availability: 'injured', setBy: 'coach', injurySetByStaff: true, injurySince: '2026-12-25', mayMark: true });
    expect(await put(id, { availability: 'active' })).toEqual({ status: 200, body: { availability: 'active', setBy: null } });
    expect(person(id)).toMatchObject({ availability: 'active', availability_set_by: null });
    expect(notify).not.toHaveBeenCalled();
  });
  it('the day it was marked is a day in Israel, and marking again keeps it', async () => {
    injure('club');
    caller = CLUB_COACH;
    await put('club', { availability: 'injured' });
    expect((await get('club')).body.injurySince).toBe('2026-12-24');
  });
});

describe('who may not', () => {
  it.each(mayNot)('%s: %s is refused, marking and clearing and a break over it; nothing is written', async (id, _who, who) => {
    caller = who as never;
    const no = { status: 403, body: { error: 'injury_not_theirs', message: expect.stringContaining('לא השתנה') } };
    let before = JSON.stringify(db.tables);
    expect(await put(id, { availability: 'injured' })).toEqual(no);
    expect(JSON.stringify(db.tables)).toBe(before);
    injure(id);
    before = JSON.stringify(db.tables);
    expect(await put(id, { availability: 'active' })).toEqual(no);
    expect(await put(id, { availability: 'paused' })).toEqual(no);
    expect(JSON.stringify(db.tables)).toBe(before);
    const seen = (await get(id)).body;
    expect(seen).not.toHaveProperty('mayMark');
    expect(seen).not.toHaveProperty('injurySince');
  });
  it('a coach who is not theirs any more', async () => {
    db.tables.academy_trainee_coaches = db.tables.academy_trainee_coaches.filter((r) => r.coach_id !== 'shared');
    caller = SHARED;
    expect((await put('trainee', { availability: 'injured' })).status).toBe(403);
  });
  it('the runner: sees the day, and neither marks nor clears', async () => {
    caller = as('trainee', ['runner']);
    injure('trainee');
    expect((await get('trainee')).body).toEqual({ availability: 'injured', setBy: 'coach', injurySetByStaff: true, injurySince: '2026-12-24' });
    expect(await put('trainee', { availability: 'active' })).toMatchObject({ status: 403, body: { error: 'injury_staff_only' } });
  });
  it('another runner', async () => {
    caller = as('club', ['runner']);
    expect((await put('trainee', { availability: 'injured' })).status).toBe(403);
    expect((await get('trainee')).status).toBe(403);
  });
  it('a trainee who is on staff, about themself; their own coach may', async () => {
    caller = OTHER;
    expect(await put('other', { availability: 'injured' })).toMatchObject({ status: 403, body: { error: 'injury_not_theirs' } });
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ area: 'knee', side: 'left', severity: 5, since: 'today', effect: 'altered', markInjured: true }) }));
    expect(await res.json()).toMatchObject({ report: { area: 'knee' }, markInjuredIgnored: true, availability: null });
    expect(person('other').availability).toBe('active');
    caller = OWN;
    expect((await put('other', { availability: 'injured' })).status).toBe(200);
  });
  it('viewing as somebody: no mark is offered, and none is written', async () => {
    caller = { ...ADMIN, viewingAsBy: 'someone' };
    expect((await get('club')).body).not.toHaveProperty('mayMark');
    expect((await put('club', { availability: 'injured' })).status).toBe(403);
  });
  it('staff who may not clear it give a break, and an injury marked meanwhile stays', async () => {
    caller = OTHER;
    expect((await put('trainee', { availability: 'paused' })).status).toBe(200);
    Object.assign(person('trainee'), { availability: 'active' });
    let once = 0;
    fails = (t, c) => { if (t === 'athletes' && c.some(([m]) => m === 'update') && !once++) injure('trainee'); return false; };
    expect(await put('trainee', { availability: 'paused' })).toMatchObject({ status: 403, body: { error: 'injury_not_theirs' } });
    expect(person('trainee').availability).toBe('injured');
  });
});

describe('under 21', () => {
  /** The whole answer to a coach whose runner it is not, of somebody who is not under 21. */
  const notTheirs = async () => {
    caller = OTHER;
    const r = await put('club', { availability: 'injured' });
    expect(r).toMatchObject({ status: 403, body: { error: 'injury_not_theirs' } });
    expect(JSON.stringify(r)).not.toMatch(/21|גיל|צעיר|youth/);
    return r;
  };
  it.each([['marked as youth', { is_youth: true, birth_date: null }], ['by the birth date', { birth_date: '2005-12-26' }]])('%s: nobody marks or clears, not an admin either, and nothing is added to the answer', async (_n, born) => {
    const refused = await notTheirs();
    for (const id of ['club', 'trainee']) {
      Object.assign(person(id), born);
      for (const who of [ADMIN, SUPER, id === 'club' ? CLUB_COACH : OWN]) {
        caller = who;
        Object.assign(person(id), { availability: 'active', availability_set_by: null });
        expect(await put(id, { availability: 'injured' })).toEqual(refused); // the age is not said, to their own coach either
        expect(person(id).availability).toBe('active');
        injure(id);
        expect(await put(id, { availability: 'active' })).toEqual(refused);
        expect(await put(id, { availability: 'paused' })).toEqual(refused);
        expect(person(id).availability).toBe('injured');
        const seen = (await get(id)).body;
        expect(seen).not.toHaveProperty('mayMark');
        expect(seen).not.toHaveProperty('injurySince');
      }
      caller = as(id, ['runner']);
      expect((await get(id)).body).not.toHaveProperty('injurySince');
    }
  });
  it('21 on the birthday itself, and no birth date is not an age', () => {
    expect(isUnder21({ birth_date: '2005-12-25' }, '2026-12-25')).toBe(false);
    expect(isUnder21({ birth_date: '2005-12-26' }, '2026-12-25')).toBe(true);
    expect(isUnder21({ birth_date: null }, '2026-12-25')).toBe(false);
    expect(isUnder21({ birth_date: '1990-01-01', is_youth: true }, '2026-12-25')).toBe(true);
  });
});

describe('"view as" the runner', () => {
  it('that they are injured, not since when; a staff view of them keeps it', async () => {
    injure('club');
    caller = as('club', ['runner']);
    const own = (await get('club')).body as Record<string, unknown>;
    expect(own).toHaveProperty('injurySince');
    caller = { ...as('club', ['runner']), viewingAsBy: 'someone' };
    const seen = (await get('club')).body;
    expect(seen).toMatchObject({ availability: 'injured' });
    expect(seen).not.toHaveProperty('injurySince');
    caller = { ...CLUB_COACH, viewingAsBy: 'someone' };
    expect((await get('club')).body).toHaveProperty('injurySince');
  });
});

describe('what cannot be read', () => {
  const unread: Array<[string, (t: string, c: ReadCall[]) => boolean]> = [
    ['the switch', (t) => t === 'feature_enablements'],
    ['the runner', (t, c) => t === 'athletes' && c.some(([m, a]) => m === 'select' && /is_youth/.test(String(a[0])))],
    ['the coaches', (t) => t === 'academy_trainee_coaches'],
  ];
  it.each(unread)('%s: 503, nothing written, no mark offered', async (what, f) => {
    caller = OWN;
    injure('trainee');
    const before = JSON.stringify(db.tables);
    fails = f;
    expect(await put('trainee', { availability: 'active' })).toMatchObject({ status: 503, body: { error: 'not_read' } });
    expect(JSON.stringify(db.tables)).toBe(before);
    if (what !== 'the switch') expect((await get('trainee')).body).not.toHaveProperty('mayMark');
  });
  it('before the youth column there are no youth', async () => {
    db = createMemoryDb({ schema: { athletes: ['id', 'name', 'avatar_url', 'is_academy', 'birth_date', 'group_id', 'extra_roles', 'role', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'] } });
    db.tables.athletes.push({ id: 'club', name: 'Club', is_academy: false, availability: 'active' });
    db.tables.feature_enablements.push({ feature: 'injury_staff_only', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true });
    caller = CLUB_COACH;
    expect((await put('club', { availability: 'injured' })).status).toBe(200);
  });
});

describe('health stays out of the log', () => {
  it('a failure logs its code, not the row it quotes nor what was typed', async () => {
    caller = CLUB_COACH;
    fails = (t, c) => { if (t === 'athletes' && c.some(([m]) => m === 'update')) throw Object.assign(new Error('Failing row contains (Club, injured, SECRET)'), { code: '23514' }); return false; };
    const r = await put('club', { availability: 'injured', reason: 'SECRET', note: 'SECRET' });
    expect(r).toMatchObject({ status: 500 });
    expect(JSON.stringify(r)).not.toMatch(/SECRET|injured/);
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls.map((c) => c.map((x) => (x instanceof Error ? x.message : JSON.stringify(x))).join(' ')).join(' ')).not.toMatch(/SECRET|injured|Club/);
  });
  const PAIN = { area: 'knee', side: 'left', severity: 5, since: 'today', effect: 'altered', note: 'SECRET' };
  const row = Object.assign(new Error('Failing row contains (Club, knee, SECRET)'), { code: '23514' });
  const ask = (body?: object, query = '') => new Request(`http://x/api/pain-reports${query}`, body ? { method: 'POST', body: JSON.stringify(body) } : undefined);
  it.each([
    ['saving a report', 'insert', () => POST(ask(PAIN))],
    ['a runner\'s history', 'limit', () => PAIN_GET(ask(undefined, '?athleteId=club'))],
    ['the staff list', 'limit', () => PAIN_GET(ask(undefined, '?staff=1'))],
  ] as Array<[string, string, () => Promise<Response>]>)('a pain report, %s: neither the log nor the answer says more than the code', async (_n, method, run) => {
    db.tables.pain_reports.push({ id: 'p1', athlete_id: 'club', area: 'knee', side: 'left', severity: 5, status: 'open', created_at: '2026-12-24T08:00:00Z' });
    for (const thrown of [false, true]) {
      caller = CLUB_COACH;
      log.mockClear();
      fails = (t, c) => {
        if (t !== 'pain_reports' || !c.some(([m]) => m === method)) return false;
        if (thrown) throw row;
        return true;
      };
      const res = await run();
      const said = await res.text();
      expect(res.status).toBe(500);
      expect(said).not.toMatch(/SECRET|knee|Club|details/);
      expect(log.mock.calls.map((c) => c.map((x) => (x instanceof Error ? x.message : JSON.stringify(x))).join(' ')).join(' ')).not.toMatch(/SECRET|knee|Club|message/);
    }
  });
  it('text that was sent along is not kept anywhere', async () => {
    caller = CLUB_COACH;
    await put('club', { availability: 'injured', reason: 'SECRET', note: 'SECRET' });
    expect(JSON.stringify(db.tables)).not.toContain('SECRET');
    expect(log).not.toHaveBeenCalled();
  });
});

describe('the switch is off: as today', () => {
  it.each([...may, ...mayNot])('%s: %s marks and clears', async (id, _who, who) => {
    off();
    caller = who as never;
    Object.assign(person(id), { is_youth: true });
    expect(await put(id, { availability: 'injured' })).toEqual({ status: 200, body: { availability: 'injured', setBy: 'coach' } });
    expect(await put(id, { availability: 'active' })).toEqual({ status: 200, body: { availability: 'active', setBy: null } });
    expect((await get(id)).status).toBe(404);
  });
});

describe('a pain report that marks an injury', () => {
  const report = async (area = 'knee') => (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ area, side: 'left', severity: 5, since: 'today', effect: 'altered', markInjured: true }) }))).status;
  it('is told every time, whoever marked one before: it may be another injury, and not everybody hears of the pain', async () => {
    off(); caller = as('club', ['runner']);
    expect([await report(), await report('ankle')]).toEqual([200, 200]);
    expect(alert).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
