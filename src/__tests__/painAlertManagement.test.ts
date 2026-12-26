import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';
import { setPushDryRun, type DryRunDevice } from '@/lib/push-dry-run';
import { buildApnsPayload } from '@/lib/apns';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * S21, behind pain_alert_management (off): the coach's alert about a pain is `management`, waits for the end of the
 * receiver's quiet hours, and who is on both lists hears once. The real senders over one in-memory database; nothing
 * leaves the process. Synthetic people only.
 */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let failing: (q: { table: string; op: string; columns?: string; payload: unknown }) => boolean = () => false;
const open = () => createMemoryDb({
  schema: SCHEMA, unique: { app_settings: [['key']] },
  defaults: { scheduled_notifications: () => ({ id: uid(), created_at: new Date().toISOString() }) },
  fail: (q) => (failing(q) ? { code: '57014', message: 'timeout' } : null),
});
let db = open();
let phones: DryRunDevice[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { sendFeedbackAlerts } = await import('@/lib/feedback/feedback-alerts');
const { deferredCategory, deferredStillEligible, mayTryAgain } = await import('@/lib/notifications/quiet-deferred');
const { GET: cron } = await import('@/app/api/cron/notifications/route');

// HEAD is the club's head coach (the staff list) and one of its coaches (the runner's own), so HEAD is on both lists.
// BOSS is the club account: the staff list. OUTSIDER is staff of the academy only.
const [RUNNER, CLUB_COACH, BOSS, HEAD, OUTSIDER, TRAINEE, MENTOR] = Array.from({ length: 7 }, uid);
const NOON = new Date('2026-12-23T10:00:00Z');
const NIGHT = new Date('2026-12-23T21:30:00Z'); // 23:30 in Israel
const MORNING = new Date('2026-12-24T05:01:00Z'); // 07:01
const person = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, coach_id: COACH_ID, status: 'active', approved: true, created_at: '2026-01-01T00:00:00Z', role: 'runner', email: `${name}@example.test`,
  avatar_url: null, notification_prefs: null, is_youth: false, is_test_account: false, is_academy: false, extra_roles: [], ...over,
});
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const flag = (over: Record<string, unknown> = {}) => {
  db.tables.feature_enablements = [{ feature: 'pain_alert_management', scope_type: 'club', scope_id: '*', enabled: true, ...over }];
};
const off = () => { db.tables.feature_enablements = []; };
const alert = (over: Record<string, unknown> = {}) => sendFeedbackAlerts(db.client as never, {
  athleteId: RUNNER, garminActivityId: 777, painNew: true, hardNew: false, askNew: false, claim: null, ...over,
});
/** How many pushes each person's phone got. */
const buzz = () => Object.fromEntries([...new Set(phones.map((p) => p.athleteId))].map((id) => [id, phones.filter((p) => p.athleteId === id).length]));
const inbox = (id: string) => db.tables.scheduled_notifications.filter((n) => n.audience_id === id && n.kind === 'feedback_alert');
const held = () => db.tables.scheduled_notifications.filter((n) => n.kind === 'quiet_deferred');
const morning = async () => {
  vi.setSystemTime(MORNING);
  expect((await cron(new Request('http://x/api/cron/notifications', { headers: { authorization: 'Bearer cron-secret' } }) as never)).status).toBe(200);
};

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'cron-secret');
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  phones = []; setPushDryRun((d) => { phones.push(d); return { ok: true }; });
  failing = () => false; db = open(); clearYouthCache(); flag();
  db.tables.athletes.push(
    person(RUNNER, 'Dana'), person(CLUB_COACH, 'Coach', { role: 'coach' }), person(BOSS, 'Boss', { role: 'admin' }),
    person(HEAD, 'Head', { email: SUPER_USER_EMAIL, extra_roles: ['coach'] }), person(OUTSIDER, 'Outsider', { role: 'academy_coach' }),
    person(TRAINEE, 'Tal', { is_academy: true }), person(MENTOR, 'Mentor', { role: 'academy_coach' }),
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: MENTOR });
  db.tables.workout_feedback.push({ id: uid(), athlete_id: RUNNER, garmin_activity_id: 777, pain: true });
  for (const id of [RUNNER, CLUB_COACH, BOSS, HEAD, OUTSIDER, TRAINEE, MENTOR]) {
    db.tables.push_subscriptions.push({ id: uid(), athlete_id: id, endpoint: `https://push.example.test/${id}`, p256dh: 'k', auth: 'a', created_at: '2026-12-01T00:00:00Z' });
  }
});
afterEach(() => { setPushDryRun(null); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('off: as today', () => {
  it('is the default', () => { expect(FEATURES.pain_alert_management.defaultEnabled).toBe(false); });

  it.each([
    ['no row', () => off()],
    ['a row that is not the club\'s', () => flag({ scope_type: 'athlete', scope_id: CLUB_COACH })],
    ['the switch not read', () => { failing = (q) => q.table === 'feature_enablements'; }],
  ])('%s: who is on both lists hears twice, a muted coach category stops the coach, the night drops it', async (_n, set) => {
    set();
    await alert();
    expect(buzz()).toEqual({ [CLUB_COACH]: 1, [BOSS]: 1, [HEAD]: 2 });
    expect(inbox(HEAD)).toHaveLength(2);
    phones = [];
    row(CLUB_COACH).notification_prefs = { coach: false };
    await alert();
    expect(buzz()[CLUB_COACH]).toBeUndefined();
    vi.setSystemTime(NIGHT); phones = [];
    await alert();
    expect(phones).toEqual([]);
    expect(held()).toEqual([]);
  });
});

describe('on: management', () => {
  const MUTES: Array<[string, Record<string, boolean> | null, number | undefined]> = [
    ['nothing muted', null, 1], ['"messages from my coach" muted', { coach: false }, 1],
    ['"management" muted', { management: false }, 1], ['both muted', { coach: false, management: false }, undefined],
  ];
  it.each(MUTES)('%s: the runner\'s coach, and who is on both lists, hear once unless both are muted', async (_n, prefs, want) => {
    row(CLUB_COACH).notification_prefs = prefs; row(HEAD).notification_prefs = prefs;
    await alert();
    expect([buzz()[CLUB_COACH], buzz()[HEAD]]).toEqual([want, want]);
    expect(inbox(CLUB_COACH)).toHaveLength(1); // the inbox has it either way
  });
  it.each(MUTES)('%s, at night: the same in the morning', async (_n, prefs, want) => {
    row(CLUB_COACH).notification_prefs = prefs; row(HEAD).notification_prefs = prefs;
    vi.setSystemTime(NIGHT);
    await alert();
    expect(phones).toEqual([]);
    await morning();
    expect([buzz()[CLUB_COACH], buzz()[HEAD]]).toEqual([want, want]);
  });
  it('nobody loses a push they get with the switch off', async () => {
    for (const [, prefs] of MUTES) {
      for (const id of [CLUB_COACH, HEAD, BOSS]) row(id).notification_prefs = prefs;
      phones = []; off(); await alert();
      const before = Object.keys(buzz());
      phones = []; flag(); await alert();
      expect(Object.keys(buzz())).toEqual(expect.arrayContaining(before));
    }
  });
  it('the staff list alone: "management" muted stops it, now and in the morning, as before', async () => {
    row(BOSS).notification_prefs = { management: false };
    await alert();
    vi.setSystemTime(NIGHT); await alert(); await morning();
    expect(buzz()[BOSS]).toBeUndefined();
  });

  it('a very hard run or a question stays a message to the coach', async () => {
    row(CLUB_COACH).notification_prefs = { coach: false };
    await alert({ painNew: false, hardNew: true });
    await alert({ painNew: false, askNew: true });
    expect(buzz()[CLUB_COACH]).toBeUndefined();
    expect(inbox(CLUB_COACH)).toHaveLength(2);
  });
});

describe('on: once', () => {
  it('the same people as off, each once, on the phone and in the inbox', async () => {
    off(); await alert();
    const before = Object.keys(buzz()).sort();
    phones = []; db.tables.scheduled_notifications.length = 0; flag();
    await alert();
    expect(Object.keys(buzz()).sort()).toEqual(before);
    expect(buzz()).toEqual({ [CLUB_COACH]: 1, [BOSS]: 1, [HEAD]: 1 });
    for (const id of [CLUB_COACH, BOSS, HEAD]) expect(inbox(id)).toHaveLength(1);
    expect(inbox(OUTSIDER)).toEqual([]);
  });

  it('a trainee: their own coach and the staff who may see it, and nobody of the club', async () => {
    await alert({ athleteId: TRAINEE });
    expect(buzz()).toEqual({ [MENTOR]: 1, [BOSS]: 1, [HEAD]: 1 });
  });

  it('a very hard run too, but not at the price of silence: who muted "management" still gets the coach\'s one', async () => {
    await alert({ painNew: false, hardNew: true });
    expect(buzz()[HEAD]).toBe(1);
    phones = [];
    row(HEAD).notification_prefs = { management: false };
    await alert({ painNew: false, hardNew: true });
    expect(buzz()[HEAD]).toBe(1);
  });

  it('the staff list could not be sent: the coaches\' list still reaches whoever is on both', async () => {
    failing = (q) => q.table === 'scheduled_notifications' && q.op === 'insert' && Array.isArray(q.payload) && q.payload.length > 1;
    setPushDryRun((d) => { phones.push(d); return { ok: false, status: 500 } as never; });
    const r = await alert();
    expect(r.missed).toBe(true);
    expect(inbox(HEAD)).toHaveLength(1);
  });

  it.each([['on', flag, 1], ['off', off, 1]] as const)('the staff list\'s devices not read (%s): the coaches\' list still rings whoever is on both', async (_n, set, want) => {
    set();
    let reads = 0; // the staff list reads first
    failing = (q) => q.table === 'push_subscriptions' && q.op === 'select' && reads++ === 0;
    const r = await alert();
    expect(buzz()[HEAD]).toBe(want);
    expect(r.missed).toBe(false); // as before: the staff's inbox rows are there
  });

  it('what is only for the server does not travel to the phone', async () => {
    await alert();
    expect(phones.length).toBeGreaterThan(0);
    for (const p of phones) {
      const body = JSON.parse(p.body);
      expect(body).toMatchObject({ kind: 'feedback_alert', category: 'management' });
      expect(Object.keys(body)).not.toEqual(expect.arrayContaining(['holdOverQuiet']));
      expect(Object.keys(body)).not.toEqual(expect.arrayContaining(['orCategory']));
    }
    const apple = buildApnsPayload({ title: 't', body: 'b', kind: 'feedback_alert', category: 'management', orCategory: 'coach', holdOverQuiet: RUNNER } as never, { nid: 'n', badge: 1, athleteId: HEAD });
    expect(JSON.stringify(apple)).not.toMatch(new RegExp(`${RUNNER}|orCategory|holdOverQuiet`));
  });

  it('a second try after a half-failed one: who heard from either list does not hear again', async () => {
    const claim = { id: uid(), objectId: 'pain:1', at: NOON.toISOString(), rest: [] } as never;
    await alert({ claim });
    expect(buzz()).toEqual({ [CLUB_COACH]: 1, [BOSS]: 1, [HEAD]: 1 });
    await alert({ claim });
    expect(buzz()).toEqual({ [CLUB_COACH]: 1, [BOSS]: 1, [HEAD]: 1 });
  });
});

describe('on: at night', () => {
  beforeEach(() => { vi.setSystemTime(NIGHT); });

  it('the inbox has it now; each phone gets it once when the quiet hours end', async () => {
    await alert();
    expect(phones).toEqual([]);
    expect(inbox(CLUB_COACH)).toHaveLength(1);
    expect(held().map((n) => n.audience_id).sort()).toEqual([CLUB_COACH, BOSS, HEAD].sort());
    for (const n of held()) {
      expect(n).toMatchObject({ created_by: 'quiet:feedback_alert', actor_athlete_id: RUNNER, status: 'scheduled', next_run_at: '2026-12-24T05:00:00.000Z' });
      expect(deferredCategory(n)).toBe('management');
    }
    await morning();
    expect(buzz()).toEqual({ [CLUB_COACH]: 1, [BOSS]: 1, [HEAD]: 1 });
    await morning();
    expect(phones).toHaveLength(3);
  });

  it('only the pain is held: a very hard run is dropped as before', async () => {
    await alert({ painNew: false, hardNew: true });
    expect(held()).toEqual([]);
    expect(phones).toEqual([]);
  });

  it('staff who may not see the pain are not held a morning alert about it', async () => {
    db.tables.notification_routing.push({ kind: 'feedback_alert', role: 'academy_coach', enabled: true }, { kind: 'feedback_alert', role: 'admin', enabled: true });
    await alert({ hardNew: true });
    expect(held().map((n) => n.audience_id)).not.toContain(OUTSIDER);
    expect(held().length).toBeGreaterThan(0);
  });

  it('in the morning it is asked again: not to who is not their coach any more, and not with the switch off', async () => {
    await alert();
    const mine = () => deferredStillEligible(db.client as never, held().find((n) => n.audience_id === CLUB_COACH)!);
    expect(await mine()).toEqual({ ok: true, orCategory: 'coach' });
    row(CLUB_COACH).role = 'runner';
    expect(await mine()).toEqual({ ok: false, reason: 'not_a_recipient_now' });
    row(CLUB_COACH).role = 'coach'; row(RUNNER).is_academy = true; // their pain is the academy's now
    expect(await mine()).toEqual({ ok: false, reason: 'not_a_recipient_now' });
    row(RUNNER).is_academy = false; off();
    expect(await mine()).toEqual({ ok: false, reason: 'feature_off' });
    phones = [];
    await morning();
    expect(phones).toEqual([]);
  });

  describe('something not read in the morning', () => {
    const coachRow = () => held().find((n) => n.audience_id === CLUB_COACH)!;
    const coachList: typeof failing = (q) => q.table === 'athletes' && q.columns === 'id, email, status';
    const READS: Array<[string, typeof failing]> = [
      ['the switch', (q) => q.table === 'feature_enablements'],
      ['who coaches and who is staff', (q) => coachList(q) || (q.table === 'athletes' && q.columns === 'id, email, role, extra_roles, is_super_user')],
      ['the devices', (q) => q.table === 'push_subscriptions'],
    ];
    it.each(READS)('%s: the row waits, and goes out once when it can be read', async (_n, broken) => {
      await alert();
      failing = broken;
      await morning(); await morning();
      expect(buzz()[CLUB_COACH]).toBeUndefined();
      expect(coachRow()).toMatchObject({ status: 'scheduled', next_run_at: '2026-12-24T05:00:00.000Z' });
      failing = () => false;
      await morning(); await morning();
      expect(buzz()).toEqual({ [CLUB_COACH]: 1, [BOSS]: 1, [HEAD]: 1 });
      expect(coachRow().status).toBe('silent');
    });
    it.each(READS)('%s, for more than an hour: let go, not tried for ever', async (_n, broken) => {
      await alert();
      failing = broken;
      const at = async (t: string) => { vi.setSystemTime(new Date(t)); await cron(new Request('http://x', { headers: { authorization: 'Bearer cron-secret' } }) as never); };
      await at('2026-12-24T05:59:00Z');
      expect(coachRow().status).toBe('scheduled');
      await at('2026-12-24T06:00:30Z');
      expect(coachRow().status).toBe('silent');
      failing = () => false;
      await at('2026-12-24T06:02:00Z');
      expect(buzz()[CLUB_COACH]).toBeUndefined();
      expect(inbox(CLUB_COACH)).toHaveLength(1);
    });
    it('only the coaches not read: who may see the pain still hears, by the coach\'s mutes', async () => {
      row(CLUB_COACH).notification_prefs = { management: false };
      await alert();
      failing = coachList;
      await morning();
      expect(buzz()[CLUB_COACH]).toBe(1);
    });
    it('the bound is for every held row: any other row is given back as before', () => {
      const late = Date.parse('2026-12-25T05:00:00Z');
      const n = { next_run_at: '2026-12-24T05:00:00Z' };
      expect(mayTryAgain({ ...n, kind: 'quiet_deferred', created_by: 'quiet:feedback_alert' }, late)).toBe(false);
      expect(mayTryAgain({ ...n, kind: 'quiet_deferred', created_by: 'quiet:pain_report' }, late)).toBe(false);
      expect(mayTryAgain({ ...n, kind: 'quiet_deferred', created_by: 'quiet:pain_no_checkin' }, late)).toBe(false);
      for (const created_by of ['quiet:plan_ready', 'quiet:training_before', 'quiet:pack_welcome', null]) {
        expect(mayTryAgain({ ...n, kind: 'quiet_deferred', created_by }, late)).toBe(false);
        expect(mayTryAgain({ ...n, kind: 'quiet_deferred', created_by }, Date.parse('2026-12-24T05:59:59Z'))).toBe(true);
      }
      expect(mayTryAgain({ ...n, kind: 'custom', created_by: null }, late)).toBe(true);
    });
  });

  it('a row that does not say whom it is about is not sent', async () => {
    expect(await deferredStillEligible(db.client as never, { created_by: 'quiet:feedback_alert', audience_id: CLUB_COACH })).toEqual({ ok: false, reason: 'no_source_context' });
  });
});
