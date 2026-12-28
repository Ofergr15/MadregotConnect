// A member's own deletion that was cut off, and a super user who finishes it (lib/account/deletion-finish, behind `deletion_finish`).
// The real deletion code over an in-memory database with the real columns and a stand-in for the storage. No network. FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import schemaFile from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';
import { countView, differs } from '@/lib/account/count-view';
import { finishDeletion, lookAtDeletion, places } from '@/lib/account/deletion-finish';
import { HISTORY_CURSOR_KEY } from '@/lib/garmin/history-schedule';
import { keepRequestOpen, selfDeleteAccount, SELF_DELETE_BLOCKED_REASON, SELF_DELETE_LOGIN_GONE_REASON, SELF_DELETE_NOT_ANONYMISED_REASON, SELF_DELETE_REASON, SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_UNREAD_REASON } from '@/lib/account/self-delete';

const amazon = vi.hoisted(() => ({ deleted: [] as string[], down: false }));
vi.mock('@/lib/rekognition/client', () => ({ deleteFaces: async (ids: string[]) => { if (amazon.down) throw new Error('amazon is down'); amazon.deleted.push(...ids); } }));
vi.mock('@/lib/notifications/staff', () => ({ academyManagerIds: async () => [], notifyStaff: async () => ({ recipients: 1, sent: 1 }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
type Caller = { athleteId: string; isStaff: boolean; isSuperUser: boolean; viewingAsBy?: string };
let caller: Caller | null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => (caller ? { denied: caller.isStaff || caller.isSuperUser ? null : new Response('{}', { status: 403 }), caller } : { denied: new Response('{}', { status: 401 }), caller: null }),
}));

type Row = Record<string, any>;
const GONE = '11111111-1111-4111-8111-11111111111a';
const LIVING = '33333333-3333-4333-8333-33333333333c';
const RUN: Record<string, string> = { [GONE]: 'aaaaaaaa-0000-4000-8000-000000000001', [LIVING]: 'cccccccc-0000-4000-8000-000000000001' };
const FACE: Record<string, string> = { [GONE]: 'eeeeeeee-0000-4000-8000-000000000001', [LIVING]: 'eeeeeeee-0000-4000-8000-000000000003' };
const TABLES = (schemaFile as unknown as { tables: Record<string, { columns: string[] | Record<string, unknown> }> }).tables;
const SCHEMA: Record<string, string[]> = Object.fromEntries(Object.entries(TABLES).map(([t, v]) => [t, Array.isArray(v.columns) ? v.columns : Object.keys(v.columns)]));
const HOUR = 3_600_000;
const later = () => Date.now() + 2 * HOUR;

let db: ReturnType<typeof createMemoryDb>;
let fail: (q: QueryLog) => boolean;
let onOp: (q: QueryLog) => void;
let maxRows: number | undefined;
let files: Record<string, string[]>;
let storageDown: string | null;
let logins: string[];
let loginsFail: boolean;
let changes: string[];
const t = () => db.tables;
const person = (id: string) => t().athletes.find((a) => a.id === id)!;
const asks = (id = GONE) => t().account_deletion_requests.filter((r) => r.athlete_id === id);
const world = () => JSON.stringify([t(), files]);
const about = (id: string) => JSON.stringify([
  Object.entries(t()).filter(([k]) => k !== 'app_settings').map(([k, rows]) => [k, rows.filter((r) => JSON.stringify(r).includes(id) || JSON.stringify(r).includes(RUN[id]))]),
  Object.entries(files).map(([k, f]) => [k, f.filter((p) => p.includes(id) || p.includes(RUN[id]))]),
]);
const kinds = async (now = later()) => { const r = await lookAtDeletion(db.client as never, GONE, now); if ('refused' in r) throw new Error(r.refused); return r.left.kinds; };
const finish = (seen: Record<string, number>, now = later()) => finishDeletion(db.client as never, GONE, seen, now);

function things(id: string, k: string) {
  t().athlete_activities.push({ id: RUN[id], athlete_id: id, activity_name: 'Haifa Running', distance: 10_000, start_lat: 32.1, created_at: '2026-12-01T06:00:00.000Z' });
  t().pain_reports.push({ id: `pain-${k}`, athlete_id: id });
  t().pain_report_messages.push({ id: `pm-${k}`, report_id: `pain-${k}`, body: 'my knee' });
  t().workout_feedback.push({ id: `fb-${k}`, athlete_id: id });
  t().athlete_coach_notes.push({ id: `cn-${k}`, athlete_id: id, body: 'a note' });
  t().feedback.push({ id: `f-${k}`, athlete_id: id, message: 'it hurts, a lot', image_url: 'data:image/png;base64,AA' });
  t().academy_coach_decisions.push({ id: `cd-${k}`, athlete_id: id, reason: 'tired', evidence: { a: 1 } });
  t().feed_items.push({ id: `p-${k}`, author_athlete_id: id, body: 'words', media: [{ url: 'x' }], payload: { a: 1 }, deleted_at: '2026-12-20T00:00:00Z' });
  t().email_log.push({ id: `m-${k}`, athlete_id: id, recipients: [`${k}@example.test`], subject: 'hello', status: 'sent' });
  t().scheduled_notifications.push({ id: `n-${k}`, audience_type: 'athlete', audience_id: id, status: 'sent', kind: 'x', url: '/dashboard', title_he: 'hello', body_he: 'said' });
  t().gallery_photos.push({ id: `${k}0000000-0000-4000-8000-000000000001`, uploaded_by: id });
  t().photo_tags.push({ id: `pt-${k}`, athlete_id: id });
  files['run-gpx'].push(`${id}/7.gpx`, `${id}/8.gpx`);
  files['gallery-uploads'].push(`${k}0000000-0000-4000-8000-000000000001@640.webp`);
  files['reference-faces'].push(`athletes/${id}/selfie.jpg`);
  files.avatars.push(`${id}/u.jpg`, `${id}.jpg`);
  t().athlete_faces.push({ id: `af-${k}`, athlete_id: id, rekognition_face_id: FACE[id] });
  t().athlete_devices.push({ id: `d-${k}`, athlete_id: id, apns_token: `apns-${k}`, device_name: 'a phone', revoked_at: null });
  t().device_tokens.push({ id: `dt-${k}`, device_id: `d-${k}`, token_hash: 'h', revoked_at: null });
  t().athlete_wellness.push({ id: `w-${k}`, athlete_id: id });
  t().activity_streams.push({ activity_id: RUN[id] });
  t().feed_comments.push({ id: `c-${k}`, athlete_id: id, body: 'words', deleted_at: null });
  t().pack_leaders.push({ pack_id: `pk-${k}`, athlete_id: id });
}

/** The row and the request as they are when the process was cut off right after both were written: everything else is still there. */
function cutOff(reason = SELF_DELETE_UNFINISHED_REASON) {
  Object.assign(person(GONE), { name: 'חבר/ה לשעבר', email: `deleted+${GONE}@invalid`, strava_auth: null, garmin_auth: null });
  const at = new Date().toISOString();
  t().account_deletion_requests.push({ id: 'ask', athlete_id: GONE, status: 'pending', reason, created_at: at, handled_at: at, handled_by: null });
  logins = logins.filter((l) => !l.startsWith('gone'));
}

beforeEach(() => {
  fail = () => false; onOp = () => {}; maxRows = undefined; storageDown = null; loginsFail = false; changes = []; amazon.deleted = []; amazon.down = false;
  caller = { athleteId: LIVING, isStaff: true, isSuperUser: true };
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  const options = { schema: SCHEMA, counts: true, fail: (q: QueryLog) => {
    if (q.op !== 'select') { onOp(q); changes.push(q.table); }
    return fail(q) ? { code: '57014', message: `timeout for ${GONE}` } : null;
  } };
  Object.defineProperty(options, 'maxRows', { get: () => maxRows });
  db = createMemoryDb(options);
  files = Object.fromEntries(['run-gpx', 'run-chat', 'gallery-uploads', 'reference-faces', 'face-crops', 'avatars', 'feed-media'].map((b) => [b, []]));
  logins = ['gone@example.test', 'living@example.test'];
  const client = db.client as any;
  client.rpc = async (_fn: string, { target: id }: { target: string }) => { // anonymise_athlete (193), what matters here
    onOp({ table: 'rpc', op: 'rpc', filters: [] } as never);
    Object.assign(person(id), { name: 'חבר/ה לשעבר', email: `deleted+${id}@invalid`, strava_auth: null, garmin_auth: null });
    for (const r of asks(id)) if (r.status === 'pending') Object.assign(r, { status: 'done', handled_at: new Date().toISOString(), handled_by: null });
    return { data: null, error: null };
  };
  client.auth = { admin: {
    listUsers: async ({ page }: { page: number }) => (loginsFail
      ? { data: { users: [] }, error: { message: 'down' } }
      : { data: { users: page === 1 ? logins.map((email) => ({ id: email, email })) : [], total: logins.length }, error: null }),
    deleteUser: async (id: string) => { onOp({ table: 'login', op: 'delete', filters: [] } as never); logins = logins.filter((l) => l !== id); return { error: null }; },
  } };
  client.storage = { from: (bucket: string) => ({
    list: async (folder: string, o: { offset?: number; limit?: number; search?: string } = {}) => {
      if (storageDown === bucket) return { data: null, error: { message: 'storage down' } };
      const names = files[bucket].filter((p) => !folder || p.startsWith(`${folder}/`)).map((p) => (folder ? p.slice(folder.length + 1) : p));
      const top = [...new Set(names.map((n) => n.split('/')[0]))].filter((n) => !o.search || n.includes(o.search)).sort();
      const from = o.offset ?? 0;
      return { data: top.slice(from, from + (o.limit ?? 100)).map((name) => ({ name, id: names.includes(name) ? `f-${name}` : null })), error: null };
    },
    remove: async (paths: string[]) => { onOp({ table: bucket, op: 'delete', filters: [] } as never); changes.push(bucket); files[bucket] = files[bucket].filter((p) => !paths.includes(p)); return { data: paths, error: null }; },
  }) };
  for (const [id, k, name, email] of [[GONE, 'a', 'Dana Levi', 'gone@example.test'], [LIVING, 'c', 'Gil Levi', 'living@example.test']]) {
    t().athletes.push({ id, name, email, role: 'runner', status: 'active' });
    things(id, k);
  }
  t().feature_enablements.push({ id: 'sw', feature: 'deletion_finish', scope_type: 'club', scope_id: '*', enabled: true });
});

describe('a deletion cut off at any moment', () => {
  /** Before every write of one real deletion: everything as a process that is killed right there leaves it. */
  async function moments(asked: boolean, everything = true) {
    if (asked) t().account_deletion_requests.push({ id: 'mine', athlete_id: GONE, status: 'pending', reason: 'moving away', created_at: new Date().toISOString(), handled_at: null, handled_by: null });
    const out: Array<{ at: string; tables: Row; files: Record<string, string[]>; logins: string[] }> = [];
    onOp = (q) => out.push(structuredClone({ at: `${q.table} ${q.op}`, tables: { ...t() }, files, logins }));
    const row = { ...person(GONE) } as never;
    expect((await selfDeleteAccount(db.client as never, row, 'gone@example.test', { everything })).failed).toEqual([]);
    onOp = () => {};
    return out;
  }
  const back = (m: Awaited<ReturnType<typeof moments>>[number]) => {
    const s = structuredClone(m);
    for (const k of Object.keys(t())) t()[k] = s.tables[k] ?? [];
    files = s.files; logins = s.logins; changes = [];
  };

  it.each([[true], [false]])('finished to the end from every moment after the anonymise, never before it (a request of their own: %s)', async (asked) => {
    const living = about(LIVING);
    const cuts = await moments(asked);
    const done = about(GONE);
    let before = 0, between = 0, after = 0;
    for (const m of cuts) {
      back(m);
      const alive = person(GONE).email === 'gone@example.test';
      const phone = t().athlete_devices.find((d) => d.id === 'd-a')!;
      // The account is alive: so is its phone.
      if (alive) expect(phone.revoked_at, m.at).toBeNull();
      const was = world();
      const look = await lookAtDeletion(db.client as never, GONE, later());
      expect(world(), m.at).toBe(was);
      if ('refused' in look) {
        expect(look.refused, m.at).toBe('not_started');
        expect(await finish({})).toEqual({ refused: 'not_started' });
        expect(world(), m.at).toBe(was);
        if (alive) before++; else between++;
        continue;
      }
      expect(alive, m.at).toBe(false);
      after++;
      expect(await finish(look.left.kinds), m.at).toMatchObject({ finished: true, failed: [], left: { items: 0 } });
      expect(asks().map((r) => [r.status, r.reason, r.handled_by])).toEqual([['done', SELF_DELETE_REASON, GONE]]);
      expect(person(GONE).status).toBe('removed');
      expect(t().athlete_devices.find((d) => d.id === 'd-a')).toMatchObject({ apns_token: null, device_name: null });
      expect(t().athlete_devices.find((d) => d.id === 'd-a')!.revoked_at).not.toBeNull();
      expect(t().device_tokens.find((d) => d.id === 'dt-a')!.revoked_at).not.toBeNull();
      const plain = (s: string) => s.replace(/20\d\d-[0-9T:.-]+Z/g, 'T').replace(/"id":"[^"]*","athlete_id":"[^"]*","reason"/g, '"reason"');
      if (asked) expect(plain(about(GONE)), m.at).toBe(plain(done));
      expect(about(LIVING), m.at).toBe(living);
    }
    expect(before).toBeGreaterThan(10);
    expect(after).toBeGreaterThan(8);
    expect(between).toBe(1); // between the anonymise and the open request: no row says that it was their own deletion
  });

  it.each([[true], [false]])('with the full deletion off: finished to the end from every moment after the request was opened (a request of their own: %s)', async (asked) => {
    const living = about(LIVING);
    let finished = 0, refused = 0;
    for (const m of await moments(asked, false)) {
      back(m);
      if (person(GONE).email === 'gone@example.test') continue;
      const look = await lookAtDeletion(db.client as never, GONE, later());
      if ('refused' in look) { // right after the anonymise, or closed already with every step done
        expect(look.refused, m.at).toBe('not_started');
        if (person(GONE).status !== 'removed') refused++;
        continue;
      }
      expect(asks().filter((r) => r.status === 'pending').map((r) => r.reason), m.at).toEqual([asked ? `${SELF_DELETE_LOGIN_GONE_REASON}\nmoving away` : SELF_DELETE_LOGIN_GONE_REASON]);
      expect(await finish(look.left.kinds), m.at).toMatchObject({ finished: true, failed: [], left: { items: 0 } });
      expect(about(LIVING), m.at).toBe(living);
      finished++;
    }
    expect(finished).toBeGreaterThan(8);
    expect(refused).toBe(1);
  });

  it('the phone goes with the very first writes after the anonymise', async () => {
    const at = (await moments(true)).map((m) => m.at);
    const from = at.indexOf('rpc rpc');
    expect(at.slice(from, from + 4)).toEqual(['rpc rpc', 'account_deletion_requests update', 'device_tokens update', 'athlete_devices update']);
    expect(at.slice(0, from).filter((x) => x.includes('device'))).toEqual([]);
  });
});

describe('the open request', () => {
  beforeEach(() => { vi.mocked(console.error).mockClear(); });
  const said = () => vi.mocked(console.error).mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('request'));
  const ask = (reason: string | null) => t().account_deletion_requests.push({ id: 'mine', athlete_id: GONE, status: 'pending', reason, created_at: new Date().toISOString(), handled_at: null, handled_by: null });

  it('a step fails after the login with the full deletion off: staff can finish it', async () => {
    fail = (q) => q.op === 'delete' && q.table === 'activity_streams';
    expect((await selfDeleteAccount(db.client as never, { ...person(GONE) } as never, 'gone@example.test', {})).ok).toBe(false);
    fail = () => false;
    expect(asks().map((r) => [r.status, r.reason])).toEqual([['pending', SELF_DELETE_LOGIN_GONE_REASON]]);
    expect(await finish(await kinds())).toMatchObject({ finished: true });
    expect(asks().map((r) => [r.status, r.reason])).toEqual([['done', SELF_DELETE_REASON]]);
  });
  it('the logins cannot be read on a resume: the rest is finished, and it stays open', async () => {
    cutOff(SELF_DELETE_LOGIN_GONE_REASON);
    loginsFail = true;
    const r = await selfDeleteAccount(db.client as never, { ...person(GONE) } as never, null, { resume: true });
    expect(r.failed).toEqual([expect.stringMatching(/^auth: /)]);
    expect(person(GONE).status).toBe('removed');
    expect(asks().map((x) => [x.status, x.reason])).toEqual([['pending', SELF_DELETE_LOGIN_GONE_REASON]]);
  });
  it('the row still has its name: it is not finished here', async () => {
    ask(SELF_DELETE_NOT_ANONYMISED_REASON);
    logins = [];
    expect(await lookAtDeletion(db.client as never, GONE, later())).toEqual({ refused: 'not_started' });
  });

  it('the reason was not written: false, and only the code is logged', async () => {
    ask('moving away');
    fail = (q) => q.op === 'update' && q.table === 'account_deletion_requests';
    expect(await keepRequestOpen(db.client as never, GONE)).toBe(false);
    expect(asks()[0].reason).toBe('moving away');
    expect(said()).toEqual([expect.stringMatching(/: 57014$/)]);
  });
  it('it cannot be read, or not added: false', async () => {
    fail = (q) => q.op === 'select' && q.table === 'account_deletion_requests';
    expect(await keepRequestOpen(db.client as never, GONE)).toBe(false);
    fail = (q) => q.op === 'insert' && q.table === 'account_deletion_requests';
    expect(await keepRequestOpen(db.client as never, GONE)).toBe(false);
    expect(asks()).toEqual([]);
  });
  it('one bad read is asked again; one that they sent in between gets the reason', async () => {
    ask('moving away');
    let times = 1;
    fail = (q) => q.op === 'select' && q.table === 'account_deletion_requests' && times-- > 0;
    expect(await keepRequestOpen(db.client as never, GONE)).toBe(true);
    expect(asks()[0].reason).toBe(`${SELF_DELETE_BLOCKED_REASON}\nmoving away`);
    t().account_deletion_requests = [];
    let sent = false;
    fail = (q) => { if (q.op !== 'insert' || q.table !== 'account_deletion_requests' || sent) return false; sent = true; ask('from the website'); return true; };
    expect(await keepRequestOpen(db.client as never, GONE)).toBe(true);
    expect(asks().map((r) => r.reason)).toEqual([`${SELF_DELETE_BLOCKED_REASON}\nfrom the website`]);
    expect(said()).toEqual([]);
  });

  it.each([true, false])('it cannot be opened again after the anonymise (full deletion %s): logged with the code only, and the deletion goes on', async (everything) => {
    ask(null);
    let gone = false;
    onOp = (q) => { if (q.table === 'rpc') gone = true; };
    let times = 1;
    fail = (q) => gone && q.op === 'update' && q.table === 'account_deletion_requests' && times-- > 0;
    expect((await selfDeleteAccount(db.client as never, { ...person(GONE) } as never, 'gone@example.test', { everything })).failed).toEqual([]);
    expect(said()).toEqual([expect.stringMatching(/their request was not opened again: 57014$/)]);
    expect(asks().map((r) => r.status)).toEqual(['done', 'done']);
  });
});

