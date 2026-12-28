// The staff page of several easy weeks (item 158): who sees it and who is on it, for every role and age; nothing goes out before a publish; the same
// press twice sends once; a failed read says so; and with the switch off all is as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
type Sent = { athleteId: string; kind: string; actorAthleteId?: string | null; hideActor?: boolean; url: string; tag?: string; sendKey?: string; copy: (l: string) => { title: string; body: string } };
const h = vi.hoisted(() => ({
  caller: {} as Record<string, unknown>, off: [] as string[], me: 'a', down: null as null | ((t: string, op: string) => boolean), said: {} as Record<string, unknown>,
  push: vi.fn(async (..._a: unknown[]): Promise<{ status: string }> => ({ status: 'ok' })), notify: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }), requireStaffCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: { athleteId: h.me } }) }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async (f: string) => ['easy_week_club', 'injured_pack'].includes(f) && !h.off.includes(f), featureKnown: async (f: string) => (h.off.includes(`${f}?`) ? null : f === 'injury_staff_only' && !h.off.includes(f)) }));
vi.mock('@/lib/watch/own-week', () => ({ pushOwnWeek: h.push }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthletes: h.notify }));

const route = await import('@/app/api/staff/injured-pack/route');
const single = await import('@/app/api/staff/easy-week/route');
const self = await import('@/app/api/easy-week/route');
const needsYou = await import('@/app/api/admin/needs-you/route');
const { FEATURES, SERVER_READ_FEATURES, isAdminOnlyFeature } = await import('@/lib/features/flags');
const { forgetEasyUse } = await import('@/lib/watch/easy-hold');
const { clearYouthCache } = await import('@/lib/youth/world');
const { isGroupSend } = await import('@/lib/notifications/send-approval-kinds');
const { eraseStoredIds } = await import('@/lib/account/stored-ids');
const { COACH_ID } = await import('@/lib/constants');

const id = (c: string) => `00000000-0000-4000-8000-00000000000${c}`;
const [A, B, YOUNG, NODATE, TRAINEE, YOUTH, STAFF] = ['a', 'b', 'c', 'd', 'e', 'f', '1'].map(id);
const who = (role: string, more: object = {}) => ({ isStaff: ['coach', 'academy_coach', 'academy_manager', 'admin'].includes(role), isSuperUser: false, role, roles: [role], athleteId: STAFF, ...more });
const COACH = who('coach');
const NEXT = '2026-12-27';
const DAYS = { 1: 30, 3: 30, 5: 40 };
const OTHER = { 0: 25, 2: 25, 4: 25, 6: 30 };

