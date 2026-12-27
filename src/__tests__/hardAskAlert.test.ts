import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { PAIN_ALERT_LEASE_MS, feedbackAlertId, type AlertWhy } from '@/lib/feedback/pain-alert-ledger';
import { runOpenPainAlerts } from '@/lib/feedback/pain-alert-job';
import { CLUB_SCOPE_ID, FEATURES } from '@/lib/features/flags';

/**
 * The "very hard run" and "please answer" alerts, kept like the pain alert behind notif_hard_ask_alert_retry: one that a
 * dead request left open is finished by the next save or by the tick, once, to the same people. Everything below
 * lib/push is the real code. Synthetic people only.
 */
const TRAINEE = uid(); const COACH = uid(); const MANAGER = uid(); const HEAD = uid(); const ADMIN = uid();
/** On the routed list, and may not see this runner's pain. */
const CLUB_COACH = uid();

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
/** The same, with the reason the text names. */
let said: string[] = [];
let routed: string[] | null = null;
vi.mock('@/lib/notifications/routing', async (orig) => ({ ...(await orig<object>()), recipientsForKind: async () => routed }));
const REASON: Record<string, string> = { 'דיווח על כאב': 'pain', 'קושי גבוה מאוד': 'hard', 'בקשת משוב': 'ask' };
const reasonIn = (body: string) => Object.entries(REASON).find(([he]) => body.includes(he))?.[1] ?? '?';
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
  sendPushLocalized: async (subs: Array<{ athlete_id: string }>, copy: (l: string) => { body: string }) => {
    if (gate) await gate;
    const took = subs.map((s) => s.athlete_id).filter(takes);
    for (const id of took) { pushed.push(`staff:${id}`); said.push(`staff:${id}:${reasonIn(copy('he').body)}`); }
    return { sent: took.length, byAthlete: Object.fromEntries(took.map((id) => [id, 1])) };
  },
  persistNotifications: (rows: Row[]) => persistNotifications(rows),
  notifyAthlete: async (o: Row & { copy: (l: string) => { title: string; body: string } }) => {
    if (gate) await gate;
    if (die(o.athleteId)) throw new Error('down');
    pushed.push(`coach:${o.athleteId}`);
    said.push(`coach:${o.athleteId}:${reasonIn(o.copy('he').body)}`);
    await persistNotifications([{ ...o, title: o.copy('he').title }]);
    return { subscriptions: 1, delivered: 1 };
  },
}));

const { POST } = await import('@/app/api/workout-feedback/route');
const post = (body: Record<string, unknown> = { feel: 2 }) => POST(new Request('http://x/api/workout-feedback', {
  method: 'POST', body: JSON.stringify({ athleteId: TRAINEE, activityId: 777, ...body }),
}));
const EVERYBODY = [`staff:${ADMIN}`, `staff:${HEAD}`, `coach:${COACH}`, `coach:${MANAGER}`].sort();
const EVERYBODY_SAID = (why: AlertWhy) => EVERYBODY.map((p) => `${p}:${why}`);
const record = (why: AlertWhy) => db.tables.scheduled_notifications.find((r) => r.id === feedbackAlertId(TRAINEE, 777, why));
const records = () => db.tables.scheduled_notifications.filter((r) => r.kind === 'feedback_alert_ledger');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fail = () => null; die = () => false; gate = null; pushed = []; said = []; routed = null; takes = () => true; noRows = false;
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
    { id: CLUB_COACH, name: 'Club coach', role: 'coach' },
    { id: ADMIN, name: 'Admin', role: 'admin' },
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: COACH });
  db.tables.athlete_activities.push({ id: uid(), athlete_id: TRAINEE, garmin_activity_id: 777 });
});

const MIN = 60_000;
const FEATURE = 'notif_hard_ask_alert_retry';
const on = (feature = FEATURE) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true });
const off = () => { db.tables.feature_enablements.length = 0; };
const tick = () => runOpenPainAlerts(db.client);
const nothing = { sent: 0, missed: 0 };
const HARD = { feel: 2, difficulty: 9 };
const ASK = { feel: 2, wantsFeedback: true };
/** The server fails right after the save: the first read the alert needs throws. */
const dead = async (body: Record<string, unknown>) => {
  fail = (q) => { if (q.table === 'athletes' && q.columns === 'name, avatar_url') throw new Error('gone'); return null; };
  const res = await post(body);
  fail = () => null;
  expect(pushed).toEqual([]);
  return res.status;
};
const aged = (ms = 10 * MIN) => { for (const r of records()) r.created_at = new Date(Date.now() - ms).toISOString(); };
const heard = () => [...said].sort();
const reset = () => { pushed = []; said = []; };