describe('the look', () => {
  it('changes nothing, and says numbers with no name, address or id', async () => {
    cutOff();
    const before = world();
    const r = await lookAtDeletion(db.client as never, GONE, later());
    expect(world()).toBe(before);
    expect(changes).toEqual([]);
    expect(amazon.deleted).toEqual([]);
    expect(r).toMatchObject({ left: { kinds: { 'files run-gpx': 2, 'files avatars': 2, 'face templates': 1, 'face rows': 1, pain_report_messages: 1, 'live phones and watches': 1, 'still listed in the club': 1, activity_streams: 1, pack_leaders: 1 } } });
    for (const secret of [GONE, 'Levi', '@', 'hurts', 'לשעבר']) expect(JSON.stringify(r)).not.toContain(secret);
  });
  it('more files than one page holds are all counted, and all go', async () => {
    cutOff();
    files['run-gpx'].push(...Array.from({ length: 2300 }, (_, i) => `${GONE}/x${i}.gpx`));
    expect(await lookAtDeletion(db.client as never, GONE, later())).toMatchObject({ left: { kinds: { 'files run-gpx': 2302 } } });
    expect(await finish(await kinds())).toMatchObject({ finished: true });
    expect(files['run-gpx']).toEqual([`${LIVING}/7.gpx`, `${LIVING}/8.gpx`]);
  });
});