const get = async (q = '') => { const r = await route.GET(new Request(`http://x/${q}`)); return { status: r.status, ...(await r.json()) }; };
const post = async (body: object) => { const r = await route.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, ...(await r.json()) }; };
const one = async (body: object) => (await single.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))).status;
const needs = async () => (await needsYou.GET(new Request('http://x'))).json();
const mine = async () => (await self.GET(new Request('http://x'))).json();
const at = (day: string) => vi.setSystemTime(new Date(`${day}T10:00:00Z`));
const person = (key: string, name: string, o: object = {}) => ({ id: key, name, status: 'active', is_academy: false, is_youth: false, role: 'runner', extra_roles: [], group_id: 'g1', birth_date: '1990-01-01', garmin_auth: null, availability: 'injured', availability_since: '2026-12-20T10:00:00Z', availability_set_by: 'staff', academy_pause_reason: null, ...o });
const draft = async (o: object = {}) => { const was = (await get()).draft?.id ?? null; return post({ action: 'draft', was, week: NEXT, days: DAYS, own: {}, ...o }); };
const publish = async (o: object = {}) => { const p = await get(); return post({ action: 'publish', draftId: p.draft?.id ?? 'none', people: [...p.members, ...p.entering].map((m: { id: string }) => m.id), tell: true, ...o }); };
const told = () => h.notify.mock.calls.flatMap((c) => c[0] as Sent[]);
const plans = (key: string) => db.tables.weekly_plans.filter((p) => p.athlete_id === key);
/** All that is stored, but for the page's own two kinds of rows. */
const world = () => JSON.stringify([db.tables.weekly_plans, db.tables.feature_enablements, db.tables.athletes, db.tables.workout_deliveries]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); // Wednesday
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  Object.assign(h, { caller: COACH, off: [], me: A, down: null, said: {} });
  h.push.mockReset(); h.push.mockImplementation(async () => ({ status: 'ok' }));
  h.notify.mockReset(); h.notify.mockImplementation(async (list: Sent[]) => list.map(() => ({ status: 'fulfilled', value: { subscriptions: 1, delivered: 1, ...h.said } })));
  forgetEasyUse(); clearYouthCache();
  db = createMemoryDb({
    fail: (q) => (h.down?.(q.table, q.op) ? { code: '57014', message: 'down' } : null),
    schema: {
      athletes: ['id', 'name', 'approved', 'status', 'is_academy', 'is_youth', 'role', 'extra_roles', 'group_id', 'birth_date', 'garmin_auth', 'availability', 'availability_since', 'availability_set_by', 'academy_pause_reason'],
      groups: ['id', 'name'], app_settings: ['key', 'value', 'updated_at'],
      signup_requests: ['id', 'created_at', 'athlete_id', 'status', 'source'], feedback: ['id', 'status', 'category'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'body'],
      feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      feature_enablement_audit: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
      pack_attendance: ['athlete_id', 'session_date', 'status'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'activity_type'],
      workout_deliveries: ['id', 'workout_date', 'plan_id', 'athlete_id', 'garmin_workout_id', 'workout_key', 'device_confirmed_at', 'provider', 'status', 'error_message', 'superseded_at', 'created_at'],
    },
  });
  const leases = new Map<string, string>();
  (db.client as { rpc: unknown }).rpc = async (fn: string, a: { p_name: string; p_holder: string }) => {
    if (fn === 'cron_lock_release') { if (leases.get(a.p_name) === a.p_holder) leases.delete(a.p_name); return { data: true, error: null }; }
    if (leases.has(a.p_name)) return { data: false, error: null };
    leases.set(a.p_name, a.p_holder);
    return { data: true, error: null };
  };
  db.tables.groups.push({ id: 'g1', name: 'Group 1' } as never);
  db.tables.athletes.push(...[
    person(A, 'אלף'), person(B, 'בית'), person(YOUNG, 'צעיר', { birth_date: '2008-01-01' }), person(NODATE, 'בלי תאריך', { birth_date: null }),
    person(TRAINEE, 'אקדמיה', { is_academy: true }), person(YOUTH, 'נוער', { is_youth: true }), person(STAFF, 'דני', { role: 'coach', availability: 'active' }),
  ] as never[]);
  db.tables.feature_enablements.push({ id: 'sw', feature: 'easy_week_club', scope_type: 'club', scope_id: '*', enabled: true, set_by: 'o', set_at: '2026-12-01T00:00:00Z' } as never);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('two switches, off, for admins alone; the server\'s own is not named to an app', () => {
  for (const k of ['injured_pack', 'native_injured_pack'] as const) expect([FEATURES[k].defaultEnabled, isAdminOnlyFeature(k)]).toEqual([false, true]);
  expect(SERVER_READ_FEATURES).toContain('injured_pack');
  expect(SERVER_READ_FEATURES).not.toContain('native_injured_pack');
});

