import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';
import { setPushDryRun, type DryRunDevice } from '@/lib/push-dry-run';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';

/** Q11: the pack leader sees who is new in the pack and sends one welcome. The real routes and senders over one in-memory database. */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let failing: string | null = null;
/** An insert that is written and still answers with an error, as after a timeout: which rows. */
let writtenButFailed: ((r: Record<string, unknown>) => boolean) | null = null;
const open = () => createMemoryDb({
  schema: SCHEMA, unique: { app_settings: [['key']] },
  defaults: { scheduled_notifications: () => ({ id: uid(), created_at: new Date().toISOString() }) },
  fail: (q) => {
    const timeout = { code: '57014', message: 'timeout' };
    if (failing && (failing === q.table || failing === `${q.op}:${q.table}`)) return timeout;
    if (failing === 'inbox' && q.op === 'insert' && Array.isArray(q.payload) && q.payload[0]?.kind === 'pack_welcome') return timeout;
    const one = (Array.isArray(q.payload) ? q.payload[0] : q.payload) as Record<string, unknown> | null;
    if (q.op !== 'insert' || !one || !writtenButFailed?.(one)) return null;
    db.tables[q.table].push({ id: uid(), created_at: new Date().toISOString(), ...one });
    return timeout;
  },
});
let db = open();
/** What went to a phone: the push layer runs for real, and nothing leaves the process. */
let phones: DryRunDevice[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));

const { GET, POST, PATCH } = await import('@/app/api/packs/[id]/newcomers/route');
const { runPackJoinPushes } = await import('@/lib/packs/welcome-server');
const { deferredStillEligible, deferredCategory } = await import('@/lib/notifications/quiet-deferred');
const { readLine } = await import('@/lib/packs/welcome');

const [P1, P2, OTHER, LEADER, LEADER2, STAFF, NEW, MOVED, OLD] = Array.from({ length: 9 }, uid);
const NOW = new Date('2026-12-23T10:00:00Z'); // noon in Israel
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const person = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, coach_id: COACH_ID, group_id: P2, status: 'active', approved: true, approved_at: ago(400), created_at: ago(401), role: 'runner', phone: '050', email: `${name}@example.test`,
  avatar_url: null, notification_prefs: null, is_youth: false, is_test_account: false, availability: null, availability_set_by: null, is_academy: false, ...over,
});
const joined = (id: string, over: Record<string, unknown> = {}) => person(id, 'Noa Levi', { approved_at: ago(2), created_at: ago(3), ...over });
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const moved = (id: string, to: string, days: number, by: string) =>
  db.tables.athlete_pack_history.push({ id: uid(), athlete_id: id, group_id: to, from_date: ago(days).slice(0, 10), created_at: ago(days), changed_by: by });