describe('finishing', () => {
  it('the same total with other kinds: nothing is deleted', async () => {
    cutOff();
    const n = await kinds();
    t().pain_reports.push({ id: 'late', athlete_id: GONE });
    t().pack_leaders = t().pack_leaders.filter((x) => x.athlete_id !== GONE);
    const r = await finish(n) as { changed: { items: number } };
    expect(r.changed.items).toBe(Object.values(n).reduce((a, b) => a + b, 0));
    expect(changes).toEqual([]);
  });
  it('somebody comes back while it is counted: refused, nothing is deleted', async () => {
    cutOff();
    const n = await kinds();
    let counted = false; // the phones are the last thing that is counted
    fail = (q) => { if (q.table === 'athlete_devices' && !counted) { counted = true; logins.push(`deleted+${GONE}@invalid`); } return false; };
    expect(await finish(n)).toEqual({ refused: 'in_use' });
    expect(counted).toBe(true);
    expect(changes).toEqual([]);
  });
  it('their place in the Garmin history is counted and goes, the others stay; not read = not known', async () => {
    cutOff();
    const at = { page: 3, updatedAt: '2026-11-30T00:00:00Z' };
    t().app_settings.push({ key: HISTORY_CURSOR_KEY, value: JSON.stringify({ [GONE]: at, [LIVING]: at }), updated_at: '2026-11-30T00:00:00Z' });
    const n = await kinds();
    expect(n['place in the Garmin history']).toBe(1);
    fail = (q) => q.op === 'select' && q.table === 'app_settings' && q.filters.join().includes(HISTORY_CURSOR_KEY);
    expect(await lookAtDeletion(db.client as never, GONE, later())).toMatchObject({ refused: 'not_read', where: 'garmin history' });
    fail = () => false;
    expect(await finish(n)).toMatchObject({ finished: true });
    expect(JSON.parse(t().app_settings.find((x) => x.key === HISTORY_CURSOR_KEY)!.value)).toEqual({ [LIVING]: at });
  });
  it('their own words beside the stop reason: still found, and the words are counted and go', async () => {
    cutOff(`${SELF_DELETE_BLOCKED_REASON}\nmoving away`);
    const n = await kinds();
    expect(n.account_deletion_requests).toBe(1);
    amazon.down = true;
    await finish(n);
    expect(asks()).toHaveLength(1);
    expect(asks()[0].status).toBe('pending');
    expect(asks()[0].reason).not.toContain('moving');
    amazon.down = false;
    expect(await finish(await kinds())).toMatchObject({ finished: true });
    expect(asks().map((a) => a.reason)).toEqual([SELF_DELETE_REASON]);
  });
  it('words of theirs that begin like our reasons are theirs: counted, and they go', async () => {
    cutOff();
    const old = (id: string, reason: string) => t().account_deletion_requests.push({ id, athlete_id: GONE, status: 'cancelled', reason, created_at: '2026-01-01T00:00:00Z', handled_at: null, handled_by: null });
    old('w1', 'self-service: my knee hurts'); old('w2', `${SELF_DELETE_REASON} my knee`); old('w3', `${SELF_DELETE_REASON}\nmy knee`); old('w4', SELF_DELETE_BLOCKED_REASON);
    const n = await kinds();
    expect(n.account_deletion_requests).toBe(3);
    expect(await finish(n)).toMatchObject({ finished: true });
    expect(asks().filter((a) => a.id !== 'ask').map((a) => a.reason)).toEqual([null, null, SELF_DELETE_REASON, SELF_DELETE_BLOCKED_REASON]);
  });
  it('another number than the one looked at: nothing is deleted', async () => {
    cutOff();
    const n = await kinds();
    t().pain_reports.push({ id: 'late', athlete_id: GONE });
    const before = world();
    expect(await finish(n)).toMatchObject({ changed: { kinds: { ...n, pain_reports: n.pain_reports + 1 } } });
    expect(world()).toBe(before);
    expect(changes).toEqual([]);
  });
  it('Amazon is down: not finished, the request stays open, the rows with the ids stay; the next time finishes it', async () => {
    cutOff(SELF_DELETE_BLOCKED_REASON);
    amazon.down = true;
    expect(await finish(await kinds())).toMatchObject({ finished: false, failed: ['faces'] });
    expect(asks()).toHaveLength(1);
    expect(asks()[0].status).toBe('pending');
    expect(t().athlete_faces.find((r) => r.athlete_id === GONE)?.rekognition_face_id).toBe(FACE[GONE]);
    amazon.down = false;
    expect(await finish(await kinds())).toMatchObject({ finished: true });
    expect(amazon.deleted).toEqual([FACE[GONE]]);
  });
  it('the face rows were not read in the member\'s own last try: only they are left, and they are finished here', async () => {
    cutOff(SELF_DELETE_UNREAD_REASON);
    fail = (q) => q.op === 'select' && q.table === 'athlete_faces';
    const r = await selfDeleteAccount(db.client as never, person(GONE) as never, null, { resume: true, everything: true });
    expect(r.failed).toEqual([expect.stringMatching(/^faces unread: /)]);
    fail = () => false;
    expect(asks().map((a) => [a.status, a.reason])).toEqual([['pending', SELF_DELETE_UNREAD_REASON]]);
    const n = await kinds();
    expect(Object.keys(n).filter((k) => !k.startsWith('face '))).toEqual([]);
    expect(n['face rows']).toBe(1);
    expect(await finish(n)).toMatchObject({ finished: true });
    expect(amazon.deleted).toEqual([FACE[GONE]]);
  });
  it('a write that fails: not finished, still open, and no id is said', async () => {
    cutOff();
    const n = await kinds();
    fail = (q) => q.op === 'update' && q.table === 'athlete_devices';
    const r = await finish(n);
    expect(r).toMatchObject({ finished: false, failed: ['device', 'devices'] });
    expect(JSON.stringify((r as { failed: string[] }).failed)).not.toContain('d-a');
    expect(asks().map((a) => a.status)).toEqual(['pending']);
  });
  it('where it stopped: nothing after the word "device" is said, a Hebrew name or a new line in it either', () => {
    const NAMES = ['שם בדיקה', 'שֵׁם בְּדִיקָה', "ג'ו בן-בדיקה", 'שם\nבדיקה', 'שם\r\nבדיקה', 'שם\u2028בדיקה', 'שם בדיקה 🏃'];
    for (const n of NAMES) {
      expect(places([`device ${n}`, `device ${GONE}: ${n}`, `device ${n}: ${GONE}\nlaps: ${n}`]), n).toEqual(['device']);
      expect(places([`devices: ${n}`, `laps: device ${n}`]), n).toEqual(['devices', 'laps']);
      expect(places([n, `${n} device`]), n).toEqual(['unknown']);
      // The same as with the flag that this build target can't take.
      const flagged = new RegExp('^device .*', 's');
      for (const s of [`device ${n}`, `device ${n}\n${n}`, `x device ${n}`, `device\n${n}`, 'device ', 'device']) expect(s.replace(/^device [\s\S]*/, 'device'), s).toBe(s.replace(flagged, 'device'));
    }
  });
  it('something is there again after it: open again, not "finished"', async () => {
    cutOff();
    const n = await kinds();
    onOp = (q) => { if (q.table === 'account_deletion_requests') t().pain_reports.push({ id: `again-${t().pain_reports.length}`, athlete_id: GONE }); };
    expect(await finish(n)).toMatchObject({ finished: false, left: { kinds: { pain_reports: 1 } } });
    expect(asks().filter((a) => a.status === 'pending').map((a) => a.reason)).toEqual([SELF_DELETE_UNFINISHED_REASON]);
  });
});