describe('who sees the page', () => {
  const every: Array<[string, Record<string, unknown>]> = [
    ['a runner', who('runner')], ['the runner themselves', who('runner', { athleteId: A })], ['a pack leader', who('runner', { roles: ['runner', 'pack_leader'] })],
    ['a pack leader who counts as staff', who('pack_leader', { isStaff: true })], ['an academy coach', who('academy_coach')], ['an academy manager', who('academy_manager')],
    ['an academy manager who is a runner', who('runner', { roles: ['runner', 'academy_manager'], isStaff: true })], ['an under-21 coach', who('u21_coach', { isStaff: true })],
  ];
  it.each(every)('not %s: no name, no number, and nothing can be done', async (_n, caller) => {
    await post({ action: 'add', ids: [A] });
    h.caller = caller;
    const before = world();
    for (const out of [await get(), await get('?view=add&q=אלף'), await post({ action: 'add', ids: [B] }), await post({ action: 'leave', athleteId: A }), await post({ action: 'draft', was: null, week: NEXT, days: DAYS }), await post({ action: 'publish', draftId: 'x', people: [A], tell: true }), await post({ action: 'return', athleteId: A, tell: true }), await post({ action: 'send', athleteId: A })]) {
      expect(out).toEqual({ status: 403, error: 'Not yours', code: 'not_theirs' });
    }
    expect(world()).toBe(before);
    expect(await needs()).not.toHaveProperty('injuredPack');
    expect(h.notify).not.toHaveBeenCalled();
  });
  it.each([['a club coach', COACH], ['an admin', who('admin')], ['the owner', who('admin', { isSuperUser: true })]] as Array<[string, Record<string, unknown>]>)('%s', async (_n, caller) => {
    h.caller = caller;
    expect(await get()).toMatchObject({ status: 200, members: [], entering: [], draft: null });
    expect((await get('?view=add')).injured.map((p: { id: string }) => p.id).sort()).toEqual([A, B]);
  });
  it('the switch is off: there is no such page, for anybody', async () => {
    h.off = ['injured_pack'];
    for (const caller of [COACH, who('admin'), who('runner')]) { h.caller = caller; expect(await get()).toMatchObject({ status: 404, code: 'feature_off' }); expect(await post({ action: 'add', ids: [A] })).toMatchObject({ status: 404 }); }
  });
  it('looking as a coach reads what that coach reads, but for that coach\'s own injury, and changes nothing', async () => {
    Object.assign(db.tables.athletes.find((p) => p.id === STAFF)!, { availability: 'injured' });
    h.caller = { ...COACH, viewingAsBy: 'admin' };
    expect((await get('?view=add')).injured.map((p: { id: string }) => p.id).sort()).toEqual([A, B]);
    expect(await post({ action: 'add', ids: [A] })).toMatchObject({ status: 403, code: 'view_as_read_only' });
  });
});

describe('who is on a list', () => {
  const all = async () => { const p = await get(); return [...p.members, ...p.entering, ...p.back].map((m: { id: string }) => m.id); };
  it.each([['under 21', YOUNG], ['with no birth date', NODATE], ['marked as youth', YOUTH], ['an academy trainee', TRAINEE]])('never somebody %s: not marked, not by name, not added, and no word about them', async (_n, p) => {
    const name = db.tables.athletes.find((a) => a.id === p)!.name as string;
    const seen = await get(`?view=add&q=${name}`);
    expect(seen.found).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain(p);
    expect(await post({ action: 'add', ids: [A, p] })).toMatchObject({ status: 409, error: 'not_offered' });
    expect(await all()).toEqual([]); // all or none
  });
  it('whoever stops being known as 21 or older is in no list at once, waiting or on an easy week', async () => {
    await post({ action: 'add', ids: [A, B] }); await draft(); await publish();
    expect((await all()).sort()).toEqual([A, B]);
    db.tables.athletes.find((a) => a.id === A)!.birth_date = null; db.tables.athletes.find((a) => a.id === B)!.birth_date = '2010-01-01';
    expect(await all()).toEqual([]);
    expect(await post({ action: 'return', athleteId: A, tell: true })).toMatchObject({ status: 409, error: 'not_offered' });
  });
  it('the day of the mark, and no part of the body, no pain, no reason, no phone and no address', async () => {
    const out = await get('?view=add&q=בית');
    expect(out.injured[0]).toEqual({ id: A, name: 'אלף', pack: 'Group 1', markedOn: '2026-12-20' });
    expect(out.found).toEqual([{ id: B, name: 'בית', pack: 'Group 1' }]);
  });
  it('the marked ones only while staff mark injuries; not read is not "nobody"', async () => {
    h.off = ['injury_staff_only'];
    expect(await get('?view=add&q=אלף')).toMatchObject({ injured: null, injuredOff: true, found: [{ id: A }] });
    h.off = ['injury_staff_only?'];
    expect(await get('?view=add&q=אלף')).toMatchObject({ injured: null, injuredUnread: true, found: [{ id: A }] });
  });
  it('only runners for whom the easy week itself is on', async () => {
    db.tables.feature_enablements = [{ id: 'sw', feature: 'easy_week_club', scope_type: 'athlete', scope_id: B, enabled: true, set_by: 'o', set_at: '2026-12-01T00:00:00Z' }] as never;
    expect((await get('?view=add')).injured.map((p: { id: string }) => p.id)).toEqual([B]);
    expect(await post({ action: 'add', ids: [A] })).toMatchObject({ status: 409 });
  });
  it('a workout that staff wrote for next week: said beside the name', async () => {
    db.tables.weekly_plans.push({ id: 'race', coach_id: COACH_ID, athlete_id: A, week_start_date: NEXT, status: 'draft', created_at: '2026-12-19', parsed_workouts: { manual: true, personalDays: [5], workouts: [{ dayOfWeek: 5, name: 'race', steps: [{ order: 1 }] }] } } as never);
    expect((await get('?view=add')).injured.find((p: { id: string }) => p.id === A)).toMatchObject({ blocked: 'has_personal' });
  });
});

