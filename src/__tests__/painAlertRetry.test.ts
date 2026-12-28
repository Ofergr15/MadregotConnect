import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { onMovedClock } from './helpers/moved-clock';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { PAIN_ALERT_LEASE_MS, painAlertId } from '@/lib/feedback/pain-alert-ledger';

/**
 * POST /api/workout-feedback: a pain that was saved while the alert never went out. The retry must send it
 * once: not lost, not twice, to the same people as a first try. Everything below lib/push is the real code
 * (notifyStaff too); nothing leaves the process. Synthetic people only.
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
      scheduled_notifications: ['id', 'kind', 'title_he', 'title_en', 'body_he', 'body_en', 'url', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'created_at', 'object_id', 'dedup_key'],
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

/** The server fails right after the save: the first read the alert needs throws. */
const failAfterSave = () => {
  fail = (q) => { if (q.table === 'athletes' && q.columns === 'name, avatar_url') throw new Error('gone'); return null; };
};

describe('the first try fails after saving', () => {
  it('nobody was told, the answer is saved; the retry tells everybody once, and a third save nobody', async () => {
    failAfterSave();
    expect((await post()).status).toBe(500);
    expect(db.tables.workout_feedback[0]).toMatchObject({ pain: true });
    expect(pushed).toEqual([]);

    fail = () => null;
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, painTo: 'coach', noCoach: false });
    expect([...pushed].sort()).toEqual(EVERYBODY);

    // The answer to the retry may have been lost: a third one still says whom the coach's side is.
    expect(await (await post()).json()).toEqual({ success: true, painTo: 'coach', noCoach: false });
    expect(pushed).toHaveLength(4);
    expect(db.tables.workout_feedback).toHaveLength(1);
  });

  it('a retry that sends another field only (the feel tap) also finishes the alert', async () => {
    failAfterSave();
    await post();
    fail = () => null;
    expect((await post({ feel: 4 })).status).toBe(200);
    expect([...pushed].sort()).toEqual(EVERYBODY);
  });

  it('a process that died while sending: the retry waits its turn, then tells only who has not heard', async () => {
    await post();
    // As a kill in the middle leaves it: taken, not told, and the coach's alert not out.
    Object.assign(marker()!, { sent_count: 0, last_sent_at: new Date(Date.now() - PAIN_ALERT_LEASE_MS - 1000).toISOString() });
    const list = db.tables.scheduled_notifications;
    list.splice(list.findIndex((r) => r.audience_id === COACH), 1);
    pushed = [];
    expect((await post()).status).toBe(200);
    expect(pushed).toEqual([`coach:${COACH}`]);
    expect(marker()).toMatchObject({ sent_count: 1 });
  });
});