describe('who can be finished', () => {
  const doubts: Array<[string, string, () => void]> = [
    ['the address is not the deleted one', 'not_started', () => { person(GONE).email = 'gone@example.test'; }],
    ['the deleted address of another id', 'not_started', () => { person(GONE).email = `deleted+${LIVING}@invalid`; }],
    ['the row has a name again', 'not_started', () => { person(GONE).name = 'Dana Levi'; }],
    ['the address alone, with no request', 'not_started', () => { t().account_deletion_requests = []; }],
    ['a request in their own words', 'not_started', () => { asks()[0].reason = 'please delete me'; }],
    ['a request with no reason', 'not_started', () => { asks()[0].reason = null; }],
    ['the request was closed', 'not_started', () => { asks()[0].status = 'done'; }],
    ['they took it back', 'not_started', () => { asks()[0].status = 'cancelled'; }],
    ['somebody of the staff handled it', 'not_started', () => { asks()[0].handled_by = LIVING; }],
    ['connected to Strava', 'in_use', () => { person(GONE).strava_auth = 'x'; }],
    ['connected to Garmin', 'in_use', () => { person(GONE).garmin_auth = 'x'; }],
    ['a login at the Strava address', 'in_use', () => { person(GONE).strava_athlete_id = 77; logins.push('strava_77@strava.madregot.local'); }],
    ['a login at the deleted address', 'in_use', () => { logins.push(`deleted+${GONE}@invalid`); }],
    ['a staff role', 'in_use', () => { person(GONE).extra_roles = ['coach']; }],
    ['a super user', 'in_use', () => { person(GONE).is_super_user = true; }],
    ['a run that came later', 'in_use', () => { t().athlete_activities.push({ id: 'late', athlete_id: GONE, created_at: new Date(Date.now() + 1.5 * HOUR).toISOString() }); }],
    ['another account joined into it later', 'in_use', () => { t().athlete_merge_log.push({ id: 'ml', real_id: GONE, duplicate_id: 'x', ran_at: new Date(Date.now() + HOUR).toISOString() }); }],
  ];
  it.each(doubts)('%s: %s, and nothing changes', async (_name, code, doubt) => {
    cutOff();
    doubt();
    const before = world();
    expect(await lookAtDeletion(db.client as never, GONE, later())).toEqual({ refused: code });
    expect(await finish({})).toEqual({ refused: code });
    expect(world()).toBe(before);
    expect(changes).toEqual([]);
  });
  it('touched in the last hour: it may still be running', async () => {
    cutOff();
    expect(await finish({}, Date.now() + 0.9 * HOUR)).toEqual({ refused: 'still_running' });
    asks()[0].created_at = '2025-01-01T00:00:00.000Z'; // an old request that the deletion opened again
    expect(await finish({}, Date.now() + 0.9 * HOUR)).toEqual({ refused: 'still_running' });
    expect(changes).toEqual([]);
  });
  it.each(['', 'x', '%', `${GONE},${LIVING}`, LIVING.replace('3', '9')])('"%s" is nobody', async (id) => {
    expect(await finishDeletion(db.client as never, id, {}, later())).toEqual({ refused: 'not_found' });
    expect(changes).toEqual([]);
  });
});