describe('before a publish', () => {
  it('adding, a draft and leaving: nothing of anybody\'s changes, nothing is sent, nobody is marked', async () => {
    const before = world();
    await post({ action: 'add', ids: [A, B] });
    expect(await draft({ own: { [B]: OTHER } })).toMatchObject({ status: 200, page: { draft: { week: NEXT, days: DAYS, own: { [B]: OTHER } } } });
    const left = await post({ action: 'leave', athleteId: B });
    expect(left.page.entering.map((p: { id: string }) => p.id)).toEqual([A]);
    expect(left.page.draft.own).toEqual({});
    expect(world()).toBe(before);
    expect([h.push.mock.calls, h.notify.mock.calls]).toEqual([[], []]);
    expect(await mine()).toEqual({ on: false, from: null });
  });
  it.each([['2 days', { 1: 30, 3: 30 }], ['5 days', { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1 }], ['no minutes', { 1: 30, 3: 0, 5: 40 }]])('%s: refused, for everybody and for one', async (_n, days) => {
    await post({ action: 'add', ids: [A] });
    expect(await draft({ days })).toMatchObject({ status: 400 });
    expect(await draft({ own: { [A]: days } })).toMatchObject({ status: 400 });
    expect((await get()).draft).toBeNull();
  });
  it('of two who write the draft, the second is told, and does not write over the first', async () => {
    await post({ action: 'add', ids: [A] });
    await draft();
    expect(await post({ action: 'draft', was: null, week: NEXT, days: OTHER })).toMatchObject({ status: 409, error: 'changed' });
    expect((await get()).draft.days).toEqual(DAYS);
  });
  it('a draft whose week cannot be written any more is not on the page, and does not stand in the way of the next one', async () => {
    await post({ action: 'add', ids: [A] });
    expect(await draft({ week: '2026-12-20' })).toMatchObject({ status: 200, page: { draft: { week: '2026-12-20' } } });
    at('2026-12-26'); // Saturday
    expect((await get()).draft).toBeNull();
    expect(await draft()).toMatchObject({ status: 200, page: { draft: { week: NEXT } } });
  });
  it('a week that is over, or one after the next', async () => {
    for (const week of ['2026-12-13', '2027-01-03']) expect(await draft({ week })).toMatchObject({ status: 409, error: 'week_closed' });
  });
});

