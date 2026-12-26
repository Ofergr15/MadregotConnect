import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';
import { setPushDryRun, type DryRunDevice } from '@/lib/push-dry-run';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * push_neutral_text (off): the phone says what kind of message it is, the inbox row keeps the whole text, and the same
 * people get both. The real senders and transport over one in-memory database; nothing leaves the process. Synthetic people.
 */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let failFlags = false;
const open = () => createMemoryDb({
  schema: SCHEMA, unique: { app_settings: [['key']] },
  defaults: { scheduled_notifications: () => ({ id: uid(), created_at: new Date().toISOString() }), store_orders: () => ({ id: uid(), created_at: new Date().toISOString() }) },
  fail: (q) => (failFlags && q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null),
});
let db = open();
let phones: DryRunDevice[] = [];
let caller: Record<string, unknown> = {};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }), requireCallerForAthlete: async () => ({ denied: null, caller }) }));

const { sendFeedbackAlerts } = await import('@/lib/feedback/feedback-alerts');
const { sendPainAlert } = await import('@/lib/feedback/pain-server');
const { runPainFollowups } = await import('@/lib/feedback/followups-server');
const podium = await import('@/lib/podium/notify');
const { neutralHeldCopy } = await import('@/lib/notifications/neutral-push');
const { notifyAthlete } = await import('@/lib/push');
const { GET: cron } = await import('@/app/api/cron/notifications/route');
const { PUT: availability } = await import('@/app/api/athletes/[id]/availability/route');
const { POST: painReport } = await import('@/app/api/pain-reports/route');
const { POST: order } = await import('@/app/api/store/orders/route');
const { POST: remind } = await import('@/app/api/admin/finance/remind/route');

const [RUNNER, TRAINEE, COACH, MENTOR, BOSS, PRODUCT, REPORT, ANSWER] = Array.from({ length: 8 }, uid);
const NOON = new Date('2026-12-23T10:00:00Z');
const ROUND = { id: 'r1', title: 'פודיום ינואר', budget: 150, locksAt: '2026-12-30T18:00:00Z', opensAt: '2026-12-20T08:00:00Z', audience: 'core', audienceIds: [], budgets: {} } as never;
const person = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, coach_id: COACH_ID, status: 'active', approved: true, created_at: '2026-01-01T00:00:00Z', role: 'runner', email: `${name}@example.test`,
  avatar_url: null, notification_prefs: null, is_youth: false, is_test_account: false, is_academy: false, extra_roles: [], ...over,
});
const post = (body: object) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) });
const flags = (...on: string[]) => {
  db.tables.feature_enablements = ['feedback_pain', ...on].map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true }));
};
const said = () => phones.map((p) => { const b = JSON.parse(p.body); return { to: p.athleteId, title: b.title as string, body: b.body as string, url: b.url as string, kind: b.kind as string }; })
  .sort((a, b) => `${a.to}${a.body}`.localeCompare(`${b.to}${b.body}`));
const rows = () => db.tables.scheduled_notifications.filter((n) => n.kind !== 'quiet_deferred')
  .map((n) => ({ to: n.audience_id as string, title: n.title_he as string, body: n.body_he as string, url: n.url as string, kind: n.kind as string }))
  .sort((a, b) => `${a.to}${a.body}`.localeCompare(`${b.to}${b.body}`));

