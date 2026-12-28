import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * Item 142 with Saturday's plan message (item 153): the owner is asked at 17:00, when hardly a week is up, and the yes is for the kinds of
 * text and the rule. The real publish, clock and approvals over the memory database; the phones and the watch are fakes. Made-up people.
 */
let db: ReturnType<typeof createMemoryDb>;
let fails: (q: { table: string; op: string; filters: string[] }) => boolean = () => false;
const h = vi.hoisted(() => ({ watch: [] as string[], said: [] as string[], notes: [] as Array<{ athleteId: string; copy: (l: string) => { title: string; body: string } }>, youth: { ids: new Set<string>(), failed: false } }));
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string }; notify?: boolean }) => { h.watch.push(o.athlete.id); if (o.notify !== false) h.said.push(o.athlete.id); return { status: 'success' }; } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
/** The gate as lib/push.ts has it. */
const send = vi.hoisted(() => async (n: { kind: string; url: string; athleteId: string; copy: (l: string) => { title: string; body: string }; tells?: object }) => {
  const G = await import('@/lib/notifications/send-approval');
  const name = await G.heldAs([n.kind]);
  if (name) await G.holdParts(name, n.url, [{ t: 'one', o: { athleteId: n.athleteId, kind: n.kind, url: n.url, tells: n.tells }, he: n.copy('he'), en: n.copy('en') }], [{ ...n.copy('he'), ids: [n.athleteId] }]);
  else h.notes.push(n);
  return {};
});
vi.mock('@/lib/push', () => ({ notifyAthlete: send, notifyAthletes: async (l: never[]) => { for (const n of l) await send(n); return []; } }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/youth/world', async (real) => ({ ...(await real<object>()), youthAthleteIds: async () => h.youth }));

const S = await import('@/lib/plan-builder/server');
const { countedNow, runPlanTelling } = await import('@/lib/plan-builder/week-told-clock');
const A = await import('@/lib/notifications/send-approval');
const { itemsOf, runSendApprovals } = await import('@/lib/notifications/send-approval-run');

const W = '2026-12-27'; // the coming week; its Saturday is 26.12, Israel = UTC+2
const at = (il: string) => { vi.setSystemTime(new Date(`2026-12-26T${il}:00+02:00`)); A.resetSendApprovalMemo(); };
const tick = (il: string) => { at(il); return runPlanTelling(db.client, new Date()); };
const plan = (name = 'טמפו') => ({ workouts: [{ dayOfWeek: 2, name, distanceMinKm: 10, distanceMaxKm: 10, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target' }] }] }) as never;
const publish = async (who: string | null, o: object = {}) => S.publishVersion(db.client, await S.saveDraft(db.client, W, plan(), 'coach', who), S.defaultOpts({ push: false, announce: 'hour', ...o }), 'coach');
const told = () => h.notes.map((n) => n.athleteId).sort();
const items = async () => itemsOf(await countedNow(db.client, await A.readHeld(db.client)));
const answer = async (i: { id: string; version: string }, a: 'approve' | 'stop' = 'approve') => A.decideHeld(db.client, { id: i.id, answer: a, version: i.version, by: 'the owner', byId: 'owner' });
/** Who waits for an answer that was not asked ahead. */
const captured = async () => db.tables.app_settings.filter((r) => String(r.key).startsWith(A.BODY_PREFIX)).flatMap((r) => (JSON.parse(String(r.value)) as { texts: Array<{ ids: string[] }> }).texts.flatMap((t) => t.ids));
const flags = (...on: string[]) => { db.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })); };
const runner = (id: string, o: object = {}) => db.tables.athletes.push({ id, name: `name-${id}`, status: 'active', approved: true, role: 'runner', garmin_auth: null, is_academy: false, group_id: null, notification_prefs: {}, availability: 'active', ...o });
const trainees = Array.from({ length: 40 }, (_, n) => `t${n}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T14:20:00Z') });
  h.notes.length = 0; h.watch.length = 0; h.said.length = 0; h.youth = { ids: new Set(), failed: false }; fails = () => false;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'name', 'email', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'is_youth', 'academy_track', 'academy_intake', 'group_id', 'notification_prefs', 'is_test_account', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'removed_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'title_en', 'body_he', 'url', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'created_at'],
      workout_deliveries: ['id', 'plan_id'], activity_plan_matches: ['weekly_plan_id', 'workout_key'], app_settings: ['key', 'value', 'updated_at'],
    },
    unique: { scheduled_notifications: [['id']], app_settings: [['key']] },
    fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null),
  });
  db.client.rpc = async () => ({ data: true, error: null });
  db.client.storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  [[1, 'SUB 2:30'], [2, 'SUB 2:35'], [3, 'SUB 2:45']].forEach(([n, goal]) => db.tables.groups.push({ id: `g${n}`, coach_id: COACH_ID, name: `קבוצה ${n}`, pace_profile: { marathonGoal: goal }, created_at: `2026-01-0${n}` }));
  ['p1', 'p2', 'p3'].forEach((id, n) => runner(id, { group_id: `g${n + 1}` }));
  trainees.forEach((id, n) => runner(id, { is_academy: true, academy_track: n % 2 ? 'online' : null }));
  flags('saturday_plan_push', 'send_approval_gate');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('the message of the club’s week says which week it is about; a trainee’s own week does not', async () => {
  flags();
  await publish(null, { announce: undefined, notify: true }); await publish('t1', { announce: undefined, notify: true });
  const about = (ids: string[]) => h.notes.filter((n) => ids.includes(n.athleteId)).map((n) => (n as { about?: string }).about);
  expect(about(['p1', 'p2', 'p3'])).toEqual([W, W, W]);
  expect(about(['t1'])).toEqual([undefined]);
});

describe('Saturday, asked at 17:00', () => {
  it('approved at 17:05 with 3 people; 40 weeks go up by 17:59; at 18:00 everybody gets it, on the one yes', async () => {
    at('17:00'); await publish(null);
    await tick('17:01');
    const [i, ...more] = await items();
    expect(more).toEqual([]);
    expect(i).toMatchObject({ state: 'waiting', countMayGrow: true, audience: { total: 3 }, dueAt: '2026-12-26T16:00:00.000Z', answerBy: '2026-12-26T16:00:00.000Z' });
    for (const words of ['יש תוכנית חדשה לשבוע', 'התוכנית לשבוע מוכנה', 'התוכנית האישית לשבוע מוכנה', 'הימים והאימונים']) expect(`${i.title}\n${i.text}`).toContain(words);
    at('17:05'); expect(await answer(i)).toMatchObject({ held: { state: 'approved' } });
    for (const [n, id] of trainees.entries()) { at(`17:${10 + n}`); await publish(id); }
    for (const t of ['17:20', '17:55', '17:59']) await tick(t);
    expect(told()).toEqual([]);
    const [later, ...none] = await items();
    expect(none).toEqual([]);
    expect(later).toMatchObject({ id: i.id, version: i.version, state: 'approved', countMayGrow: true, audience: { total: 43, roles: [{ key: 'runner', count: 3 }, { key: 'academy', count: 40 }] } });
    await tick('18:00'); await tick('18:05');
    expect(told()).toEqual(['p1', 'p2', 'p3', ...trainees].sort());
    expect(await items()).toMatchObject([{ state: 'sent', countMayGrow: false }]);
  });

  it('nothing is up at 17:00: asked all the same, and who joins is covered', async () => {
    await tick('17:00');
    const [i] = await items();
    expect(i).toMatchObject({ state: 'waiting', audience: { total: 0 }, countMayGrow: true });
    await answer(i);
    at('17:40'); await publish('t1');
    await tick('18:00');
    expect(told()).toEqual(['t1']);
  });

  it('a coach’s own words written after the yes wait for a yes of their own; the rest go', async () => {
    at('17:00'); await publish(null);
    await tick('17:01'); await answer((await items())[0]);
    at('17:30'); await publish('t1'); await publish('t2', { message: 'השבוע קל יותר' });
    await tick('17:35');
    const open = (await items()).find((i) => i.state === 'waiting')!;
    expect(open).toMatchObject({ audience: { total: 1 } });
    expect(open.text).toContain('השבוע קל יותר');
    await tick('18:00');
    expect(told()).toEqual(['p1', 'p2', 'p3', 't1']);
    at('18:10'); await answer(open);
    await tick('18:15'); await tick('18:20');
    expect(told()).toEqual(['p1', 'p2', 'p3', 't1', 't2']);
    expect(h.notes.at(-1)!.copy('he').body).toContain('השבוע קל יותר');
  });

  it('the coach’s own words that were there at 17:00 are shown in the one question', async () => {
    at('17:00'); await publish(null, { message: 'נפגשים בפארק' });
    await tick('17:01');
    const all = await items();
    expect(all).toHaveLength(1);
    expect(all[0].text).toContain('נפגשים בפארק');
  });

  it.each([['no answer', null], ['stopped', 'stop' as const]])('%s: nobody gets it and nobody is recorded as told', async (_n, a) => {
    at('17:00'); await publish(null);
    await tick('17:01');
    if (a) await answer((await items())[0], a);
    await tick('17:30'); await tick('18:00'); await tick('18:30'); await tick('19:55');
    expect(told()).toEqual([]);
    expect(db.tables.scheduled_notifications.filter((r) => r.kind === 'plan_told')).toEqual([]);
  });

  it.each(['app_settings', 'feature_enablements'])('%s not read at 18:00: nothing goes and nothing is recorded; the next run sends', async (table) => {
    at('17:00'); await publish(null);
    await tick('17:01'); await answer((await items())[0]);
    fails = (q) => q.table === table;
    await tick('18:00');
    expect(told()).toEqual([]);
    fails = () => false;
    await tick('18:05');
    expect(told()).toEqual(['p1', 'p2', 'p3']);
  });

  it('the words themselves change after the yes (another week of the preparation): not covered, only those people wait', async () => {
    at('17:00'); await publish('t2', { prepWeek: 3 });
    await tick('17:01'); await answer((await items())[0]);
    at('17:30'); await publish('t4', { prepWeek: 5 });
    await tick('17:35'); await tick('18:00');
    expect(told()).toEqual(['t2']);
    expect((await items()).find((i) => i.state === 'waiting')!.text).toContain('שבוע 5 של ההכנה');
  });

  it('the count could not be read again: the one it was asked with', async () => {
    at('17:00'); await publish(null);
    await tick('17:01');
    fails = (q) => q.table === 'weekly_plans';
    expect((await items())[0]).toMatchObject({ audience: { total: 3 } });
  });

  it('stopped, and the switch turned off before 18:00: nobody is told and nobody is recorded; other words of a coach still go', async () => {
    at('17:00'); await publish(null);
    await tick('17:01'); await answer((await items())[0], 'stop');
    flags('saturday_plan_push');
    at('17:30'); await publish('t2', { message: 'השבוע קל יותר' });
    await tick('18:00'); await tick('18:05');
    expect(told()).toEqual(['t2']);
    expect(db.tables.scheduled_notifications.filter((r) => r.kind === 'plan_told').length).toBe(1);
  });

  it('stopped, the switch off, and the stop is not read: told, as with the switch off today', async () => {
    at('17:00'); await publish(null);
    await tick('17:01'); await answer((await items())[0], 'stop');
    flags('saturday_plan_push');
    fails = (q) => q.table === 'app_settings';
    await tick('18:00');
    expect(told()).toEqual(['p1', 'p2', 'p3']);
  });

  it('switch off: 18:00 as always, nothing at 17:00', async () => {
    flags('saturday_plan_push');
    at('17:00'); await publish(null);
    await tick('17:55');
    expect([told(), db.tables.app_settings]).toEqual([[], []]);
    await tick('18:00');
    expect(told()).toEqual(['p1', 'p2', 'p3']);
  });
});

describe.each([['with saturday_plan_push', true], ['without it', false]])('a week published at an hour (18:00), %s', (_n, tells) => {
  const timed = async (who: string | null, o: object = {}, at = '18:00') => {
    const d = await S.saveDraft(db.client, W, plan(), 'coach', who);
    Object.assign(db.tables.weekly_plan_versions.find((v) => v.id === d.id)!, { state: 'scheduled', publish_at: new Date(`2026-12-26T${at}:00+02:00`).toISOString(), publish_opts: S.defaultOpts(o) });
  };
  const run = async (il: string) => { at(il); await S.runScheduledPlanPublishes(db.client, new Date()); await runPlanTelling(db.client, new Date()); };
  const up = () => db.tables.weekly_plan_versions.filter((v) => v.state === 'published').length;
  beforeEach(() => {
    flags('send_approval_gate', ...(tells ? ['saturday_plan_push'] : []));
    db.tables.athletes.forEach((a) => { if (a.id === 'p1' || a.id === 't1') a.garmin_auth = { a: 1 }; });
  });

  it('asked once at 17:00, approved: the week, the watches and the message at 18:00', async () => {
    at('16:30'); await timed(null);
    await run('17:00');
    const all = await items();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ state: 'waiting', countMayGrow: true, audience: { total: 3 }, dueAt: '2026-12-26T16:00:00.000Z' });
    await answer(all[0]);
    await run('17:55');
    expect([told(), h.watch, up()]).toEqual([[], [], 0]);
    await run('18:00'); await run('18:05');
    expect([told(), h.watch, h.said, up(), await captured()]).toEqual([['p1', 'p2', 'p3'], ['p1'], [], 1, []]);
    expect((await items()).map((i) => i.state)).toEqual(['sent']);
  });

  it('approved with one week; more are timed for the same hour later: covered by the yes', async () => {
    at('16:30'); await timed(null);
    await run('17:00'); await answer((await items())[0]);
    at('17:30'); await timed('t2');
    await run('17:35'); await run('18:00');
    expect(told()).toEqual(['p1', 'p2', 'p3', 't2']);
  });

  it.each([['no answer', null], ['stopped', 'stop' as const]])('%s: the week and the watches go at 18:00, the message does not, and is not asked about again', async (_m, a) => {
    at('16:30'); await timed(null, { message: 'נפגשים בפארק' });
    await run('17:00');
    const i = (await items()).find((x) => `${x.title}${x.text}`.includes('נפגשים בפארק'))!;
    if (a) await answer(i, a);
    for (const t of ['17:30', '18:00', '18:05', '19:55']) await run(t);
    expect([told(), h.watch, h.said, up(), await captured()]).toEqual([[], ['p1'], [], 1, []]);
    expect((await items()).filter((x) => x.state === 'waiting')).toEqual([]);
  });

  it('a trainee’s own timed week, when the owner’s list says "exempt": not asked about, told at its hour; the club’s still is', async () => {
    const { OWNER_ASKED } = await import('@/lib/notifications/send-approval-kinds');
    OWNER_ASKED['one_person:own_week'] = 'exempt';
    try {
      at('10:30'); await timed('t2', {}, '12:00'); await timed(null, {}, '12:00');
      await run('11:00');
      expect((await items()).map((i) => i.audience.total)).toEqual([3]);
      await run('12:00');
      expect([told(), up()]).toEqual([['t2'], 2]);
    } finally { OWNER_ASKED['one_person:own_week'] = 'held'; }
  });

  it.each([['on', true], ['off', false]])('the gate %s: an error of the publish itself reaches the tick, and is not taken for a switch that was not read', async (_m, on) => {
    const { publishAsAnswered } = await import('@/lib/plan-builder/timed-approval');
    if (!on) flags('saturday_plan_push');
    at('18:00'); await timed(null);
    const v = db.tables.weekly_plan_versions[0] as never;
    await expect(publishAsAnswered(db.client, v, Date.now(), async () => { throw new Error('the week changed'); })).rejects.toThrow('the week changed');
  });

  it('stopped, and the switch turned off before its hour: the week and the watches go, the message does not', async () => {
    at('16:30'); await timed(null, { message: 'נפגשים בפארק' });
    await run('17:00');
    await answer((await items()).find((x) => `${x.title}${x.text}`.includes('נפגשים בפארק'))!, 'stop');
    if (tells) flags('saturday_plan_push'); else flags();
    await run('18:00'); await run('18:05');
    expect([told(), h.watch, h.said, up()]).toEqual([[], ['p1'], [], 1]);
  });

  it('timed for ten minutes from now: published, and its message waits for an answer from then', async () => {
    at('12:50'); await timed(null, {}, '13:00');
    await run('12:55'); await run('13:00');
    expect([told(), h.watch, up(), (await captured()).length]).toEqual([[], ['p1'], 1, 3]);
  });

  it('the switch is not read at the hour: the week waits for the next tick with its message', async () => {
    at('16:30'); await timed(null);
    await run('17:00'); await answer((await items())[0]);
    fails = (q) => q.table === 'feature_enablements' && q.filters.some((f) => f.includes('send_approval_gate'));
    at('18:00'); await S.runScheduledPlanPublishes(db.client, new Date());
    expect([told(), up()]).toEqual([[], 0]);
    fails = () => false;
    await run('18:05');
    expect([told(), up()]).toEqual([['p1', 'p2', 'p3'], 1]);
  });

  it.each([['off', false], ['on', true]])('the switch is not read for 20 minutes, and it is %s: published, and the message is kept and goes once', async (_m, on) => {
    flags(...(on ? ['send_approval_gate'] : []), ...(tells ? ['saturday_plan_push'] : []));
    at('16:50'); await timed(null, {}, '17:00');
    fails = (q) => q.table === 'feature_enablements' && q.filters.some((f) => f.includes('send_approval_gate'));
    const publishes = async (il: string) => { at(il); await S.runScheduledPlanPublishes(db.client, new Date()); };
    await publishes('17:00'); await publishes('17:10');
    expect([told(), up()]).toEqual([[], 0]);
    await publishes('17:20');
    expect([told(), h.watch, up(), (await captured()).sort()]).toEqual([[], ['p1'], 1, ['p1', 'p2', 'p3']]);
    fails = () => false;
    const minute = async (il: string) => { at(il); await runSendApprovals(db.client); };
    await minute('17:22'); await minute('17:23');
    if (on) { expect(told()).toEqual([]); for (const i of await items()) await answer(i); }
    await minute('17:24'); await minute('17:25');
    await run('18:00'); await run('18:05');
    expect([told(), await captured()]).toEqual([['p1', 'p2', 'p3'], []]);
    // Who is recorded as told was told.
    expect(db.tables.scheduled_notifications.map((r) => r.audience_id).sort()).toEqual(tells ? ['p1', 'p2', 'p3'] : []);
  });

  it('switch off: as before', async () => {
    flags(...(tells ? ['saturday_plan_push'] : []));
    at('16:30'); await timed(null);
    await run('17:00'); await run('18:00');
    expect([told(), h.watch, db.tables.app_settings]).toEqual([['p1', 'p2', 'p3'], ['p1'], []]);
  });
});

describe('a changed week published now with "update the watches"', () => {
  const change = async () => {
    db.tables.athletes.forEach((a) => { if (a.id === 'p1' || a.id === 'p2') a.garmin_auth = { a: 1 }; });
    at('12:00');
    await S.publishVersion(db.client, await S.saveDraft(db.client, W, plan(), 'coach'), S.defaultOpts({ notify: false, push: false }), 'coach');
    at('12:10');
    await S.publishVersion(db.client, await S.saveDraft(db.client, W, plan('גבעות'), 'coach'), S.defaultOpts({ notify: true, push: true, overwriteWatch: true }), 'coach');
  };
  it('the gate on: the watches have it at once and say nothing; one question, and nobody is told before the yes', async () => {
    flags('send_approval_gate'); await change();
    expect([h.watch.sort(), h.said, told(), (await captured()).sort()]).toEqual([['p1', 'p2'], [], [], ['p1', 'p2', 'p3']]);
    at('12:12'); await runSendApprovals(db.client); at('12:13'); await runSendApprovals(db.client);
    expect((await items()).map((i) => [i.state, i.audience.total])).toEqual([['waiting', 3]]);
    expect(told()).toEqual([]);
  });
  it('the gate off: each is told, and each watch says it, as before', async () => {
    flags(); await change();
    expect([h.watch.sort(), h.said.sort(), told(), await captured()]).toEqual([['p1', 'p2'], ['p1', 'p2'], ['p1', 'p2', 'p3'], []]);
  });
});