describe('a publish', () => {
  beforeEach(async () => { await post({ action: 'add', ids: [A, B] }); await draft({ own: { [B]: OTHER } }); });
  it('is everybody\'s easy week, each their own, and one message in the same words for all', async () => {
    const out = await publish();
    expect(out).toMatchObject({ status: 200, published: { already: false, told: { asked: true, sent: 2, waits: 0, notTold: [] } }, page: { entering: [], draft: null } });
    expect(out.published.people).toEqual([{ id: A, done: true, watch: 'sent' }, { id: B, done: true, watch: 'sent' }]);
    expect(out.page.weeks).toMatchObject([{ from: '2026-12-20', people: 0, state: 'open' }, { from: NEXT, to: '2027-01-02', people: 2, who: [A, B], state: 'published' }]);
    expect(out.page.members.map((m: { weeks: unknown }) => m.weeks)).toEqual([[null, DAYS], [null, OTHER]]);
    expect(told().map((t) => [t.athleteId, t.copy('he')])).toEqual([A, B].map((p) => [p, { title: 'השבוע שלך עודכן', body: 'הצוות עדכן את השבוע שלך. אפשר לראות אותו באפליקציה.' }]));
    // Held for the owner's approval as any message about a plan, and says nothing of what it is about.
    for (const t of told()) { expect(isGroupSend(t.kind)).toBe(true); expect(t.hideActor).toBe(true); expect(JSON.stringify([t, t.copy('he'), t.copy('en')])).not.toMatch(/injur|easy|pack|פציע|פצוע|קל[^ו]|דבוק/i); }
  });
  it('nobody changes pack', async () => { await publish(); expect(db.tables.athletes.map((p) => p.group_id)).toEqual(Array(7).fill('g1')); });
  it('without a message: nobody is told', async () => { expect(await publish({ tell: false })).toMatchObject({ published: { told: { asked: false } } }); expect(told()).toEqual([]); });
  it('it has to be said whether they are told', async () => { expect(await publish({ tell: undefined })).toMatchObject({ status: 400 }); expect(plans(A)).toEqual([]); });
  it('the same press twice, one after the other or together: written once, told once', async () => {
    const p = await get(); const press = { action: 'publish', draftId: p.draft.id, people: [A, B], tell: true };
    await Promise.all([post(press), post(press)]);
    await post(press);
    expect(await post(press)).toMatchObject({ status: 200, published: { already: true } });
    expect([plans(A).length, plans(B).length]).toEqual([1, 1]);
    expect(told().map((t) => t.athleteId).sort()).toEqual([A, B]);
  });
  it('one that failed says who; the same press goes on, and whoever has it is not sent or told again', async () => {
    h.down = (t, op) => t === 'weekly_plans' && op === 'insert' && plans(A).length > 0;
    const out = await publish();
    expect(out.published.people.filter((p: { done: boolean }) => !p.done)).toEqual([{ id: B, done: false, watch: null, why: 'failed' }]);
    expect(out.page.draft).not.toBeNull();
    expect(told().map((t) => t.athleteId)).toEqual([A]);
    h.down = null; h.push.mockClear();
    expect(await publish()).toMatchObject({ published: { people: [{ id: A, done: true, watch: null }, { id: B, done: true, watch: 'sent' }] }, page: { draft: null } });
    expect(new Set(h.push.mock.calls.map((c) => c[0]))).toEqual(new Set([B]));
    expect(told().map((t) => t.athleteId)).toEqual([A, B]);
  });
  it('somebody else is there by now, or another draft: refused, and nothing is written', async () => {
    const p = await get();
    await post({ action: 'leave', athleteId: B });
    expect(await post({ action: 'publish', draftId: p.draft.id, people: [A, B], tell: true })).toMatchObject({ status: 409, error: 'changed' });
    await draft({ days: OTHER });
    expect(await post({ action: 'publish', draftId: p.draft.id, people: [A], tell: true })).toMatchObject({ status: 409, error: 'changed' });
    expect([plans(A), told()]).toEqual([[], []]);
  });
  it('the easy week\'s own switch went off: nobody new is put on one', async () => {
    h.off = ['easy_week_club'];
    expect(await publish()).toMatchObject({ status: 409, error: 'not_offered' });
    expect([plans(A), told()]).toEqual([[], []]);
  });
  it('the watch did not take it: saved, said, and never "sent"', async () => {
    h.push.mockImplementation(async () => ({ status: 'failed' }));
    expect((await publish()).published.people.map((p: { watch: string }) => p.watch)).toEqual(['failed', 'failed']);
  });
  it('a message that waits for the approval is said to wait, and one that was lost is not "sent"', async () => {
    h.said = { held: true };
    expect(await publish()).toMatchObject({ published: { told: { sent: 0, waits: 2 } } });
  });
  it('the next week: only whoever\'s runs changed is told', async () => {
    await publish(); h.notify.mockClear();
    await draft({ days: DAYS, own: { [B]: DAYS } });
    await publish();
    expect(told().map((t) => t.athleteId)).toEqual([B]);
    expect(plans(B)).toHaveLength(1);
  });
});

describe('the return', () => {
  beforeEach(async () => { await post({ action: 'add', ids: [A] }); await draft(); await publish({ tell: false }); at('2026-12-28'); });
  it('from tomorrow, off the list, the pack as it was, and one message; a second press tells nobody', async () => {
    expect(await post({ action: 'return', athleteId: A, tell: true })).toMatchObject({ status: 200, returned: { athleteId: A, watch: 'sent', told: { sent: 1 } }, page: { members: [] } });
    expect(await post({ action: 'return', athleteId: A, tell: true })).toMatchObject({ status: 409, error: 'not_on' });
    expect(told().map((t) => t.athleteId)).toEqual([A]);
    expect(db.tables.athletes.find((p) => p.id === A)).toMatchObject({ group_id: 'g1', availability: 'injured' });
  });
  it('without a message', async () => { await post({ action: 'return', athleteId: A, tell: false }); expect(told()).toEqual([]); });
});