describe('a read that fails or is short is never "nothing left"', () => {
  const refused = async () => {
    const before = world();
    const look = await lookAtDeletion(db.client as never, GONE, later());
    expect(look).toMatchObject({ refused: 'not_read' });
    expect(JSON.stringify(look)).not.toContain(GONE);
    expect(await finish({})).toMatchObject({ refused: 'not_read' });
    expect(world()).toBe(before);
    expect(changes).toEqual([]);
  };
  beforeEach(() => cutOff());
  it.each(['athletes', 'account_deletion_requests', 'athlete_activities', 'athlete_merge_log', 'pain_reports', 'gallery_photos', 'app_settings', 'athlete_faces', 'detected_faces', 'athlete_devices', 'feed_comments', 'athlete_wellness', 'activity_streams', 'pack_leaders', 'health_declarations', 'academy_candidates', 'plan_push_status', 'sign_in_sessions'])('%s fails', async (table) => {
    fail = (q) => q.op === 'select' && q.table === table;
    await refused();
  });
  it('the logins fail', async () => { loginsFail = true; await refused(); });
  it.each(['run-gpx', 'reference-faces', 'avatars', 'feed-media'])('the files of %s fail', async (bucket) => { storageDown = bucket; await refused(); });
  it('the server gives fewer rows than there are, and says nothing', async () => {
    t().athlete_activities.push({ id: 'aaaaaaaa-0000-4000-8000-000000000002', athlete_id: GONE, created_at: '2026-01-01T00:00:00Z' });
    maxRows = 1;
    await refused();
  });
});

