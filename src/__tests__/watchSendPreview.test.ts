// "כך זה ייראה בשעון": what the preview says is what the real senders then put on the Garmin account, for every kind of send;
// and what is told to be different before a workout is sent again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let user: Record<string, unknown>;
const alerts = vi.hoisted(() => ({ on: false }));
const approval = vi.hoisted(() => ({ said: undefined as 'needed' | 'unread' | undefined }));
vi.mock('@/lib/plan-builder/message-approval', () => ({ messageApproval: async () => (approval.said ? { messageApproval: approval.said } : {}) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: alerts.on }), readAcademySettings: async () => ({ paceAlerts: alerts.on }) }));
vi.mock('@/lib/academy/own-paces', () => ({ hasOwnPaces: async () => true }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()),
  requireTraineeAccess: async (_r: Request, id: string) => (id === 'other'
    ? { denied: new Response('{}', { status: 403 }), caller: {}, pair: null }
    : { denied: null, caller: {}, pair: { athleteId: id, name: id, isAcademy: true, academyBandId: null, academyPaceOffsetSec: null } }),
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));

const { POST } = await import('@/app/api/watch/preview/route');
const { GET: changesGet, POST: changesPost } = await import('@/app/api/watch/changes/route');
const { changedItems, clubWeekPreview, dayPreview, readSent } = await import('@/lib/watch/send-preview');
const { packProfiles } = await import('@/lib/watch/send-preview-server');
const { pushToAthletes } = await import('@/lib/plan-builder/server');
const { startDaySessionSend } = await import('@/lib/day-session/watch');
const { POST: academyResend } = await import('@/app/api/academy/dispatch/resend/route');
const { PACE_ALERTS_CHOICE, PACE_ALERTS_SWITCH } = await import('@/lib/academy/pace-alerts');
const { planWatchChanges } = await import('@/lib/watch/changes');

const rows = () => w.tables.workout_deliveries as Array<Record<string, any>>;
const sentTo = (id: string) => rows().filter((r) => r.athlete_id === id && r.status === 'success').sort((a, b) => a.workout_date.localeCompare(b.workout_date)).map((r) => readSent(r.workout_data));
const ask = async (body: unknown) => {
  const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};
const shown = (copy: { sessions: Array<Record<string, unknown>> }) => copy.sessions.map(({ name, items, note }) => ({ name, items, ...(note ? { note } : {}) }));
const turnOn = () => { w.tables.feature_enablements.push({ feature: 'watch_send_preview', scope_type: 'athlete', scope_id: 'coach', enabled: true }); };

const pace = (a: number, b: number, c: number) => ({ targetType: 'pace', targetPaceMinPerKm: a, targetPaceMaxPerKm: a, group2Pace: { min: b, max: b }, group3Pace: { min: c, max: c } });
const NOTE = 'נפגשים ליד המים';
/** A day with everything a step can say: three paces, an effort in words, a rest until the button, a repeat. */
const full = (dayOfWeek: number, name = 'אינטרוולים') => ({
  dayOfWeek, name, description: NOTE,
  steps: [
    { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target', notes: 'קל' },
    { order: 2, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'no_target', repeatCount: 6, repeatSteps: [
      { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, ...pace(230, 245, 260) },
      { order: 2, type: 'rest', durationType: 'time', durationValue: 90, targetType: 'no_target' },
    ] },
    { order: 3, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'pace', targetZone: 'marathon_pace' },
    { order: 4, type: 'cooldown', durationType: 'open', targetType: 'no_target' },
  ],
}) as never;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld();
  alerts.on = false;
  user = { athleteId: 'coach', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true };
  w.runner('coach', { role: 'admin', garmin_auth: null });
  for (const [i, id] of ['p1', 'p2', 'p3'].entries()) w.runner(id, { group_id: `g${i + 1}`, has_garmin: true });
});
afterEach(() => vi.useRealTimers());