describe('two retries at once', () => {
  it('one alert to each person, and both answers are a success', async () => {
    failAfterSave();
    await post();
    fail = () => null;
    const both = await Promise.all([post(), post()]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    for (const r of both) expect(await r.json()).toMatchObject({ painTo: 'coach' });
    expect([...pushed].sort()).toEqual(EVERYBODY);
  });

  it('two first tries at once, with a very hard run in them: the same', async () => {
    const both = await Promise.all([post({ pain: true, difficulty: 10 }), post({ pain: true, difficulty: 10 })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect([...pushed].sort()).toEqual(EVERYBODY);
  });

  it('while the other is still sending, a retry is not told "done"', async () => {
    let open = () => {};
    gate = new Promise<void>((r) => { open = r; });
    const first = post();
    await vi.waitFor(() => expect(marker()?.last_sent_at).toBeTruthy());
    const { value: second, ms } = await onMovedClock(() => post());
    expect(ms).toBe(3000); // it looked ten times whether the other one was through
    expect(second.status).toBe(500);
    expect(await second.json()).toMatchObject({ saved: true });
    open();
    expect((await first).status).toBe(200);
    expect([...pushed].sort()).toEqual(EVERYBODY);
  });
});

describe('somebody was missed', () => {
  it('the coach\'s alert fails: the answer is not a success, and the retry reaches the coach alone', async () => {
    die = (id) => id === COACH;
    const res = await post();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ saved: true });
    expect(pushed).not.toContain(`coach:${COACH}`);
    die = () => false; pushed = [];
    expect((await post()).status).toBe(200);
    expect(pushed).toEqual([`coach:${COACH}`]);
  });

  it('who the coach is could not be read: not a success; the retry reaches the coach', async () => {
    fail = (q) => (q.table === 'academy_trainee_coaches' ? timeout : null);
    expect((await post()).status).toBe(500);
    fail = () => null; pushed = [];
    expect((await post()).status).toBe(200);
    expect(pushed).toEqual([`coach:${COACH}`]);
  });

  it('one phone took the staff push and the rows were not written: the others are told on the retry', async () => {
    takes = (id) => id === ADMIN; noRows = true;
    expect((await post()).status).toBe(500);
    expect(pushed).not.toContain(`staff:${HEAD}`);
    takes = () => true; noRows = false; pushed = [];
    expect((await post()).status).toBe(200);
    expect(pushed).toContain(`staff:${HEAD}`);
  });

  it('the head coach could not be read: not a success; the retry reaches him alone', async () => {
    const heads = (q: Q) => q.table === 'athletes' && q.columns === 'id' && q.filters.some((f) => f.startsWith('email='));
    fail = (q) => (heads(q) ? timeout : null);
    expect((await post()).status).toBe(500);
    expect(pushed).not.toContain(`staff:${HEAD}`);
    fail = () => null; pushed = [];
    expect((await post()).status).toBe(200);
    expect(pushed).toEqual([`staff:${HEAD}`]);
  });

  it('the staff list could not be read, routed or admins: not a success; the retry reaches the admin', async () => {
    for (const bad of [
      (q: Q) => q.table === 'notification_routing',
      (q: Q) => q.table === 'athletes' && q.columns === 'id' && q.filters.some((f) => f === 'role=eq.admin'),
    ]) {
      fail = (q) => (bad(q) ? timeout : null);
      expect((await post()).status).toBe(500);
      fail = () => null;
      expect((await post()).status).toBe(200);
      expect(pushed.filter((p) => p === `staff:${ADMIN}`)).toHaveLength(1);
      await post({ pain: false }); pushed = [];
      await new Promise((r) => setTimeout(r, 2)); // created_at is part of the key
    }
  });
});

describe('what stays as it was', () => {
  it('an old answer that already says pain has no row: a re-save tells nobody', async () => {
    db.tables.workout_feedback.push({ id: uid(), athlete_id: TRAINEE, garmin_activity_id: 777, pain: true, feel: 1 });
    expect((await post()).status).toBe(200);
    expect(await (await post()).json()).toEqual({ success: true }); // and nobody is said to have been told
    expect(pushed).toEqual([]);
  });

  it('a pain taken back and reported again is told again', async () => {
    await post();
    await post({ pain: false });
    expect(marker()).toBeUndefined();
    await new Promise((r) => setTimeout(r, 2)); // created_at is part of the key
    await post();
    expect([...pushed].sort()).toEqual([...EVERYBODY, ...EVERYBODY].sort());
  });

  it('the row cannot be written: nothing is saved and nobody told, so the retry starts over', async () => {
    fail = (q) => (q.table === 'scheduled_notifications' && q.op === 'insert' ? timeout : null);
    expect((await post()).status).toBe(500);
    expect(db.tables.workout_feedback).toHaveLength(0);
    fail = () => null;
    await post();
    expect([...pushed].sort()).toEqual(EVERYBODY);
  });

  it('the row names neither the pain nor a screen, and is a ledger row the inbox leaves out', async () => {
    await post();
    expect(marker()).toMatchObject({ kind: 'feedback_alert_ledger', title_he: 'ledger', body_he: '777', url: `#ledger:feedback-alert:${ID}`, last_sent_at: null });
    expect(JSON.stringify(marker())).not.toMatch(/pain|כאב/i);
  });
});
