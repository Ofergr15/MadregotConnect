import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { PAIN_ALERT_LEASE_MS, painAlertId } from '@/lib/feedback/pain-alert-ledger';
import { PAIN_ALERT_MIN_AGE_MS, PAIN_ALERT_TRY_AT_MS, runOpenPainAlerts } from '@/lib/feedback/pain-alert-job';
import { CLUB_SCOPE_ID, FEATURES } from '@/lib/features/flags';

/**
 * The tick finishes a pain alert that a dead request left open: same people, once, from the last 24 hours only,
 * and only when the club's switch is on. Everything below lib/push is the real code. Synthetic people only.
 */
const TRAINEE = uid(); const COACH = uid(); const MANAGER = uid(); const HEAD = uid(); const ADMIN = uid();

type Q = { table: string; op: string; columns?: string; filters: string[]; payload: unknown };
let fail: (q: Q) => { code?: string; message: string } | null = () => null;
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: TRAINEE } }),
  requireStaffCaller: async () => ({ denied: null }),
}));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => false }));

/** Every push, by person. `gate` holds the transport, `die` makes it throw. */
let pushed: string[] = [];
let die: (athleteId: string) => boolean = () => false;
let gate: Promise<void> | null = null;
/** Whose phone takes the staff push. */
let takes: (athleteId: string) => boolean = () => true;
let noRows = false;
interface Row { athleteId: string; kind: string; url: string; title: string; objectId?: string | null; dedupKey?: string | null }
const persistNotifications = async (rows: Row[]) => {
  if (noRows) return false;
  const { error } = await db.client.from('scheduled_notifications').insert(rows.map((r) => ({
    kind: r.kind, url: r.url, title_he: r.title, audience_type: 'athlete', audience_id: r.athleteId, status: 'sent', sent_count: 1,
    last_sent_at: new Date().toISOString(), object_id: r.objectId ?? null, dedup_key: r.dedupKey ?? null,
  })));
  return !error;
};
vi.mock('@/lib/push', () => ({
  subscriptionsForAthletes: async (ids: string[]) => ids.map((id) => ({ athlete_id: id })),
  localesForAthletes: async () => new Map(),
  sendPushLocalized: async (subs: Array<{ athlete_id: string }>) => {
    if (gate) await gate;
    const took = subs.map((s) => s.athlete_id).filter(takes);
    for (const id of took) pushed.push(`staff:${id}`);
    return { sent: took.length, byAthlete: Object.fromEntries(took.map((id) => [id, 1])) };
  },
  persistNotifications: (rows: Row[]) => persistNotifications(rows),
  notifyAthlete: async (o: Row & { copy: (l: string) => { title: string } }) => {
    if (gate) await gate;
    if (die(o.athleteId)) throw new Error('down');
    pushed.push(`coach:${o.athleteId}`);
    await persistNotifications([{ ...o, title: o.copy('he').title }]);
    return { subscriptions: 1, delivered: 1 };
  },
}));

const { POST } = await import('@/app/api/workout-feedback/route');
const post = (body: Record<string, unknown> = { feel: 2, pain: true }) => POST(new Request('http://x/api/workout-feedback', {
  method: 'POST', body: JSON.stringify({ athleteId: TRAINEE, activityId: 777, ...body }),
}));
const EVERYBODY = [`staff:${ADMIN}`, `staff:${HEAD}`, `coach:${COACH}`, `coach:${MANAGER}`].sort();
const ID = painAlertId(TRAINEE, 777);
const marker = () => db.tables.scheduled_notifications.find((r) => r.id === ID);
const timeout = { code: '57014', message: 'timeout' };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fail = () => null; die = () => false; gate = null; pushed = []; takes = () => true; noRows = false;
  db = createMemoryDb({
    schema: {
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'edited_at', 'withdrawn_at'],
      athletes: ['id', 'name', 'avatar_url', 'is_academy', 'role', 'extra_roles', 'email', 'status', 'is_super_user', 'coach_id', 'academy_coach_id'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'title_en', 'body_he', 'body_en', 'url', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'created_at', 'object_id', 'dedup_key', 'recur_interval'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    },
    unique: { scheduled_notifications: [['id']], workout_feedback: [['athlete_id', 'garmin_activity_id']] },
    fail: (q) => fail(q as Q),
  });
  db.tables.athletes.push(
    { id: TRAINEE, name: 'Runner', email: 'r@x.com', is_academy: true, role: 'runner' },
    { id: COACH, name: 'Coach', role: 'academy_coach' },
    { id: MANAGER, name: 'Manager', role: 'runner', extra_roles: ['academy_manager'] },
    { id: HEAD, name: 'Head', role: 'runner', email: SUPER_USER_EMAIL },
    { id: ADMIN, name: 'Admin', role: 'admin' },
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: COACH });
  db.tables.athlete_activities.push({ id: uid(), athlete_id: TRAINEE, garmin_activity_id: 777 });
});

const MIN = 60_000;
/** A save whose server died right after it, `ago` before now. */
const leftOpen = async (ago = 10 * MIN) => {
  fail = (q) => { if (q.table === 'athletes' && q.columns === 'name, avatar_url') throw new Error('gone'); return null; };
  expect((await post()).status).toBe(500);
  fail = () => null;
  marker()!.created_at = new Date(Date.now() - ago).toISOString();
  expect(pushed).toEqual([]);
};
const on = () => db.tables.feature_enablements.push({ feature: 'notif_pain_alert_job', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true });
const tick = () => runOpenPainAlerts(db.client);
const nothing = { sent: 0, missed: 0 };
const clear = () => { for (const t of ['scheduled_notifications', 'workout_feedback']) db.tables[t].length = 0; };