function seed() {
  db = open(); phones = []; clearYouthCache();
  db.tables.athletes.push(
    person(RUNNER, 'Dana'), person(TRAINEE, 'Tal', { is_academy: true }), person(COACH, 'Coach', { role: 'coach' }),
    person(MENTOR, 'Mentor', { role: 'academy_coach' }), person(BOSS, 'Boss', { role: 'admin', email: SUPER_USER_EMAIL }),
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: MENTOR });
  db.tables.store_products.push({ id: PRODUCT, name_he: 'חולצה', name_en: 'Shirt', price: 120, active: true });
  db.tables.pain_reports.push({ id: REPORT, athlete_id: RUNNER, area: 'knee', severity: 8, effect: 'stopped', status: 'open', created_at: '2026-12-01T08:00:00Z', last_followup_on: null, escalated_at: null });
  for (const a of db.tables.athletes) db.tables.push_subscriptions.push({ id: uid(), athlete_id: a.id, endpoint: `https://push.example.test/${a.id}`, p256dh: 'k', auth: 'a', created_at: '2026-12-01T00:00:00Z' });
  caller = { athleteId: RUNNER, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false };
}
beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'cron-secret');
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  setPushDryRun((d) => { phones.push(d); return { ok: true }; });
  failFlags = false; seed(); flags();
});
afterEach(() => { setPushDryRun(null); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const pain = (athleteId: string, garminActivityId: number | null = null) => sendFeedbackAlerts(db.client as never, { athleteId, garminActivityId, painNew: true, hardNew: false, askNew: false, claim: null });
const update = (kind: 'approved' | 'rejected' | 'edited' | 'orderedFor') => () => podium.tellRunner({ athleteId: RUNNER, kind, round: ROUND, total: 190, actorId: null, actorName: 'Boss' });
const SEE = 'הפרטים במסך ההתראות';
/** kind, the send, a word the inbox row must keep, and exactly what each phone shows. */
const KINDS: Array<[string, () => Promise<unknown>, RegExp, { title: string; body: string }]> = [
  ['feedback_alert, no answer to open', () => pain(RUNNER), /כאב/, { title: '⚠️ משוב אימון', body: `Dana: דיווח חדש, ${SEE}` }],
  ['feedback_alert, the answer to open', () => {
    db.tables.workout_feedback.push({ id: ANSWER, athlete_id: RUNNER, garmin_activity_id: 777, pain: true });
    return pain(RUNNER, 777);
  }, /דיווח על כאב/, { title: '⚠️ משוב אימון', body: 'Dana: דיווח חדש, לחיצה פותחת אותו' }],
  ['feedback_alert, a trainee', () => pain(TRAINEE), /כאב/, { title: '⚠️ משוב אימון', body: `Tal: דיווח חדש, ${SEE}` }],
  ['pain_report', () => sendPainAlert(db.client as never, db.tables.pain_reports[0] as never), /כאב — חמור/, { title: '📋 דיווח חדש', body: 'Dana · לחיצה פותחת את הדיווח' }],
  ['pain_no_checkin', () => runPainFollowups(db.client as never, new Date('2026-12-23T07:00:00Z')), /כאב/, { title: '📋 דיווח בלי עדכון', body: 'Dana · אין עדכון כבר שבועיים, כדאי לבדוק' }],
  ['availability_change', () => availability(new Request('http://x', { method: 'PUT', body: JSON.stringify({ availability: 'injured' }) }) as never, { params: Promise.resolve({ id: RUNNER }) }), /פציעה/, { title: 'עדכון זמינות', body: `Dana · ${SEE}` }],
  ['store_order', () => order(post({ athleteId: RUNNER, items: [{ productId: PRODUCT, quantity: 2 }] }) as never), /240 ₪/, { title: '🛒 הזמנה חדשה בחנות', body: `Dana · פריטים: 1 · ${SEE}` }],
  ['podium_approval', () => podium.askApproval({ round: ROUND, athleteId: RUNNER, name: 'Dana', total: 190, orderId: 'o1' }), /₪190.*₪40/, { title: '🛒 הזמנת פודיום מחכה לאישור', body: `Dana · ${SEE}` }],
  ['podium_update approved', update('approved'), /₪40/, { title: '✅ ההזמנה שלך מפודיום אושרה', body: SEE }],
  ['podium_update rejected', update('rejected'), /מעל התקציב/, { title: '🛒 יש תשובה על ההזמנה שלך מפודיום', body: SEE }],
  ['podium_update edited', update('edited'), /₪190/, { title: '✏️ ההזמנה שלך מפודיום עודכנה', body: SEE }],
  ['podium_update ordered for', update('orderedFor'), /₪190/, { title: '🛒 הזמנה עבורך מפודיום · Boss', body: SEE }],
  ['podium_update delivered', () => podium.tellDelivered({ athleteId: RUNNER, round: ROUND, actorId: null, share: { got: { p: 1 }, missing: { q: 1 }, missingValue: 30, owes: 25 } as never }), /₪25/, { title: '📦 ההזמנה שלך מפודיום אצלך', body: SEE }],
  ['payment_reminder', async () => {
    caller = { athleteId: BOSS, role: 'admin', isSuperUser: true, isStaff: true };
    return remind(post({ athleteId: TRAINEE }) as never);
  }, /תזכורת תשלום/, { title: 'הודעה מהאקדמיה', body: SEE }],
];
const SAYS = /כאב|פציע|חמור|₪|\d\d|תשלום|תקציב|הוראת קבע/;

describe('the switch', () => {
  it('is off by default', () => { expect(FEATURES.push_neutral_text.defaultEnabled).toBe(false); });
});

describe.each(KINDS)('%s', (_name, send, keeps, phone) => {
  it.each([
    ['off', () => flags()],
    ['only for one person', () => { flags(); db.tables.feature_enablements.push({ feature: 'push_neutral_text', scope_type: 'athlete', scope_id: BOSS, enabled: true }); }],
  ])('%s: the phone shows the row\'s own text', async (_n, set) => {
    set(); await send();
    expect(phones.length).toBeGreaterThan(0);
    expect(said()).toEqual(rows());
    expect(`${rows()[0].title} ${rows()[0].body}`).toMatch(keeps);
  });

  it('on: the phone is neutral; the inbox rows, the people and the links are the same as off', async () => {
    await send();
    const before = { rows: rows(), to: said().map((s) => [s.to, s.url, s.kind]) };
    seed(); flags('push_neutral_text');
    await send();
    expect(rows()).toEqual(before.rows);
    expect(said().map((s) => [s.to, s.url, s.kind])).toEqual(before.to);
    for (const s of said()) {
      expect({ title: s.title, body: s.body }).toEqual(phone);
      expect(`${s.title} ${s.body}`).not.toMatch(SAYS);
    }
  });

  it('on, for who reads English: no Hebrew but the round\'s own name, and none of the words', async () => {
    flags('push_neutral_text');
    for (const a of db.tables.athletes) a.notification_prefs = { lang: 'en', locale: 'en', language: 'en' };
    await send();
    expect(phones.length).toBeGreaterThan(0);
    for (const s of said()) expect(`${s.title} ${s.body}`).not.toMatch(/[א-ת]|\bpain\b|injur|severe|₪|\d\d|payment|budget/i);
  });
});

describe('the podium round', () => {
  const round = (over: Record<string, unknown> = {}) => db.tables.podium_rounds.push({
    id: 'r1', title: 'פודיום ינואר', audience: 'core', audience_ids: null, opens_at: '2026-12-20T08:00:00Z', locks_at: '2026-12-30T18:00:00Z', budget: 150, sent_at: null,
    auto_notify: true, notify_title: null, notify_body: null, notified_open_ids: [], notified_remind_at: null, notified_lock_at: null, budgets: {}, ...over,
  });
  const raw = () => db.tables.podium_rounds[0];
  it.each([['the default text', {}], ['the admin\'s own text', { notify_title: 'הזמנה', notify_body: 'עד 150 ש"ח' }]])('open, %s: no budget on the phone, all of it in the inbox', async (_n, own) => {
    flags('push_neutral_text'); round(own);
    Object.assign(db.tables.athletes[0], { is_core_runner: true });
    await podium.sendOpenPush(db.client as never, ROUND, raw());
    expect(said()).toHaveLength(1);
    expect(said()[0].title).toBe('🛒 פודיום ינואר פתוחה');
    expect(said()[0].body).toContain(SEE);
    expect(said()[0].body).not.toContain('150');
    expect(rows()[0].body).toContain('150');
  });
});

describe('at night and on a second try', () => {
  const NIGHT = new Date('2026-12-23T21:30:00Z');
  const morning = async () => {
    vi.setSystemTime(new Date('2026-12-24T05:01:00Z'));
    expect((await cron(new Request('http://x', { headers: { authorization: 'Bearer cron-secret' } }) as never)).status).toBe(200);
  };
  const sends: Array<[string, () => Promise<unknown>, string]> = [
    ['pain_report', () => sendPainAlert(db.client as never, db.tables.pain_reports[0] as never), '📋 דיווח חדש'],
    ['feedback_alert', () => pain(RUNNER), '⚠️ משוב אימון'],
  ];
  it.each(sends)('%s held over the night: neutral in the morning, the inbox row whole', async (_n, send, title) => {
    vi.setSystemTime(NIGHT); flags('push_neutral_text', 'pain_alert_management');
    await send();
    expect(phones).toEqual([]);
    await morning();
    expect(phones.length).toBeGreaterThan(0);
    for (const s of said()) { expect(s.title).toBe(title); expect(`${s.title} ${s.body}`).not.toMatch(SAYS); }
    for (const r of rows()) expect(`${r.title} ${r.body}`).toMatch(/כאב/);
  });
  it.each(sends)('%s held before the switch was on: still neutral, and nobody is named', async (_n, send) => {
    vi.setSystemTime(NIGHT); flags('pain_alert_management');
    await send();
    flags('push_neutral_text', 'pain_alert_management');
    await morning();
    expect(phones.length).toBeGreaterThan(0);
    for (const s of said()) expect(s).toMatchObject({ title: 'Madregot', body: 'יש דיווח חדש, לפתיחה באפליקציה' });
  });
  it('off: the held one is sent as it was held', async () => {
    vi.setSystemTime(NIGHT); flags();
    await sends[0][1](); await morning();
    for (const s of said()) expect(s.title).toBe('🩹 דיווח כאב — חמור');
  });
  it('a held text that is not a pain alert is left alone', () => {
    const own = { title: 'תוכנית', body: 'בלי כאב השבוע' };
    expect(neutralHeldCopy('quiet:plan_ready', own)).toBe(own);
    expect(neutralHeldCopy('quiet:pain_report', { title: '🩹 Pain report', body: 'Dana' }).body).toBe('There is a new report. Open the app to read it.');
  });
  it('a second try of a pain alert: neutral too', async () => {
    flags('push_neutral_text');
    const claim = { id: uid(), objectId: 'pain:1', at: NOON.toISOString(), rest: [] } as never;
    await sendFeedbackAlerts(db.client as never, { athleteId: TRAINEE, garminActivityId: null, painNew: true, hardNew: false, askNew: false, claim });
    expect(phones.length).toBeGreaterThan(0);
    for (const s of said()) expect(`${s.title} ${s.body}`).not.toMatch(SAYS);
  });
});

describe('not read, and not asked for', () => {
  it('the switch not read: the row\'s own text on the phone', async () => {
    failFlags = true;
    await update('approved')();
    expect(said()).toEqual(rows());
  });
  it('a sender with no text for the phone: the row\'s own, switch or no switch', async () => {
    flags('push_neutral_text');
    await notifyAthlete({ athleteId: RUNNER, kind: 'coach_message', url: '/inbox', title: 'הודעה', body: 'שלום' });
    expect(said()).toEqual(rows());
  });
  it('every sender of these kinds hands over a text for the phone', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? (n === '__tests__' ? [] : files(p)) : /\.ts$/.test(n) ? [p] : [];
    });
    const KIND = /kind: '(feedback_alert|pain_report|pain_no_checkin|availability_change|store_order|payment_reminder|academy_morning|podium_(?!reminder)\w+)'/g;
    let seen = 0;
    for (const f of files(join(process.cwd(), 'src'))) {
      const s = readFileSync(f, 'utf8');
      if (!/notifyStaff\(|notifyAthletes?\(/.test(s)) continue;
      for (const m of s.matchAll(KIND)) {
        seen++;
        expect(s.slice(m.index, (m.index ?? 0) + 1900), `${f}: ${m[0]}`).toMatch(/pushCopy|phoneSays\(/);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(14);
  });
});