describe('the switch off', () => {
  it('is the default: sent as before, no record, and one lost after the save stays lost', async () => {
    expect(FEATURES[FEATURE].defaultEnabled).toBe(false);
    await post(HARD);
    expect(heard()).toEqual(EVERYBODY_SAID('hard'));
    expect(records()).toEqual([]);
    reset();
    expect(await dead({ ...HARD, ...ASK })).toBe(500);
    expect((await post()).status).toBe(200);
    expect(await tick()).toEqual(nothing);
    expect(said).toEqual([]);
  });

  it('the pain tick alone leaves these records', async () => {
    on(); await dead(HARD); aged(); off(); on('notif_pain_alert_job');
    expect(await tick()).toEqual(nothing);
    expect(said).toEqual([]);
  });

  it('taken back while it was off, said again once it is on: told again', async () => {
    on(); await post(HARD); off();
    await post({ difficulty: 5 });
    on(); reset();
    await new Promise((r) => setTimeout(r, 2)); // created_at is part of the key
    await post(HARD);
    expect(heard()).toEqual(EVERYBODY_SAID('hard'));
  });
});

describe.each([['hard', HARD], ['ask', ASK]] as const)('%s, the switch on', (why, body) => {
  beforeEach(() => { on(); });

  it('a save that works: the same people, once', async () => {
    expect((await post(body)).status).toBe(200);
    expect((await post(body)).status).toBe(200);
    expect(heard()).toEqual(EVERYBODY_SAID(why));
    expect(records()).toHaveLength(1);
  });

  it('the server failed after the save: the answer is a success, and any next save tells everybody once', async () => {
    expect(await dead(body)).toBe(200);
    expect(record(why)).toMatchObject({ sent_count: 0, last_sent_at: null });
    await post({ feel: 4 });
    await post({ feel: 3 });
    expect(heard()).toEqual(EVERYBODY_SAID(why));
  });

  it('nobody saves again: the tick tells everybody, once', async () => {
    await dead(body); aged();
    expect(await tick()).toEqual({ sent: 1, missed: 0 });
    expect(await tick()).toEqual(nothing);
    await post(body);
    expect(heard()).toEqual(EVERYBODY_SAID(why));
  });

  it('two saves and two ticks at once: once', async () => {
    await dead(body); aged();
    await Promise.all([tick(), post(body), tick(), post(body)]);
    expect(heard()).toEqual(EVERYBODY_SAID(why));
  });

  it('two first saves at once: once', async () => {
    await Promise.all([post(body), post(body)]);
    expect(heard()).toEqual(EVERYBODY_SAID(why));
  });

  it('older than 24 hours, withdrawn, or taken back: the tick tells nobody', async () => {
    await dead(body); aged(24 * 60 * MIN + 1000);
    expect(await tick()).toEqual(nothing);
    aged();
    db.tables.workout_feedback[0].withdrawn_at = '2026-12-24T10:00:00Z';
    expect(await tick()).toEqual(nothing);
    await post({ difficulty: 5, wantsFeedback: false });
    expect(records()).toEqual([]);
    expect(await tick()).toEqual(nothing);
    expect(said).toEqual([]);
  });

  it('taken back and said again is told again', async () => {
    await post(body);
    await post({ difficulty: 5, wantsFeedback: false });
    reset();
    await new Promise((r) => setTimeout(r, 2));
    await post(body);
    expect(heard()).toEqual(EVERYBODY_SAID(why));
  });

  it('the coach was missed: still a success, and the next save reaches the coach alone', async () => {
    die = (id) => id === COACH;
    expect((await post(body)).status).toBe(200);
    die = () => false; reset();
    await post({ feel: 4 });
    expect(said).toEqual([`coach:${COACH}:${why}`]);
  });

  it('a request that died while sending is waited for, then finished', async () => {
    await dead(body); aged();
    record(why)!.last_sent_at = new Date().toISOString();
    expect(await tick()).toEqual(nothing);
    record(why)!.last_sent_at = new Date(Date.now() - PAIN_ALERT_LEASE_MS - 1000).toISOString();
    expect(await tick()).toEqual({ sent: 1, missed: 0 });
    expect(heard()).toEqual(EVERYBODY_SAID(why));
  });

  it('an old answer without a record tells nobody', async () => {
    db.tables.workout_feedback.push({ id: uid(), athlete_id: TRAINEE, garmin_activity_id: 777, difficulty: 9, wants_feedback: true });
    await post(body);
    expect(said).toEqual([]);
  });
});