describe('the switch', () => {
  it('is off by default, and off sends nothing', async () => {
    expect(FEATURES.notif_pain_alert_job.defaultEnabled).toBe(false);
    await leftOpen();
    expect(await tick()).toEqual(nothing);
    expect(pushed).toEqual([]);
  });

  it('could not be read: nothing is sent', async () => {
    on(); await leftOpen();
    fail = (q) => (q.table === 'feature_enablements' ? timeout : null);
    expect(await tick()).toEqual(nothing);
    expect(pushed).toEqual([]);
  });
});

describe('an open alert, the switch on', () => {
  beforeEach(() => { on(); });

  it('goes to the same people as a save, once; the next tick and the next save send nothing', async () => {
    await leftOpen();
    expect(await tick()).toEqual({ sent: 1, missed: 0 });
    expect([...pushed].sort()).toEqual(EVERYBODY);
    expect(await tick()).toEqual(nothing);
    expect(await (await post()).json()).toMatchObject({ success: true, painTo: 'coach' });
    expect(pushed).toHaveLength(4);
  });

  it('two ticks and a save at once: once', async () => {
    await leftOpen();
    await Promise.all([tick(), post(), tick()]);
    expect([...pushed].sort()).toEqual(EVERYBODY);
  });

  it('older than 24 hours, or so new that its request may still run: left alone', async () => {
    for (const ago of [24 * 60 * MIN + 1000, PAIN_ALERT_MIN_AGE_MS - 5000]) {
      await leftOpen(ago);
      expect(await tick()).toEqual(nothing);
      expect(pushed).toEqual([]);
      clear();
    }
  });

  it('just inside 24 hours is sent', async () => {
    await leftOpen(24 * 60 * MIN - MIN);
    expect(await tick()).toEqual({ sent: 1, missed: 0 });
  });

  it('a request holds it: not sent; once that request is surely dead, sent', async () => {
    await leftOpen();
    marker()!.last_sent_at = new Date().toISOString();
    expect(await tick()).toEqual(nothing);
    marker()!.last_sent_at = new Date(Date.now() - PAIN_ALERT_LEASE_MS - 1000).toISOString();
    expect(await tick()).toEqual({ sent: 1, missed: 0 });
    expect([...pushed].sort()).toEqual(EVERYBODY);
  });

  it('the answer was withdrawn, does not say pain, or was never saved: nobody is told', async () => {
    for (const change of [{ withdrawn_at: '2026-12-24T10:00:00Z' }, { pain: false }, null]) {
      await leftOpen();
      if (change) Object.assign(db.tables.workout_feedback[0], change);
      else db.tables.workout_feedback.length = 0;
      expect(await tick()).toEqual(nothing);
      expect(pushed).toEqual([]);
      expect(marker()).toMatchObject({ sent_count: 0, last_sent_at: null });
      clear();
    }
  });

  it('somebody was missed: the next try tells that one alone', async () => {
    await leftOpen();
    die = (id) => id === COACH;
    expect(await tick()).toEqual({ sent: 0, missed: 1 });
    die = () => false; pushed = [];
    expect(await tick()).toEqual(nothing); // the second try is due when the alert is 30 minutes old
    expect(await runOpenPainAlerts(db.client, new Date(Date.now() + 21 * MIN))).toEqual({ sent: 1, missed: 0 });
    expect(pushed).toEqual([`coach:${COACH}`]);
  });

  it('an outage does not use the tries up: they are spread over the 24 hours, and the others hear it once', async () => {
    await leftOpen();
    die = (id) => id === COACH;
    // The clock moves, not the row: created_at is part of the key.
    const start = Date.parse(String(marker()!.created_at));
    const tickAt = (age: number) => runOpenPainAlerts(db.client, new Date(start + age));
    const tried: number[] = [];
    for (let age = PAIN_ALERT_MIN_AGE_MS; age <= 24 * 60 * MIN; age += 5 * MIN) {
      if ((await tickAt(age)).missed) tried.push(age);
    }
    expect(tried).toHaveLength(5);
    PAIN_ALERT_TRY_AT_MS.forEach((at, i) => {
      expect(tried[i]).toBeGreaterThanOrEqual(at);
      expect(tried[i]).toBeLessThan(at + 6 * MIN);
    });
    expect([...pushed].sort()).toEqual(EVERYBODY.filter((p) => p !== `coach:${COACH}`));
  });

  it('back after an outage of hours: the next spaced try tells whoever was missed', async () => {
    await leftOpen(9 * 60 * MIN);
    marker()!.recur_interval = 4; // four tries failed
    expect(await tick()).toEqual(nothing); // the fifth is not due yet
    expect(await runOpenPainAlerts(db.client, new Date(Date.now() + 13 * 60 * MIN))).toEqual({ sent: 1, missed: 0 });
    expect([...pushed].sort()).toEqual(EVERYBODY);
  });

  it('a database that cannot say who already heard (before migration 400): nothing is sent', async () => {
    await leftOpen();
    fail = (q) => (q.columns === 'dedup_key' ? { code: '42703', message: 'column dedup_key does not exist' } : null);
    expect(await tick()).toEqual(nothing);
    expect(pushed).toEqual([]);
  });
});