describe('the preview is what is sent', () => {
  it('a club week, for each pack, from the plan builder', async () => {
    const workouts = [full(4), full(1, 'עבר')];
    const athletes = (['p1', 'p2', 'p3'] as const).map((id, i) => ({ ...w.tables.athletes.find((a) => a.id === id), groups: w.tables.groups[i], pack: `group${i + 1}` }));
    const plan = w.plan(null, [4], 'x');
    await pushToAthletes(w.client as never, { id: 'v', plan_id: plan, week_start: WEEK, athlete_id: null, body: { workouts } } as never, athletes);
    const copies = clubWeekPreview({ workouts }, WEEK, await packProfiles(w.client as never));
    for (const [i, id] of ['p1', 'p2', 'p3'].entries()) {
      const mine = copies.find((c) => c.packs!.includes((i + 1) as 1));
      expect(shown(mine as never), id).toEqual(sentTo(id));
    }
    expect(sentTo('p1')).toHaveLength(1);
    const items = JSON.stringify(copies[0].sessions[0].items);
    expect(items).toContain('3:50 (4:05) ((4:20))');
    expect(items).not.toContain('band');
    expect(copies[0].sessions[0].note).toBeUndefined();
    expect(copies.flatMap((c) => c.packs)).toHaveLength(3);
  });

  it("a one-day session, with the coach's note", async () => {
    const s = { date: dateOf(4), title: 'אינטרוולים', steps: (full(4) as { steps: never }).steps, description: NOTE };
    const sent = await startDaySessionSend(s as never, ['p1', 'p2', 'p3'], null);
    await sent.work;
    const copies = dayPreview(s, await packProfiles(w.client as never));
    for (const [i, id] of ['p1', 'p2', 'p3'].entries()) expect(shown(copies.find((c) => c.packs!.includes((i + 1) as 1)) as never), id).toEqual(sentTo(id));
    expect(copies[0].sessions[0].note).toBe(NOTE);
  });

  it.each([false, true])("a trainee's own week sent again, pace alarms %s", async (on) => {
    turnOn();
    alerts.on = on;
    for (const feature of [PACE_ALERTS_CHOICE, PACE_ALERTS_SWITCH]) w.tables.feature_enablements.push({ feature, scope_type: 'athlete', scope_id: 't', enabled: on });
    w.runner('t', { is_academy: true });
    const plan = w.plan('t', [], 'x', {}, { workouts: [full(1), full(3), full(5)] });
    w.delivery('t', plan, 3, { device_confirmed_at: '2026-12-23T06:00:00Z', workout_key: 'day-3-part-1-single' });
    const r = await ask({ kind: 'own-week', weekStart: WEEK, athleteIds: ['t'] });
    expect(r.status).toBe(200);
    expect(r.body.copies[0]).toMatchObject({ athleteId: 't', name: 't' });
    expect(r.body.copies[0].sessions.map((s: { date: string }) => s.date)).toEqual([dateOf(5)]);
    const before = new Set(rows().map((x) => x.id));
    expect((await academyResend(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: 't', weekStart: WEEK }) }) as never)).status).toBe(200);
    expect(shown(r.body.copies[0])).toEqual(rows().filter((x) => !before.has(x.id)).map((x) => readSent(x.workout_data)));
    expect(JSON.stringify(r.body).includes('"band"')).toBe(on);
  });
});

describe('POST /api/watch/preview', () => {
  const week = { kind: 'club-week', weekStart: WEEK, workouts: [full(4)] };
  it('is off until the switch is on for whoever asks', async () => {
    expect(await ask(week)).toMatchObject({ status: 404, body: { code: 'off' } });
    turnOn();
    expect(await ask(week)).toMatchObject({ status: 200 });
  });

  it('writes nothing and sends nothing', async () => {
    turnOn();
    const before = JSON.stringify(w.tables);
    await ask(week);
    await ask({ kind: 'day', draft: { date: dateOf(4), startTime: '19:00', title: 'x', quickText: '6x1000 מנוחה 2 דק׳' } });
    expect(JSON.stringify(w.tables)).toBe(before);
    expect(garmin.creates).toBe(0);
  });

  it('a pack that was not read is a 503, never a preview with a guess', async () => {
    turnOn();
    const from = w.client.from.bind(w.client);
    const bad: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(ok) };
    for (const m of ['select', 'eq', 'in', 'order', 'limit']) bad[m] = () => bad;
    w.client.from = ((t: string) => (t === 'groups' ? bad : from(t))) as never;
    expect((await ask(week)).status).toBe(503);
  });

  it('a trainee of somebody else stops the whole answer', async () => {
    turnOn();
    w.runner('t', { is_academy: true });
    expect((await ask({ kind: 'own-week', weekStart: WEEK, athleteIds: ['t', 'other'] })).status).toBe(403);
  });

  it('says who has nothing to send, and why', async () => {
    turnOn();
    w.runner('t', { is_academy: true });
    w.runner('n', { is_academy: true, garmin_auth: null });
    const r = await ask({ kind: 'own-week', weekStart: WEEK, athleteIds: ['t', 'n'] });
    expect(r.body).toEqual({ copies: [], missing: [{ athleteId: 't', name: 't', reason: 'no-plan' }, { athleteId: 'n', name: 'n', reason: 'garmin-not-connected' }] });
  });

  it.each([
    [{ kind: 'x' }], [{ ...week, workouts: 'x' }], [{ ...week, workouts: [{ dayOfWeek: 9, name: 'x', steps: [] }] }], [{ ...week, weekStart: '2026-12-21' }],
    [{ kind: 'own-week', weekStart: WEEK, athleteIds: [] }], [{ kind: 'own-week', weekStart: WEEK, athleteIds: ['p1', 'p2'], workouts: [] }],
  ])('refuses %j', async (body) => { turnOn(); expect((await ask(body)).status).toBe(400); });
});