describe('together', () => {
  beforeEach(() => { on(); });

  it('both in one save are one alert, "very hard", as before; also when the tick finishes it', async () => {
    await post({ ...HARD, ...ASK });
    expect(heard()).toEqual(EVERYBODY_SAID('hard'));
    db.tables.workout_feedback.length = 0; db.tables.scheduled_notifications.length = 0; reset();
    await dead({ ...HARD, ...ASK }); aged();
    expect(await tick()).toEqual({ sent: 1, missed: 0 });
    await post({ ...HARD, ...ASK });
    expect(heard()).toEqual(EVERYBODY_SAID('hard'));
  });

  it('in two saves they are two alerts, as before', async () => {
    await post(HARD); await post(ASK);
    expect(heard()).toEqual([...EVERYBODY_SAID('hard'), ...EVERYBODY_SAID('ask')].sort());
  });

  it('the very hard one taken back before anybody heard: the question is still told', async () => {
    await dead({ ...HARD, ...ASK });
    await post({ difficulty: 5 });
    expect(heard()).toEqual(EVERYBODY_SAID('ask'));
  });
});

describe('with a pain in the same save', () => {
  /** What a save that works says: the pain to whoever may see it, the rest to the club coach. */
  const AS_BEFORE = [`staff:${ADMIN}:pain`, `staff:${HEAD}:pain`, `coach:${COACH}:pain`, `coach:${MANAGER}:pain`, `staff:${CLUB_COACH}:hard`].sort();
  const BOTH = { ...HARD, pain: true };
  beforeEach(() => { routed = [ADMIN, CLUB_COACH]; });

  it('the switch on or off: the same people hear the same', async () => {
    await post(BOTH);
    expect(heard()).toEqual(AS_BEFORE);
    db.tables.workout_feedback.length = 0; db.tables.scheduled_notifications.length = 0; reset();
    on();
    await post(BOTH); await post(BOTH);
    expect(heard()).toEqual(AS_BEFORE);
  });

  it('finished by a retry, or by the tick: the club coach hears "very hard" and never the pain', async () => {
    on(); on('notif_pain_alert_job');
    for (const finish of [() => post(BOTH), async () => { aged(); await tick(); }]) {
      expect(await dead(BOTH)).toBe(500);
      await finish();
      await post(BOTH);
      expect(heard()).toEqual(AS_BEFORE);
      db.tables.workout_feedback.length = 0; db.tables.scheduled_notifications.length = 0; reset();
    }
  });

  it('the coach was missed: the retry reaches the coach alone', async () => {
    on(); die = (id) => id === COACH;
    expect((await post(BOTH)).status).toBe(500);
    die = () => false; reset();
    expect((await post(BOTH)).status).toBe(200);
    expect(said).toEqual([`coach:${COACH}:pain`]);
  });

  it('the pain taken back before anybody heard: the very hard run is told, to everybody', async () => {
    on(); await dead(BOTH);
    await post({ pain: false });
    expect(heard()).toEqual([...EVERYBODY_SAID('hard'), `staff:${CLUB_COACH}:hard`].sort());
  });

  it('the pain went out in part and was then taken back: whoever heard "very hard" does not hear it again', async () => {
    on(); on('notif_pain_alert_job');
    for (const finish of [async () => {}, tick]) {
      die = (id) => id === COACH; // the coach was missed, so the pain's record stays open
      expect((await post(BOTH)).status).toBe(500);
      expect(said).toContain(`staff:${CLUB_COACH}:hard`);
      die = () => false; reset();
      if (finish === tick) { // the save that takes it back dies too, and the tick finishes
        // The clock is not moved: created_at is part of the key.
        await dead({ pain: false });
        expect(await runOpenPainAlerts(db.client, new Date(Date.now() + 31 * MIN))).toEqual({ sent: 1, missed: 0 });
      } else await post({ pain: false });
      await post({ feel: 4 });
      expect(heard()).toEqual(EVERYBODY_SAID('hard'));
      db.tables.workout_feedback.length = 0; db.tables.scheduled_notifications.length = 0; reset();
    }
  });

  it('taken back while the pain is still being sent: waits for that, then only who has not heard', async () => {
    on();
    let open = () => {};
    gate = new Promise<void>((r) => { open = r; });
    const first = post(BOTH);
    await vi.waitFor(() => expect(record('pain')?.last_sent_at).toBeTruthy());
    await vi.waitFor(() => expect(db.tables.workout_feedback[0]).toBeTruthy());
    expect((await post({ pain: false })).status).toBe(200);
    open(); gate = null;
    await first;
    expect(heard()).toEqual(AS_BEFORE);
    reset();
    record('hard')!.last_sent_at = new Date(Date.now() - PAIN_ALERT_LEASE_MS - 1000).toISOString();
    await post({ feel: 4 });
    expect(heard()).toEqual(EVERYBODY_SAID('hard'));
  });
});