describe('the route', () => {
  const load = () => import('@/app/api/admin/people/finish-deletion/route');
  const get = async (q = '') => { const r = await (await load()).GET(new Request(`http://x/api/admin/people/finish-deletion${q}`)); return { status: r.status, body: await r.json() }; };
  const post = async (body: unknown) => { const r = await (await load()).POST(new Request('http://x/api/admin/people/finish-deletion', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
  const old = () => { cutOff(); const at = new Date(Date.now() - 2 * HOUR).toISOString(); Object.assign(asks()[0], { created_at: at, handled_at: at }); };
  beforeEach(old);

  it('lists who waits, looks, and finishes one', async () => {
    expect((await get()).body.waiting.map((w: Row) => w.athleteId)).toEqual([GONE]);
    const look = await get(`?athleteId=${GONE}`);
    expect(look.status).toBe(200);
    expect(changes).toEqual([]);
    expect(await post({ athleteId: GONE, kinds: { ...look.body.kinds, pain_reports: 9 } })).toMatchObject({ status: 409, body: { code: 'changed', items: look.body.items } });
    expect(changes).toEqual([]);
    expect(await post({ athleteId: GONE, kinds: look.body.kinds })).toEqual({ status: 200, body: { finished: true } });
    expect((await get()).body.waiting).toEqual([]);
    expect(await post({ athleteId: GONE, kinds: {} })).toMatchObject({ status: 409, body: { code: 'not_started' } });
  });
  it.each<[string, number, () => void]>([
    ['nobody signed in', 401, () => { caller = null; }],
    ['a member', 403, () => { caller = { athleteId: LIVING, isStaff: false, isSuperUser: false }; }],
    ['staff who is not a super user', 403, () => { caller = { athleteId: LIVING, isStaff: true, isSuperUser: false }; }],
    ['a super user who looks as somebody else', 403, () => { caller = { athleteId: LIVING, isStaff: true, isSuperUser: true, viewingAsBy: 'x@example.test' }; }],
    ['the switch is off', 404, () => { t().feature_enablements = []; }],
    ['the switch is on for one person only', 404, () => { Object.assign(t().feature_enablements[0], { scope_type: 'athlete', scope_id: LIVING }); }],
    ['the switch could not be read', 404, () => { fail = (q) => q.table === 'feature_enablements'; }],
  ])('%s: %i for both, and nothing changes', async (_who, status, set) => {
    set();
    expect((await get()).status).toBe(status);
    expect((await get(`?athleteId=${GONE}`)).status).toBe(status);
    expect((await post({ athleteId: GONE, kinds: {} })).status).toBe(status);
    expect(changes).toEqual([]);
  });
  it.each([null, {}, { athleteId: GONE }, { kinds: {} }, { athleteId: GONE, items: 3 }, { athleteId: GONE, kinds: 3 }, { athleteId: GONE, kinds: [3] }, { athleteId: GONE, kinds: { a: '3' } }, { athleteId: GONE, kinds: { a: -1 } }, { athleteId: GONE, kinds: { a: 1.5 } }, { athleteId: [GONE], kinds: {} }])('%j: 400', async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(changes).toEqual([]);
  });
  it('not finished: 500 with where it stopped, and it still waits', async () => {
    const { body: { kinds: n } } = await get(`?athleteId=${GONE}`);
    amazon.down = true;
    const r = await post({ athleteId: GONE, kinds: n });
    expect(r).toMatchObject({ status: 500, body: { code: 'not_finished', failed: ['faces'] } });
    expect((await get()).body.waiting).toHaveLength(1);
  });
});

describe('the view that counts', () => {
  it('over the real client (no network): it sends nothing but reads', async () => {
    const sent: string[] = [];
    const real = createClient('http://db.invalid', 'k', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (async (url: string, init: RequestInit) => {
      sent.push(`${init.method ?? 'GET'} ${new URL(String(url)).search}`);
      return new Response('[{"id":"x"}]', { status: 206, headers: { 'content-type': 'application/json', 'content-range': '0-0/7' } });
    }) as typeof fetch } });
    const { db: view, counts } = countView(real);
    expect((await view.from('feedback').update({ message: '', context: null }).eq('athlete_id', GONE)).error).toBeNull();
    expect((await view.from('pain_reports').delete().in('id', ['a', 'b'])).error).toBeNull();
    expect((await view.from('pain_reports').select('id').eq('athlete_id', GONE).order('id').range(0, 999)).error).toMatchObject({ code: 'short_read' });
    expect(counts).toEqual({ feedback: 7, pain_reports: 7 });
    expect(sent.every((s) => s.startsWith('GET '))).toBe(true);
    expect(decodeURIComponent(sent[0])).toContain('or=(message.neq.,message.is.null,context.not.is.null)');
  });
  it('lets nothing else through, and a write that names nobody is an error', async () => {
    const { db: view, counts } = countView(db.client as never);
    const v = view as any;
    expect([v.rpc, v.auth, v.from('athletes').insert, v.from('athletes').upsert]).toEqual([undefined, undefined, undefined, undefined]);
    expect(() => v.from('athletes').select('id').csv()).toThrow('not allowed here');
    expect((await v.from('pain_reports').delete()).error).toMatchObject({ code: 'no_owner' });
    expect(counts).toEqual({});
  });
  it('differs: empty values, plain values, and a text that does not fit in a filter', () => {
    expect(differs({ a: null, b: '', c: [], d: {}, e: false })).toBe('a.not.is.null,b.neq.,b.is.null,c.neq.{},c.is.null,d.neq.{},d.is.null,e.neq.false,e.is.null');
    expect(differs({ a: null, b: 'x,y' })).toBeNull();
    expect(differs({ a: 'x'.repeat(81) })).toBeNull();
  });
});