describe('the week began and was not published', () => {
  beforeEach(async () => { await post({ action: 'add', ids: [A] }); await draft(); await publish({ tell: false }); h.push.mockClear(); at('2027-01-03'); });
  it('nothing goes out and nobody is back; staff have a row, the runner a line and a name to write to', async () => {
    expect(await get()).toMatchObject({ weeks: [{ from: '2027-01-03', people: 1, state: 'open', days: null }, {}], members: [{ id: A, weeks: [null, null] }] });
    expect((await needs()).injuredPack).toEqual({ from: '2027-01-03', to: '2027-01-09', people: 1 });
    expect(await mine()).toMatchObject({ on: true, notSet: { from: '2027-01-03', to: '2027-01-09', writeTo: 'דני' } });
    expect(h.push).not.toHaveBeenCalled();
  });
  it('published for the rest of this week: both are gone', async () => {
    at('2027-01-04');
    await draft({ week: '2027-01-03' });
    expect(await publish()).toMatchObject({ status: 200, page: { weeks: [{ state: 'published', days: DAYS }, {}] } });
    expect(await needs()).not.toHaveProperty('injuredPack');
    expect(await mine()).not.toHaveProperty('notSet');
  });
  it('only next week was published: this one is still said', async () => {
    await draft({ week: '2027-01-10' }); await publish();
    expect(await mine()).toHaveProperty('notSet');
  });
  it('who put them on it is not staff any more: no name', async () => {
    db.tables.athletes.find((p) => p.id === STAFF)!.role = 'runner';
    expect((await mine()).notSet.writeTo).toBeNull();
  });
  it('the switch is off: the staff home and the runner\'s answer are what they were', async () => {
    h.off = ['injured_pack'];
    expect(await needs()).toEqual({ join: 0, joinOldestDays: 0, reports: 0, easyDue: [{ athleteId: A, name: 'אלף', checkOn: '2027-01-02' }] });
    expect(await mine()).toEqual({ on: true, from: NEXT, noRuns: { from: '2027-01-03', to: '2027-01-09' } });
  });
});

describe('not read', () => {
  it.each(['athletes', 'feature_enablements', 'app_settings', 'weekly_plans', 'groups'])('%s: said, never an empty page', async (table) => {
    await post({ action: 'add', ids: [A] }); await draft(); await publish();
    h.down = (t, op) => t === table && op === 'select';
    expect(await get()).toMatchObject({ status: 503, code: 'not_read' });
    at(NEXT); // the easy week holds, so the week itself is read too
    if (table !== 'app_settings' && table !== 'groups') expect(await needs()).toHaveProperty('injuredPackUnknown', true);
  });
  it('not read before a publish: nothing is written and nobody is told', async () => {
    await post({ action: 'add', ids: [A] }); await draft(); const p = await get();
    h.down = (t, op) => t === 'athletes' && op === 'select';
    expect((await post({ action: 'publish', draftId: p.draft.id, people: [A], tell: true })).status).toBeGreaterThanOrEqual(500);
    h.down = null;
    expect([plans(A), told()]).toEqual([[], []]);
  });
});

it('a runner whom staff put on one from their own page is on this page too, and returns from either', async () => {
  expect(await one({ athleteId: A, action: 'start', days: DAYS, start: 'next_week', weeks: 2 })).toBe(200);
  expect((await get()).members).toMatchObject([{ id: A, weeks: [null, DAYS] }]);
  await draft({ days: OTHER }); await publish();
  expect(plans(A).map((p) => [p.week_start_date, Object.keys((p.parsed_workouts as { easyWeek: { days: object } }).easyWeek.days).length]).sort()).toEqual([[NEXT, 4], ['2027-01-03', 3]]);
  expect(await one({ athleteId: A, action: 'return' })).toBe(200);
  expect((await get()).members).toEqual([]);
});

it('an account that is deleted leaves neither the wait nor the draft', async () => {
  await post({ action: 'add', ids: [A, B] }); await draft({ own: { [A]: OTHER, [B]: OTHER } });
  await eraseStoredIds(db.client as never, A);
  expect(JSON.stringify(db.tables.app_settings)).not.toContain(A);
  expect((await get()).draft.own).toEqual({ [B]: OTHER });
});