const as = (athleteId: string, over = {}) => { caller = { athleteId, isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'], ...over }; };
const call = async (fn: typeof GET, body?: unknown, pack = P2) => {
  const res = await fn(new Request('http://x/api', body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: pack }) });
  return { status: res.status, body: await res.json() };
};
const names = async () => { const r = await call(GET); return r.body.newcomers?.map((n: { athleteId: string }) => n.athleteId) ?? r; };
const inbox = (id: string) => db.tables.scheduled_notifications.filter((n) => n.audience_id === id && n.status === 'sent');
const flag = (enabled: boolean) => { db.tables.feature_enablements = [{ feature: 'pack_leader_welcome', scope_type: 'club', scope_id: '*', enabled }]; };
const device = (athlete_id: string) => db.tables.push_subscriptions.push({ id: uid(), athlete_id, endpoint: `https://push.example.test/${athlete_id}`, p256dh: 'k', auth: 'a', created_at: ago(1) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  phones = []; setPushDryRun((d) => { phones.push(d); return { ok: true }; });
  failing = null; writtenButFailed = null; db = open(); clearYouthCache(); flag(true); as(LEADER);
  db.tables.groups.push({ id: P1, name: 'Group 1', coach_id: COACH_ID }, { id: P2, name: 'Group 2', coach_id: COACH_ID }, { id: OTHER, name: 'Walkers', coach_id: COACH_ID });
  db.tables.pack_leaders.push({ pack_id: P2, athlete_id: LEADER }, { pack_id: P2, athlete_id: LEADER2 });
  db.tables.athletes.push(person(LEADER, 'Dana Cohen'), person(LEADER2, 'Gil'), person(STAFF, 'Coach', { role: 'coach', group_id: null }),
    joined(NEW), person(MOVED, 'Avi'), person(OLD, 'Old'));
  moved(MOVED, P2, 5, 'coach');
});
afterEach(() => { setPushDryRun(null); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('who may see it', () => {
  it('the switch is off by default, and off is 404 with nothing sent', async () => {
    expect(FEATURES.pack_leader_welcome.defaultEnabled).toBe(false);
    db.tables.feature_enablements = [];
    for (const r of [await call(GET), await call(POST, { athleteId: NEW }), await call(PATCH, { notify: true })]) expect(r).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    expect(inbox(NEW)).toEqual([]);
  });

  it('only the current leader of this pack: not a member, not staff, not a leader of another pack, not one who was replaced', async () => {
    as(OLD); expect((await call(GET)).status).toBe(403);
    as(STAFF, { isStaff: true, isSuperUser: true, role: 'coach' }); expect((await call(GET)).status).toBe(403);
    expect((await call(POST, { athleteId: NEW })).status).toBe(403);
    as(LEADER); expect((await call(GET, undefined, P1)).status).toBe(403);
    expect((await call(GET)).status).toBe(200);
    db.tables.pack_leaders = [];
    expect((await call(GET)).status).toBe(403);
  });

  it('not a group that is no pack 1-3, nor one of under-21s only; one under-21 member does not close it', async () => {
    db.tables.pack_leaders.push({ pack_id: OTHER, athlete_id: LEADER });
    expect(await call(GET, undefined, OTHER)).toMatchObject({ status: 404, body: { code: 'not_found' } });
    const young = uid();
    db.tables.athletes.push(joined(young, { is_youth: true }));
    expect(await names()).toEqual([NEW, MOVED]);
    expect(await call(POST, { athleteId: young })).toMatchObject({ status: 409, body: { code: 'not_new' } });
    for (const a of db.tables.athletes) if (a.group_id === P2) a.is_youth = true;
    clearYouthCache();
    expect(await call(GET)).toMatchObject({ status: 404, body: { code: 'not_found' } });
  });
});

describe('who is new', () => {
  it('let in or moved in by staff in the last 14 days: a first name and a photo, and nothing else', async () => {
    const { body } = await call(GET);
    expect(body.newcomers).toEqual([
      { athleteId: NEW, firstName: 'Noa', avatarUrl: null, since: ago(2) },
      { athleteId: MOVED, firstName: 'Avi', avatarUrl: null, since: ago(5) },
    ]);
    expect(body).toMatchObject({ text: { title: 'ברוכים הבאים לדבוקה 2', body: 'מאת Dana Cohen' }, lineMax: 140, notify: false });
  });

  it('not after 14 days, not a pack they picked themselves, not an old member who was approved again', async () => {
    row(NEW).approved_at = ago(15); row(NEW).created_at = ago(16);
    db.tables.athlete_pack_history[0].changed_by = 'self';
    row(OLD).approved_at = ago(1);
    expect(await names()).toEqual([]);
  });

  it.each([
    ['removed', { status: 'removed' }], ['not approved', { approved: false }], ['in another pack by now', { group_id: P1 }], ['a test account', { is_test_account: true }],
    ['paused by staff', { availability: 'paused', availability_set_by: 'coach' }], ['injured, by staff', { availability: 'injured', availability_set_by: 'coach' }],
  ])('%s: not listed and not sent to', async (_n, over) => {
    Object.assign(row(NEW), over);
    expect(await names()).toEqual([MOVED]);
    expect(await call(POST, { athleteId: NEW })).toMatchObject({ status: 409, body: { code: 'not_new' } });
    expect(inbox(NEW)).toEqual([]);
  });

  it('paused by themselves is listed; whoever blocked the leader is not', async () => {
    Object.assign(row(NEW), { availability: 'paused', availability_set_by: 'self' });
    db.tables.athlete_blocks.push({ blocker_athlete_id: MOVED, blocked_athlete_id: LEADER });
    expect(await names()).toEqual([NEW]);
  });

  it('on a break with days that staff set: not listed until it is over', async () => {
    const on = (until: string) => Object.assign(row(NEW), { availability: 'paused', availability_set_by: 'coach', academy_pause_reason: JSON.stringify({ break: 'trip', from: '2026-12-20', until }) });
    on('2026-12-23');
    expect(await names()).toEqual([MOVED]);
    on('2026-12-22');
    expect(await names()).toContain(NEW);
  });

  it('the people not read: nothing is offered and nothing is sent', async () => {
    failing = 'athletes';
    for (const r of [await call(GET), await call(POST, { athleteId: NEW })]) expect(r.status).toBeGreaterThanOrEqual(400);
    expect(db.tables.scheduled_notifications).toEqual([]);
  });

  it.each(['feature_enablements', 'groups', 'pack_leaders', 'athlete_pack_history', 'athlete_blocks', 'app_settings'])('%s not read: an error, never "nobody new", and nothing is sent', async (table) => {
    failing = table;
    expect(await call(GET)).toMatchObject({ status: 500, body: { code: 'internal' } });
    expect((await call(POST, { athleteId: NEW })).status).toBe(500);
    expect(db.tables.scheduled_notifications).toEqual([]);
  });
});

describe('the welcome', () => {
  it('one inbox row from the leader, with their line, and one push; then nobody can send another', async () => {
    device(NEW);
    expect(await call(POST, { athleteId: NEW, line: '  נפגשים\nביום שלישי!  ' })).toEqual({ status: 200, body: { ok: true, athleteId: NEW } });
    expect(inbox(NEW)).toMatchObject([{ kind: 'pack_welcome', actor_athlete_id: LEADER, title_he: 'ברוכים הבאים לדבוקה 2', body_he: 'Dana Cohen: נפגשים ביום שלישי!' }]);
    expect(phones.map((p) => p.athleteId)).toEqual([NEW]);
    expect(await names()).toEqual([MOVED]);
    as(LEADER2);
    expect(await call(POST, { athleteId: NEW })).toMatchObject({ status: 409, body: { code: 'already_welcomed' } });
    expect(inbox(NEW)).toHaveLength(1);
  });

  it('two taps at once send one', async () => {
    const out = await Promise.all([call(POST, { athleteId: NEW }), call(POST, { athleteId: NEW }), call(POST, { athleteId: NEW })]);
    expect(out.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(inbox(NEW)).toHaveLength(1);
  });

  it('marked under 21 after the lists were read: not sent', async () => {
    expect(await names()).toEqual([NEW, MOVED]); // the lists are in memory now
    row(NEW).is_youth = true;
    expect(await call(POST, { athleteId: NEW })).toMatchObject({ status: 409, body: { code: 'not_new' } });
    expect(db.tables.scheduled_notifications).toEqual([]);
    expect(db.tables.app_settings).toEqual([]);
  });

  const later = () => vi.setSystemTime(new Date(Date.now() + 7 * 60_000));

  it('a claim that was not written sends nothing', async () => {
    failing = 'insert:app_settings';
    expect((await call(POST, { athleteId: NEW })).status).toBe(500);
    expect(inbox(NEW)).toEqual([]);
  });

  it('nothing arrived: "not known", nobody sends it meanwhile, and after a few minutes one of two taps does', async () => {
    failing = 'insert:scheduled_notifications';
    expect(await call(POST, { athleteId: NEW })).toMatchObject({ status: 503, body: { code: 'not_known' } });
    failing = null;
    expect(await names()).toEqual([MOVED]);
    expect(await call(POST, { athleteId: NEW })).toMatchObject({ status: 409, body: { code: 'in_progress' } });
    later();
    expect(await names()).toEqual([NEW, MOVED]);
    const out = await Promise.all([call(POST, { athleteId: NEW }), call(POST, { athleteId: NEW })]);
    expect(out.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(inbox(NEW)).toHaveLength(1);
  });

  it('an inbox row that was written though the answer was an error: it was sent, and not twice', async () => {
    writtenButFailed = (r) => r.kind === 'pack_welcome';
    expect((await call(POST, { athleteId: NEW })).status).toBe(200);
    writtenButFailed = null; later();
    expect(await call(POST, { athleteId: NEW })).toMatchObject({ status: 409, body: { code: 'already_welcomed' } });
    expect(inbox(NEW)).toHaveLength(1);
  });

  it('a claim that was written though the answer was an error, or a crash after it: back on the list, not lost', async () => {
    writtenButFailed = (r) => String(r.key).startsWith('packwelcome:');
    expect((await call(POST, { athleteId: NEW })).status).toBe(500);
    writtenButFailed = null;
    expect(await names()).toEqual([MOVED]);
    later();
    expect((await call(POST, { athleteId: NEW })).status).toBe(200);
    expect(inbox(NEW)).toHaveLength(1);
  });

  it('whether it arrived is not readable: an error, never "already welcomed", and nothing is sent', async () => {
    failing = 'insert:scheduled_notifications';
    await call(POST, { athleteId: NEW });
    later(); failing = 'select:scheduled_notifications';
    for (const r of [await call(GET), await call(POST, { athleteId: NEW })]) expect(r).toMatchObject({ status: 500, body: { code: 'internal' } });
    failing = null;
    expect(inbox(NEW)).toEqual([]);
  });

  it('the line: up to 140 characters, no link; a refused one uses nothing up', async () => {
    expect(readLine('א'.repeat(140))).toMatchObject({ ok: true });
    expect(readLine('ריצה של 5.30 בבוקר, נתראה ב-06:00. מחכים')).toMatchObject({ ok: true });
    expect(readLine('a\u202Eb\u200Fc')).toEqual({ ok: true, line: 'abc' });
    expect(await call(POST, { athleteId: NEW, line: 'א'.repeat(141) })).toMatchObject({ status: 400, body: { code: 'line_too_long' } });
    for (const ok of ['נתראה.מחכים לך', 'בשבת 26.12.26, 05:30-06:45', 'חימום 06.00 - 07.30', '5 10 15 20 ק"מ', 'מחכים...בואו', '10,000 מ׳ ב-39:59', '👨\u200D👩\u200D👧 ❤️\u200D🔥 🏴\u{E0067}\u{E007F}']) {
      expect(readLine(ok), ok).toEqual({ ok: true, line: ok });
    }
    for (const line of ['https://a.b', 'www.site', 'bit.ly/x', 'chat.example.com', 'me@site', 'wa.me/972', 'bit.\u200Bly/x',
      'bit.\u200Dly/x', 'bit.\u00ADly/x', 'bit.\u061Cly/x', 'bit.\uFE0Fly', 'bit\uFF0Ely', 'bit\u3002ly', 'אתר.ישראל', 'אתר.קום/א', 'пример.рф', '1.2.3.4/x',
      '050-1234567', '050 123 4567', '05 01 23 45 67', '+972 50 123 4567', '03-1234567', '050.123.4567', '٠٥٠١٢٣٤٥٦٧']) {
      expect(await call(POST, { athleteId: NEW, line }), line).toMatchObject({ status: 400, body: { code: 'line_has_link' } });
    }
    expect((await call(POST, { athleteId: NEW })).status).toBe(200);
  });

  it('nobody sends it while looking at the app as the leader', async () => {
    as(LEADER, { viewingAsBy: 'admin' });
    expect((await call(POST, { athleteId: NEW })).status).toBe(403);
    expect((await call(PATCH, { notify: true })).status).toBe(403);
  });
});

describe('at night', () => {
  const held = () => db.tables.scheduled_notifications.filter((n) => n.kind === 'quiet_deferred');
  beforeEach(() => { vi.setSystemTime(new Date('2026-12-23T21:30:00Z')); device(NEW); });

  it('the inbox has it now, and the push waits for the end of their quiet hours', async () => {
    expect((await call(POST, { athleteId: NEW })).status).toBe(200);
    expect(inbox(NEW)).toHaveLength(1);
    expect(phones).toEqual([]);
    expect(held()).toMatchObject([{ created_by: 'quiet:pack_welcome', audience_id: NEW, actor_athlete_id: LEADER, status: 'scheduled' }]);
    expect(held()[0].next_run_at.slice(0, 16)).toBe('2026-12-24T05:00');
    expect(deferredCategory(held()[0])).toBe('teammates');
  });

  it('whoever turned "teammates" off gets no push, now or in the morning', async () => {
    row(NEW).notification_prefs = { teammates: false };
    expect((await call(POST, { athleteId: NEW })).status).toBe(200);
    expect(held()).toEqual([]);
    expect(phones).toEqual([]);
  });

  it('the push is held and the inbox failed: that is a welcome, so a second tap holds no second push', async () => {
    failing = 'inbox';
    expect((await call(POST, { athleteId: NEW })).status).toBe(200);
    failing = null; vi.setSystemTime(new Date(Date.now() + 7 * 60_000));
    expect(await call(POST, { athleteId: NEW })).toMatchObject({ status: 409, body: { code: 'already_welcomed' } });
    expect(held()).toHaveLength(1);
    expect((await deferredStillEligible(db.client as never, held()[0])).ok).toBe(true);
  });

  it('in the morning: not to somebody marked under 21 or who blocked the leader, nor from a leader who left or was replaced', async () => {
    await call(POST, { athleteId: NEW });
    const ok = async () => (await deferredStillEligible(db.client as never, held()[0])).ok;
    const but = async (change: () => void, undo: () => void) => { change(); expect(await ok()).toBe(false); undo(); expect(await ok()).toBe(true); };
    await but(() => { row(NEW).is_youth = true; }, () => { row(NEW).is_youth = false; });
    await but(() => { db.tables.athlete_blocks.push({ blocker_athlete_id: NEW, blocked_athlete_id: LEADER }); }, () => { db.tables.athlete_blocks = []; });
    await but(() => { row(LEADER).status = 'removed'; }, () => { row(LEADER).status = 'active'; });
    const leaders = db.tables.pack_leaders;
    await but(() => { db.tables.pack_leaders = []; }, () => { db.tables.pack_leaders = leaders; });
  });

  it('in the morning it is asked again: not to somebody who left the pack or the club, nor with the switch off', async () => {
    await call(POST, { athleteId: NEW });
    const ok = async () => (await deferredStillEligible(db.client as never, held()[0])).ok;
    expect(await ok()).toBe(true);
    row(NEW).group_id = P1; expect(await ok()).toBe(false);
    Object.assign(row(NEW), { group_id: P2, status: 'removed' }); expect(await ok()).toBe(false);
    row(NEW).status = 'active'; flag(false); expect(await ok()).toBe(false);
    flag(true); failing = 'athletes'; expect(await ok()).toBe(false);
  });
});

describe('"somebody joined", to the leader', () => {
  const run = () => runPackJoinPushes(db.client as never, new Date());
  const told = (id: string) => inbox(id).filter((n) => n.kind === 'pack_join');
  beforeEach(() => { device(LEADER); device(LEADER2); });

  it('off until the leader asks; then one for whoever joined in the last two days, once', async () => {
    expect(await run()).toBe(0);
    row(LEADER).notification_prefs = { teammates: false, language: 'he' };
    expect(await call(PATCH, { notify: true })).toEqual({ status: 200, body: { notify: true } });
    expect(row(LEADER).notification_prefs).toEqual({ teammates: false, language: 'he', packJoins: true });
    expect((await call(GET)).body.notify).toBe(true);
    expect(await run()).toBe(1);
    expect(told(LEADER)).toMatchObject([{ title_he: 'חדש בדבוקה 2', body_he: 'הצטרפות חדשה: Noa. אפשר לשלוח ברכה מעמוד הדבוקה.' }]);
    expect(told(LEADER2)).toEqual([]);
    expect(await run()).toBe(0);
  });

  it('not in their quiet hours, not with the switch off, not after they stopped leading, not about somebody welcomed', async () => {
    row(LEADER).notification_prefs = { packJoins: true, quietHours: { enabled: true, from: '11:00', to: '13:00' } };
    expect(await run()).toBe(0);
    row(LEADER).notification_prefs = { packJoins: true };
    flag(false); expect(await run()).toBe(0);
    flag(true);
    const leaders = db.tables.pack_leaders; db.tables.pack_leaders = [];
    expect(await run()).toBe(0);
    db.tables.pack_leaders = leaders;
    as(LEADER2); await call(POST, { athleteId: NEW });
    expect(await run()).toBe(0);
    expect(told(LEADER)).toEqual([]);
  });

  it('off is silent: only the switch is read, and a table that fails is not met', async () => {
    flag(false); db.log.length = 0; failing = 'pack_leaders';
    expect(await run()).toBe(0);
    expect(db.log.map((q) => q.table)).toEqual(['feature_enablements']);
    failing = 'feature_enablements';
    expect(await run()).toBe(0);
  });

  it('a failed read sends nothing and uses nothing up', async () => {
    row(LEADER).notification_prefs = { packJoins: true };
    failing = 'athlete_pack_history';
    await expect(run()).rejects.toBeTruthy();
    failing = null;
    expect(await run()).toBe(1);
  });
});