describe('what is different before a workout is sent again', () => {
  const publish = async (workouts: unknown[], ids = ['p1', 'p2', 'p3']) => {
    const plan = w.plan(null, [], 'x', {}, { workouts });
    const athletes = ids.map((id) => ({ ...w.tables.athletes.find((a) => a.id === id), groups: w.tables.groups[Number(id[1]) - 1], pack: `group${id[1]}` }));
    await pushToAthletes(w.client as never, { id: 'v', plan_id: plan, week_start: WEEK, athlete_id: null, body: { workouts } } as never, athletes);
    return plan;
  };
  const get = async (q: string) => (await changesGet(new Request(`http://x/api/watch/changes?${q}`))).json();
  const edited = () => { const x = structuredClone(full(4)) as any; x.steps[1].repeatCount = 5; return x; };

  it('an edit that is not published yet: only the lines that differ, and nobody else', async () => {
    turnOn();
    const plan = await publish([full(4), full(5)]);
    const r = await (await changesPost(new Request('http://x', { method: 'POST', body: JSON.stringify({ planId: plan, workouts: [edited(), full(5)] }) }))).json();
    expect(r.staleAthletes.sort()).toEqual(['p1', 'p2', 'p3']);
    expect(r.days.map((d: { date: string }) => d.date)).toEqual([dateOf(4)]);
    expect(r.days[0]).toMatchObject({ without: [], detail: { was: { items: [{ repeat: 6 }] }, now: { items: [{ repeat: 5 }] } } });
    expect(r.removed).toEqual([]);
    expect((await get(`planId=${plan}&detail=1`)).days).toEqual([]);
  });

  it('a workout added after the send was never on their watch, and one taken off is told apart', async () => {
    turnOn();
    const plan = await publish([full(4), full(5)]);
    const r = await planWatchChanges(plan, w.client as never, undefined, { detail: true, workouts: [full(4), full(6)] as never });
    expect(r.days).toMatchObject([{ date: dateOf(6), without: expect.arrayContaining(['p1', 'p2', 'p3']) }]);
    expect(r.days[0].detail!.was).toBeUndefined();
    expect(r.removed).toMatchObject([{ key: 'day-5-part-1-single', date: dateOf(5), dayOfWeek: 5, athletes: expect.arrayContaining(['p1', 'p2', 'p3']) }]);
    expect((await planWatchChanges(plan, w.client as never, undefined, { detail: true, workouts: [] })).removed).toHaveLength(2);
  });

  it('a week says whether its message needs an approval; one day does not, and off says nothing', async () => {
    const plan = w.plan(null, [], 'x', {}, { workouts: [full(4)] });
    try {
      for (const said of ['needed', 'unread', undefined] as const) {
        approval.said = said;
        expect((await get(`planId=${plan}`)).messageApproval).toBe(said);
        expect('messageApproval' in (await get(`planId=${plan}`))).toBe(!!said);
        expect(await get(`date=${dateOf(4)}`)).not.toHaveProperty('messageApproval');
      }
    } finally { approval.said = undefined; }
  });

  it('a week that is on no watch says so: not a check that failed, and not "all up to date"', async () => {
    turnOn();
    const plan = w.plan(null, [], 'x', {}, { workouts: [full(4)] });
    expect(await get(`planId=${plan}&detail=1`)).toEqual({ days: [], staleAthletes: [], removed: [], holders: 0 });
    expect(await get(`planId=${plan}`)).toEqual({ days: [], staleAthletes: [] });
    const sent = await publish([full(4)]);
    expect(await get(`planId=${sent}&detail=1`)).toMatchObject({ days: [], removed: [], holders: 3 });
  });

  it('older versions that differ have no "was"', async () => {
    turnOn();
    const plan = await publish([full(4)], ['p1']);
    const other = edited(); other.steps[1].repeatCount = 3;
    await pushToAthletes(w.client as never, { id: 'v2', plan_id: plan, week_start: WEEK, athlete_id: null, body: { workouts: [other] } } as never, [{ ...w.tables.athletes.find((a) => a.id === 'p2'), groups: w.tables.groups[0], pack: 'group1' }]);
    const r = await planWatchChanges(plan, w.client as never, undefined, { detail: true, workouts: [edited()] });
    expect(r.days[0].stale.sort()).toEqual(['p1', 'p2']);
    expect(r.days[0].detail).toBeNull();
  });

  it('with the switch off the answer has the fields it always had', async () => {
    const plan = await publish([full(4)]);
    w.tables.weekly_plans.find((p) => p.id === plan)!.parsed_workouts = { workouts: [edited()] };
    const r = await get(`planId=${plan}&detail=1`);
    expect(Object.keys(r).sort()).toEqual(['days', 'staleAthletes']);
    expect(Object.keys(r.days[0]).sort()).toEqual(['date', 'dayOfWeek', 'key', 'stale']);
    expect((await changesPost(new Request('http://x', { method: 'POST', body: '{}' }))).status).toBe(404);
  });

  it('leaves out the start and the end both have', () => {
    const l = (text: string) => ({ type: 'interval' as const, duration: '1 ק״מ', text });
    expect(changedItems([l('a'), l('b'), l('c')], [l('a'), l('x'), l('y'), l('c')])).toEqual({ was: [l('b')], now: [l('x'), l('y')] });
    expect(changedItems([l('a')], [l('a')])).toEqual({ was: [], now: [] });
  });
});
