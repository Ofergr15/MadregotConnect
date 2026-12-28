// `self_delete_everything`: what a member's own deletion takes along. The real code, an in-memory database with the real
// columns, and a stand-in for the storage. Two people side by side: whatever goes for one, the other's stays as it was.
// FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import schemaFile from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';
import { selfDeleteAccount, type SelfRow } from '@/lib/account/self-delete';
import { eraseEverything, erasePlacesAgain } from '@/lib/account/self-erase';
import { nameAsWords } from '@/lib/account/self-erase/names';
import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-11111111111a';
const OTHER = '22222222-2222-4222-8222-22222222222b';
const RUN = { [ME]: 'aaaaaaaa-0000-4000-8000-000000000001', [OTHER]: 'bbbbbbbb-0000-4000-8000-000000000001' } as Record<string, string>;
const TABLES = (schemaFile as unknown as { tables: Record<string, { columns: string[] | Record<string, unknown> }> }).tables;
const SCHEMA: Record<string, string[]> = Object.fromEntries(Object.entries(TABLES).map(([t, v]) => [t, Array.isArray(v.columns) ? v.columns : Object.keys(v.columns)]));

let db: ReturnType<typeof createMemoryDb>;
let fail: (q: QueryLog) => boolean;
let files: Record<string, string[]>;
let storageDown: string | null;
let users: Array<{ id: string; email: string }>;
type Row = Record<string, any>;
const t = () => db.tables;
const c = () => db.client as never;
const row = (id = ME) => t().athletes.find((a) => a.id === id)!;
const selfDelete = (opts: object = { everything: true }) => selfDeleteAccount(c(), { ...row() } as SelfRow, null, opts);

/** One person's things. Built the same way for both, so every table and bucket has a row of each. */
type Seed = (id: string, put: (table: string, ...rows: Row[]) => void, file: (bucket: string, ...paths: string[]) => void) => void;
const seeds: Seed[] = [];

/** All that is not ME's, as text. */
let others = '';
const mine = (r: Row) => JSON.stringify(r).includes(ME) || JSON.stringify(r).includes(RUN[ME]) || JSON.stringify(r).includes('"of":"me"');
const myFile = (p: string) => p.includes(ME) || p.includes(RUN[ME]) || p.includes(PHOTO[ME]);
const theRest = () => JSON.stringify([Object.entries(t()).map(([k, rows]) => [k, rows.filter((r) => !mine(r))]), Object.entries(files).map(([k, f]) => [k, f.filter((p) => !myFile(p))])]);

function build(schema = SCHEMA) {
  fail = () => false; storageDown = null;
  db = createMemoryDb({ schema, fail: (q) => (fail(q) ? { code: '57014', message: 'db timeout' } : null) });
  files = { 'run-gpx': [], 'run-chat': [], 'gallery-uploads': [], avatars: [], 'feed-media': [], 'reference-faces': [], 'face-crops': [] };
  users = [{ id: 'u-me', email: 'dana@example.test' }, { id: 'u-other', email: 'gil@example.test' }];
  const client = db.client as any;
  client.rpc = async (_f: string, a: { target: string }) => {
    Object.assign(row(a.target), { name: 'חבר/ה לשעבר', strava_auth: null, garmin_auth: null, email: `deleted+${a.target}@invalid`, phone: null });
    return { error: null };
  };
  client.auth = { admin: {
    listUsers: async () => ({ data: { users }, error: null }),
    deleteUser: async (id: string) => { users = users.filter((u) => u.id !== id); return { error: null }; },
  } };
  client.storage = { from: (bucket: string) => ({
    list: async (prefix: string, o: { search?: string } = {}) => {
      if (storageDown === bucket) return { data: null, error: { message: 'storage down' } };
      if (!files[bucket]) return { data: null, error: { message: 'Bucket not found' } };
      const names = files[bucket].filter((p) => (prefix ? p.startsWith(`${prefix}/`) : true)).map((p) => (prefix ? p.slice(prefix.length + 1) : p));
      const top = [...new Set(names.map((n) => n.split('/')[0]))].filter((n) => !o.search || n.includes(o.search));
      return { data: top.map((name) => ({ name, id: names.includes(name) ? `f-${name}` : null })), error: null };
    },
    remove: async (paths: string[]) => { files[bucket] = files[bucket].filter((p) => !paths.includes(p)); return { data: paths, error: null }; },
  }) };
  const put = (table: string, ...rows: Row[]) => {
    if (!t()[table]) return;
    for (const r of rows) for (const k of Object.keys(r)) if (k !== 'of' && !SCHEMA[table].includes(k)) throw new Error(`the test writes ${table}.${k}, which does not exist`);
    t()[table].push(...rows);
  };
  put('athletes',
    { id: ME, name: 'Dana Levi', email: 'dana@example.test', role: 'runner', status: 'active', approved: true, coach_id: COACH_ID },
    { id: OTHER, name: 'Gil Levi', email: 'gil@example.test', role: 'runner', status: 'active', approved: true, coach_id: COACH_ID });
  for (const id of [ME, OTHER]) for (const seed of seeds) seed(id, put, (bucket, ...paths) => { files[bucket].push(...paths); });
  others = theRest();
}

/** Everything of `table` that is ME's. */
const of = (table: string) => t()[table].filter(mine);

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {});
  build();
});

seeds.push((id, put, file) => {
  put('athlete_activities', {
    id: RUN[id], athlete_id: id, activity_name: 'Haifa Running', distance: 10_000, duration: 3000, average_pace: 300, start_time: '2026-12-01T06:00:00',
    start_lat: 32.1, start_lng: 34.9, end_lat: 32.2, end_lng: 34.8, location_name: 'Haifa', gps_points: [[1, 2]], has_polyline: true, route_preview: [[1, 2]], route_preview_hd: [[1, 2]],
    strava_gpx_url: `storage:run-gpx/${id}/7.gpx`, strava_streams: { time: 9, has_latlng: true }, laps: [{ distance: 1000 }], splits: [{ km: 1 }], strength_hr: { t: [0], hr: [90] }, exercise_sets: [{ reps: 5 }],
  });
  put('race_positions', { event_id: 'ev', athlete_id: id, lat: 1, lon: 2, distance_m: 5, elapsed_sec: 6 });
  put('race_entries', { event_id: 'ev', athlete_id: id, bib: '7', goal_sec: 9000, livetrack_url: 'https://live.example.test/x', livetrack_state: 'active' });
  file('run-gpx', `${id}/7.gpx`, `${id}/8.gpx`);
  file('run-chat', `${id}/7.gpx`);
});

describe('1. where they ran', () => {
  it('goes, and the numbers of the run stay', async () => {
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    expect(of('athlete_activities')).toEqual([{
      id: RUN[ME], athlete_id: ME, activity_name: 'ריצה', distance: 10_000, duration: 3000, average_pace: 300, start_time: '2026-12-01T06:00:00', laps: null, splits: null,
      start_lat: null, start_lng: null, end_lat: null, end_lng: null, location_name: null, gps_points: null, has_polyline: false, route_preview: null, route_preview_hd: null,
      strava_gpx_url: null, strava_streams: null, strength_hr: null, exercise_sets: null,
    }]);
    expect(of('race_positions')).toEqual([]);
    expect(of('race_entries')).toEqual([{ event_id: 'ev', athlete_id: ME, bib: '7', goal_sec: null, livetrack_url: null, livetrack_state: null }]);
    expect([...files['run-gpx'], ...files['run-chat']].filter((p) => p.startsWith(ME))).toEqual([]);
    expect(theRest()).toBe(others);
  });

  it('the switch is off: the laps go and so do sleep and resting heart rate, only theirs; the rest of the run stays', async () => {
    const run = (id: string) => t().athlete_activities.find((a) => a.athlete_id === id)!;
    const days = () => t().athlete_wellness.map((w) => w.athlete_id);
    expect(days()).toEqual([ME, OTHER]);
    expect((await selfDelete({})).failed).toEqual([]);
    expect(run(ME)).toMatchObject({ laps: null, distance: 10_000, duration: 3000 });
    expect(run(OTHER).laps).toEqual([{ distance: 1000 }]);
    expect(days()).toEqual([OTHER]);
  });

  it.each([['athlete_activities', 'update', 'laps'], ['athlete_wellness', 'delete', 'athlete_wellness']])('%s cannot be written: not called deleted, and a repeat finishes it', async (table, op, said) => {
    fail = (q) => q.table === table && q.op === op;
    expect(await selfDelete({})).toMatchObject({ ok: false, failed: [`${said}: db timeout [57014]`] });
    fail = () => false;
    expect((await selfDelete({ resume: true })).ok).toBe(true);
    expect(t().athlete_activities.find((a) => a.athlete_id === ME)!.laps).toBeNull();
    expect(t().athlete_wellness.map((w) => w.athlete_id)).toEqual([OTHER]);
  });

  it('a run that arrived after the first pass is emptied too', async () => {
    const rpc = (db.client as any).rpc;
    (db.client as any).rpc = async (...a: unknown[]) => { t().athlete_activities.push({ id: 'aaaaaaaa-0000-4000-8000-000000000009', athlete_id: ME, activity_name: 'Late', start_lat: 1 }); files['run-gpx'].push(`${ME}/9.gpx`); return rpc(...a); };
    expect((await selfDelete()).ok).toBe(true);
    expect(of('athlete_activities').map((r) => r.start_lat)).toEqual([null, null]);
    expect(files['run-gpx']).toEqual([`${OTHER}/7.gpx`, `${OTHER}/8.gpx`]);
  });

  it('a path on their run that is somebody else\'s is not followed', async () => {
    of('athlete_activities')[0].strava_gpx_url = `storage:run-gpx/${OTHER}/7.gpx`;
    expect((await selfDelete()).ok).toBe(true);
    expect(files['run-gpx']).toContain(`${OTHER}/7.gpx`);
  });

  it('more runs than one answer holds', async () => {
    for (let i = 0; i < 1203; i++) t().athlete_activities.push({ id: `r${i}`, athlete_id: ME, start_lat: 1, activity_name: 'x' });
    expect((await selfDelete()).ok).toBe(true);
    expect(t().athlete_activities.filter((r) => r.athlete_id === ME && r.start_lat !== null)).toEqual([]);
  });

  it.each([[true], [false]])('the record along each run goes for all their runs, also past the first thousand (everything: %s)', async (everything) => {
    for (let i = 0; i < 2350; i++) { const id = `r${String(i).padStart(4, '0')}`; t().athlete_activities.push({ id, athlete_id: ME, activity_name: 'x' }); t().activity_streams.push({ activity_id: id }); }
    t().activity_streams.push({ activity_id: RUN[OTHER] });
    expect(await selfDelete({ everything })).toMatchObject({ ok: true, failed: [] });
    expect(t().activity_streams.map((r) => r.activity_id)).toEqual([RUN[OTHER]]);
  });

  it('the runs could not be read: not called deleted', async () => {
    fail = (q) => q.table === 'athlete_activities' && q.op === 'select';
    expect(await selfDelete({})).toMatchObject({ ok: false, failed: ['activities: db timeout [57014]', 'laps: db timeout [57014]'] });
  });
});

const HEALTH_CHILDREN = ['pain_report_messages', 'pain_report_followups', 'pain_checkins', 'workout_feedback_messages'];
const HEALTH_ROWS = ['academy_trainee_reports', 'academy_workout_feedback', 'athlete_wellness', 'athlete_coach_notes', 'academy_goals', 'academy_online_goals',
  'season_answers', 'survey_responses', 'event_answers', 'athlete_races'];
/** Behind a lock of their own (SELF_DELETE_CHATS, accountDeleteChats.test.ts). */
const CHATS = ['ai_coach_messages', 'run_meetup_messages', 'workout_shares'];
seeds.push((id, put) => {
  const k = id === ME ? 'me' : 'other';
  const of = id === ME ? { of: 'me' } : {};
  put('pain_reports', { id: `pain-${k}`, athlete_id: id }, { id: `pain2-${k}`, athlete_id: id });
  for (const child of HEALTH_CHILDREN.slice(0, 3)) put(child, { id: `${child}-${k}`, report_id: `pain-${k}`, ...of });
  put('workout_feedback', { id: `fb-${k}`, athlete_id: id });
  put('workout_feedback_messages', { id: `fbm-${k}`, feedback_id: `fb-${k}`, body: 'my knee', ...of });
  for (const table of HEALTH_ROWS) put(table, { athlete_id: id, ...(SCHEMA[table].includes('id') ? { id: `${table}-${k}` } : {}) });
  put('ai_coach_messages', { id: `ai-${k}`, athlete_id: id, role: 'user', content: 'my knee' });
  put('run_meetup_messages', { id: `rm-${k}`, athlete_id: id, body: 'at six', kind: 'user' });
  put('feedback', { id: `f-${k}`, athlete_id: id, athlete_name: k, message: 'it hurts', image_url: 'data:image/png;base64,AA', context: '/x', group_name: 'g' });
  put('group_change_requests', { id: `g-${k}`, athlete_id: id, note: 'because' });
  put('workout_shares', { id: `w-${k}`, from_athlete: id, message: 'look' });
  put('store_orders', { id: `o-${k}`, athlete_id: id, notes: 'ring twice' });
  put('academy_test_invitations', { id: `ti-${k}`, athlete_id: id, requested_note: 'please' });
  put('story_instances', { id: `s-${k}`, athlete_id: id, custom_text: 'mine' });
  put('feed_items', { id: `p-${k}`, author_athlete_id: id, body: 'words', media: [{ url: 'x' }], payload: { a: 1 }, deleted_at: null },
    { id: `p2-${k}`, author_athlete_id: id, body: 'old words', deleted_at: '2026-01-01T00:00:00Z' });
});

describe('2. pain, health and what they wrote', () => {
  it('goes, with the conversation about it', async () => {
    for (const table of [...HEALTH_CHILDREN, ...HEALTH_ROWS]) expect(of(table).length, table).toBeGreaterThan(0);
    Object.assign(row(), { academy_pause_reason: 'a broken foot', availability: 'injured', availability_since: '2026-12-01' });
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    for (const table of ['pain_reports', 'workout_feedback', ...HEALTH_CHILDREN, ...HEALTH_ROWS]) expect(of(table), table).toEqual([]);
    expect(of('feedback')[0]).toMatchObject({ message: '', image_url: null, context: null, group_name: null });
    expect(of('group_change_requests')[0].note).toBeNull();
    expect(of('store_orders')[0].notes).toBeNull();
    expect(of('academy_test_invitations')[0].requested_note).toBeNull();
    expect(of('story_instances')[0].custom_text).toBeNull();
    expect(row()).toMatchObject({ academy_pause_reason: null, availability: 'active', availability_since: null });
    for (const p of of('feed_items')) expect(p).toMatchObject({ body: null, media: null, payload: null });
    expect(of('feed_items').map((p) => p.deleted_at === '2026-01-01T00:00:00Z')).toEqual([false, true]);
    expect(theRest()).toBe(others);
  });

  it('the chats stay with their own lock closed', async () => {
    const before = JSON.stringify(CHATS.map(of));
    expect((await selfDelete()).ok).toBe(true);
    expect(JSON.stringify(CHATS.map(of))).toBe(before);
    expect(CHATS.map((x) => of(x).length)).toEqual([1, 1, 1]);
  });

  it('the line about their request to delete the account stays, without a name in it; what they wrote goes', async () => {
    const line = (id: string, more: Row) => ({ id, athlete_id: ME, category: 'account', context: { kind: 'delete-account', athleteId: ME }, message: 'בקשה למחיקת חשבון', ...more });
    t().feedback.push(line('l1', {}), line('l2', { message: 'בקשה למחיקת חשבון — Dana Levi' }), line('l3', { context: null, message: 'בקשה למחיקת חשבון כי כואב לי' }), line('l4', { message: 'my knee' }));
    t().feedback.push({ ...line('l5', { message: 'בקשה למחיקת חשבון — Gil Levi' }), athlete_id: OTHER, context: { kind: 'delete-account', athleteId: OTHER } });
    const was = JSON.stringify(t().feedback.find((r) => r.id === 'l5'));
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    const f = (id: string) => t().feedback.find((r) => r.id === id)!;
    for (const id of ['l1', 'l2']) expect(f(id), id).toMatchObject({ message: 'בקשה למחיקת חשבון', context: { kind: 'delete-account' }, category: 'account' });
    for (const id of ['l3', 'l4', 'f-me']) expect(f(id), id).toMatchObject({ message: '', context: null });
    expect(JSON.stringify(f('l5'))).toBe(was);
  });

  it('a message that could not go keeps its report, so the next try finds it', async () => {
    fail = (q) => q.table === 'pain_report_messages' && q.op === 'delete';
    expect((await selfDelete()).failed).toEqual(['pain_report_messages: db timeout [57014]']);
    expect(of('pain_reports')).toHaveLength(2);
    expect(users).toHaveLength(2);
    fail = () => false;
    expect((await selfDelete()).ok).toBe(true);
    expect([...of('pain_reports'), ...of('pain_report_messages')]).toEqual([]);
    expect(theRest()).toBe(others);
  });
});

const third = '33333333-3333-4333-8333-33333333333c';
const note = (id: string, more: Row) => ({ id, audience_type: 'athlete', audience_id: OTHER, status: 'sent', kind: 'x', url: '/dashboard', title_he: 'Dana Levi', body_he: 'said', title_en: 'Dana Levi', body_en: 'said', ...more });
seeds.push((id, put) => {
  const k = id === ME ? 'me' : 'other';
  const to = id === ME ? OTHER : third;
  put('scheduled_notifications',
    note(`to-${k}`, { audience_id: id }), note(`to-wait-${k}`, { audience_id: id, status: 'scheduled' }), note(`ledger-${k}`, { audience_id: id, url: `#ledger:x:${id}`, title_he: 'ledger' }),
    note(`by-${k}`, { audience_id: to, actor_athlete_id: id }), note(`about-${k}`, { audience_id: to, object_id: id }),
    note(`about-wait-${k}`, { audience_id: to, status: 'scheduled', url: `/dashboard/settings?athlete=${id}` }),
    note(`all-${k}`, { audience_type: 'all', audience_id: null, actor_athlete_id: id, status: 'scheduled', body_he: 'Dana Levi: 18:00, the park' }));
  put('push_deliveries', { id: `pd-${k}`, athlete_id: id, title: 'Dana Levi', kind: 'x' });
  put('race_results', { id: `rr-${k}`, athlete_id: id, runner_name: 'Dana Levi', seconds: 3000, race_name: 'Haifa 10' });
  put('signup_requests', { id: `sr-${k}`, athlete_id: id, email: `${k}@example.test` });
  put('academy_candidates', { id: `ac-${k}`, athlete_id: id, name: k });
  const mail = { recipients: [`${k}@example.test`], subject: 'Dana', error_message: 'no such box', template: 'x', status: 'sent' };
  const tag = id === ME ? { of: 'me' } : {};
  put('email_log', { id: `m1-${k}`, athlete_id: id, ...mail }, { id: `m2-${k}`, athlete_id: null, signup_request_id: `sr-${k}`, ...mail, ...tag }, { id: `m3-${k}`, athlete_id: null, candidate_id: `ac-${k}`, ...mail, ...tag });
  put('athlete_merge_discarded', { id: `md-${k}`, real_id: id, duplicate_id: `dup-${k}`, table_name: 'x', row_data: { a: 1 } });
});

describe('3. their name in what stays', () => {
  const n = (id: string) => t().scheduled_notifications.find((r) => r.id === id)!;
  it('messages: what they got is empty, what others got of them has no name, what waits about them is cancelled', async () => {
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    expect(n('to-me')).toMatchObject({ title_he: '', body_he: '', title_en: null, body_en: null, status: 'sent' });
    expect(n('to-wait-me')).toMatchObject({ title_he: '', status: 'cancelled' });
    expect(n('ledger-me')).toMatchObject({ title_he: 'ledger', status: 'sent' });
    for (const id of ['by-me', 'about-me']) expect(n(id), id).toMatchObject({ title_he: 'חשבון שנמחק', body_he: '', title_en: 'Deleted account', body_en: '', status: 'sent' });
    expect(n('about-wait-me')).toMatchObject({ title_he: 'חשבון שנמחק', body_he: '', status: 'cancelled' });
    expect(n('all-me')).toMatchObject({ title_he: 'חשבון שנמחק', body_he: 'חשבון שנמחק: 18:00, the park', body_en: 'said', status: 'scheduled' });
    expect(theRest()).toBe(others);
  });

  it('the logs keep the fact, the race keeps the time', async () => {
    expect((await selfDelete()).ok).toBe(true);
    expect(of('email_log')).toHaveLength(3);
    for (const m of of('email_log')) expect(m).toMatchObject({ recipients: [], subject: '', error_message: null, template: 'x', status: 'sent' });
    expect(of('push_deliveries')[0]).toMatchObject({ title: null, kind: 'x' });
    expect(of('race_results')[0]).toMatchObject({ runner_name: null, seconds: 3000, race_name: 'Haifa 10' });
    expect(of('athlete_merge_discarded')).toEqual([]);
    expect(theRest()).toBe(others);
  });

  const lists = () => ({
    content_drafts: [{ id: 'd1', byId: ME, byName: 'Dana Levi', text: 'a' }, { id: 'd2', byId: OTHER, byName: 'Dana Levi', text: 'b' }],
    content_drafts_returned: [{ mark: 'm', byId: ME, byName: 'Dana Levi' }],
    access_log: [{ by: ME, byName: 'Dana Levi', athleteId: OTHER, name: 'Gil Levi' }, { by: OTHER, byName: 'Gil Levi', athleteId: ME, name: 'Dana Levi' }],
    week_log: { '2026-12-20': [{ by: ME, name: 'Dana Levi' }, { by: OTHER, name: 'Gil Levi' }] },
  });
  const setting = (key: string) => JSON.parse(t().app_settings.find((r) => r.key === key)!.value);
  const store = (v: Record<string, unknown>) => { for (const [key, value] of Object.entries(v)) t().app_settings.push({ key, value: JSON.stringify(value), updated_at: '2026-12-01T00:00:00.000Z' }); };

  it('drafts and the logs in the settings: the name goes only where the id is theirs', async () => {
    const was = lists();
    store(was);
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    const gone = 'חשבון שנמחק';
    expect(setting('content_drafts')).toEqual([{ ...was.content_drafts[0], byName: gone }, was.content_drafts[1]]);
    expect(setting('content_drafts_returned')[0].byName).toBe(gone);
    expect(setting('access_log')).toEqual([{ ...was.access_log[0], byName: gone }, { ...was.access_log[1], name: gone }]);
    expect(setting('week_log')).toEqual({ '2026-12-20': [{ by: ME, name: gone }, { by: OTHER, name: 'Gil Levi' }] });
  });

  it('an entry that somebody adds meanwhile is not lost', async () => {
    store(lists());
    let once = true;
    fail = (q) => {
      if (once && q.table === 'app_settings' && q.op === 'update' && q.filters.join().includes('content_drafts,')) {
        once = false;
        const r = t().app_settings.find((x) => x.key === 'content_drafts')!;
        Object.assign(r, { value: JSON.stringify([...JSON.parse(r.value), { id: 'd3', byId: OTHER, byName: 'Gil Levi' }]), updated_at: '2026-12-02T00:00:00.000Z' });
      }
      return false;
    };
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    expect(once).toBe(false);
    expect(setting('content_drafts').map((d: Row) => [d.id, d.byName])).toEqual([['d1', 'חשבון שנמחק'], ['d2', 'Dana Levi'], ['d3', 'Gil Levi']]);
  });

  it.each([['access_log', 'not json'], ['content_drafts', '7']])('a broken list (%s) keeps nobody from leaving: it stays as it is, and the log says so, without what is in it', async (key, value) => {
    store(lists());
    t().app_settings.find((r) => r.key === key)!.value = value;
    vi.mocked(console.error).mockClear();
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    expect(t().app_settings.find((r) => r.key === key)!.value).toBe(value);
    expect(setting('week_log')['2026-12-20'][0].name).toBe('חשבון שנמחק');
    const said = vi.mocked(console.error).mock.calls.map((x) => x.join(' ')).filter((x) => x.includes('left as it was'));
    expect(said).toEqual([expect.stringContaining(`app_settings ${key} (not readable)`)]);
    expect(said[0]).not.toContain(value);
  });

  it.each(['select', 'update'])('a list whose %s fails still stops it', async (op) => {
    store(lists());
    fail = (q) => q.table === 'app_settings' && q.op === op && q.filters.join().includes('access_log');
    expect((await selfDelete()).failed).toEqual(['app_settings access_log: db timeout [57014]']);
    expect(users).toHaveLength(2);
    fail = () => false;
    expect((await selfDelete()).ok).toBe(true);
  });

  it('a pain notice held for the morning is cancelled: theirs, to one coach. Not a group one, another kind, or somebody else\'s', async () => {
    const held = (id: string, more: Row = {}) => note(id, { audience_id: third, kind: 'quiet_deferred', created_by: 'quiet:pain_report', status: 'scheduled', actor_athlete_id: ME, url: '/coach/pain/1', ...more });
    t().scheduled_notifications.push(held('h1'), held('h2', { created_by: 'quiet:feedback_alert', url: null }), held('h3', { created_by: 'quiet:pain_no_checkin' }),
      held('welcome', { created_by: 'quiet:pack_welcome' }), held('group', { audience_type: 'group', audience_id: 'g1' }), held('gil', { actor_athlete_id: OTHER }));
    const gil = JSON.stringify(n('gil'));
    expect((await selfDelete()).ok).toBe(true);
    for (const id of ['h1', 'h2', 'h3']) expect(n(id), id).toMatchObject({ status: 'cancelled', title_he: 'חשבון שנמחק', body_he: '' });
    expect(['welcome', 'group'].map((id) => n(id).status)).toEqual(['scheduled', 'scheduled']);
    expect(JSON.stringify(n('gil'))).toBe(gil);
  });

  it('a message with no address to open is emptied too', async () => {
    t().scheduled_notifications.push(note('bare', { audience_id: ME, url: null }));
    expect((await selfDelete()).ok).toBe(true);
    expect(n('bare')).toMatchObject({ title_he: '', body_he: '' });
  });

  it.each([
    ['רון', 'שרון ורון, רון: אהרון. רון', 'שרון ורון, *: אהרון. *'], ['Dan', 'Dana, Dan and Dan-El; Jordan', 'Dana, * and *-El; Jordan'],
    ['דנה לוי', 'דנה לוי! (דנה לוי) דנה לויה', '*! (*) דנה לויה'], ['A. (B) $&-c', 'x A. (B) $&-c y', 'x * y'],
  ])('the name %s goes only as whole words', (name, text, want) => { expect(text.replace(nameAsWords(name), '*')).toBe(want); });
});

const PHOTO = { [ME]: 'cccccccc-0000-4000-8000-000000000001', [OTHER]: 'dddddddd-0000-4000-8000-000000000001' } as Record<string, string>;
seeds.push((id, put, file) => {
  const k = id === ME ? 'me' : 'other';
  put('gallery_photos', { id: PHOTO[id], uploaded_by: id, album_key: 'x', path_640: `${PHOTO[id]}@640.webp`, path_1080: `${PHOTO[id]}@1080.webp` });
  file('gallery-uploads', `${PHOTO[id]}@640.webp`, `${PHOTO[id]}@1080.webp`);
  put('photo_tags', { id: `tag-${k}`, athlete_id: id, tagged_by: third, photo_id: 'club-1' });
  put('run_chats', { id: `rc-${k}`, activity_id: RUN[id], athlete_id: id, clipboard_image_url: 'https://x.test/a.png' });
  file('run-chat', `${RUN[id]}/clipboard.png`, `${RUN[id]}/laps-1.png`);
});

describe('4. the pictures that are left', () => {
  it('go: what they uploaded, their boards, their tags', async () => {
    files['run-chat'].push('weekly-plans/p1/easy.png');
    others = theRest();
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    expect([...of('gallery_photos'), ...of('photo_tags')]).toEqual([]);
    expect(files['gallery-uploads']).toEqual([`${PHOTO[OTHER]}@640.webp`, `${PHOTO[OTHER]}@1080.webp`]);
    expect(files['run-chat'].sort()).toEqual([`${OTHER}/7.gpx`, `${RUN[OTHER]}/clipboard.png`, `${RUN[OTHER]}/laps-1.png`, 'weekly-plans/p1/easy.png'].sort());
    expect(of('run_chats')[0].clipboard_image_url).toBeNull();
    expect(theRest()).toBe(others);
  });

  it('a row of theirs that points at somebody else\'s file or run takes neither', async () => {
    of('gallery_photos')[0].path_640 = `${PHOTO[OTHER]}@640.webp`;
    t().run_chats.push({ id: 'rc-odd', athlete_id: ME, activity_id: RUN[OTHER] });
    expect((await selfDelete()).ok).toBe(true);
    expect(files['gallery-uploads']).toEqual([`${PHOTO[OTHER]}@640.webp`, `${PHOTO[OTHER]}@1080.webp`]);
    expect(files['run-chat']).toContain(`${RUN[OTHER]}/clipboard.png`);
  });

  it('a file that could not go keeps its row, so the next try finds it', async () => {
    const from = (db.client as any).storage.from;
    let down = true;
    (db.client as any).storage.from = (b: string) => (b === 'gallery-uploads' && down ? { ...from(b), remove: async () => ({ data: null, error: { message: 'storage down' } }) } : from(b));
    expect((await selfDelete()).failed).toEqual(['storage gallery-uploads: storage down']);
    expect(of('gallery_photos')).toHaveLength(1);
    down = false;
    expect((await selfDelete()).ok).toBe(true);
    expect(files['gallery-uploads']).toHaveLength(2);
    expect(theRest()).toBe(others);
  });
});

describe('the time', () => {
  // By run id: the places. The laps are gone with them, so eraseMemberContent finds none left to write.
  const runUpdates = () => db.log.filter((q) => q.table === 'athlete_activities' && q.op === 'update').flatMap((q) => q.filters.filter((f) => f.startsWith('id=in')).map((f) => f.split(',').length));
  const manyRuns = (n: number) => { for (let i = 0; i < n; i++) t().athlete_activities.push({ id: `r${String(i).padStart(5, '0')}`, athlete_id: ME, start_lat: 1, activity_name: 'x', has_polyline: false }); };

  it('only runs that still hold something are written: not again after the login, and not on another try', async () => {
    manyRuns(250);
    t().athlete_activities.push({ id: 'clean', athlete_id: ME, activity_name: 'ריצה', has_polyline: false, start_lat: null }, { id: 'line', athlete_id: ME, activity_name: 'ריצה', has_polyline: true });
    expect((await selfDelete()).ok).toBe(true);
    expect(runUpdates()).toEqual([100, 100, 52]);   // the seeded run, 250, and 'line'
    db.log.length = 0;
    expect(await erasePlacesAgain(c(), ME)).toEqual([]);
    expect(runUpdates()).toEqual([]);
    expect(theRest()).toBe(others);
  });

  it('out of time in the middle: it stops with the login alive, what was done stays done, and the tries finish', async () => {
    manyRuns(1000);
    let skew = 0; const real = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew);
    const left: number[] = [];
    fail = (q) => { if (q.table === 'athlete_activities' && q.op === 'update') skew += 7_000; return false; };
    try {
      for (let i = 0; i < 6 && users.length === 2; i++) {
        const r = await selfDelete();
        left.push(t().athlete_activities.filter((x) => x.athlete_id === ME && x.start_lat !== null).length);
        if (users.length === 2) { expect(r).toMatchObject({ ok: false, failed: ['everything: out of time'], youthFormsKept: [] }); expect(row().name).toBe('Dana Levi'); }
        expect(theRest()).toBe(others);
      }
    } finally { clock.mockRestore(); }
    expect(left.length).toBeGreaterThan(1);
    expect(left).toEqual([...left].sort((a, b) => b - a)); expect(new Set(left).size).toBe(left.length);
    expect(left.at(-1)).toBe(0);
    expect(row().status).toBe('removed');
  });

  it('everything done, but late: the login is not touched in this request', async () => {
    let skew = 0; const real = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew);
    fail = (q) => { if (q.table === 'photo_tags' && !skew) skew = 31_000; return false; };
    try {
      const r = await selfDelete();
      expect(r.ok).toBe(false); expect(r.failed).toEqual(['time: too late to go on, the next try has less to do']);
      expect(users).toHaveLength(2); expect(row()).toMatchObject({ name: 'Dana Levi', status: 'active' });
      expect((await selfDelete()).ok).toBe(true);
    } finally { clock.mockRestore(); }
    expect(users.map((u) => u.id)).toEqual(['u-other']);
  });

  it('many run chats: a folder that is already empty is not asked for again, and nobody else\'s is', async () => {
    const id = (i: number) => `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`;
    for (let i = 0; i < 40; i++) {
      t().athlete_activities.push({ id: id(i), athlete_id: ME, activity_name: 'ריצה', has_polyline: false });
      t().run_chats.push({ id: `rc${i}`, activity_id: id(i), athlete_id: ME });
      if (i < 3) files['run-chat'].push(`${id(i)}/laps.png`);
    }
    const asked: string[] = []; const from = (db.client as any).storage.from;
    (db.client as any).storage.from = (b: string) => { const s = from(b); return { ...s, list: (p: string, o: object) => { if (b === 'run-chat') asked.push(p); return s.list(p, o); } }; };
    expect((await selfDelete()).ok).toBe(true);
    expect(new Set(asked)).toEqual(new Set([ME, '', RUN[ME], id(0), id(1), id(2)]));
    expect(files['run-chat'].filter((p) => p.startsWith('eeee'))).toEqual([]);
    expect(files['run-chat']).toContain(`${RUN[OTHER]}/clipboard.png`);
  });
});

describe('safety', () => {
  it.each(['', undefined, null, 'x', '%', `${ME}%`, ME.slice(0, 35)])('without a whole id (%s) nothing is asked for and nothing is deleted', async (id) => {
    const before = JSON.stringify([t(), files]);
    const asked = db.log.length;
    expect(await eraseEverything(c(), id as never)).toEqual(['everything: not a person\'s id']);
    expect(db.log.length).toBe(asked);
    expect(JSON.stringify([t(), files])).toBe(before);
  });

  it('every write names this person or a row that was found by this person', async () => {
    await eraseEverything(c(), ME);
    const writes = db.log.filter((q) => q.op !== 'select' && q.table !== 'app_settings');
    expect(writes.length).toBeGreaterThan(30);
    for (const q of writes) {
      const asked = `${q.table} ${q.filters.join(' ')}`;
      if (HEALTH_CHILDREN.includes(q.table)) expect(asked).toMatch(/ (report_id=in\.\(pain-me,pain2-me\)|feedback_id=in\.\(fb-me\))$/);
      else if (q.table === 'email_log' && !asked.includes(ME)) expect(asked).toMatch(/ (signup_request_id=in\.\(sr-me\)|candidate_id=in\.\(ac-me\)) athlete_id=is\.null$/);
      else if (q.table === 'academy_candidate_events') expect(asked).toMatch(/ candidate_id=in\.\(ac-me\)$/);
      else expect(asked).toContain(ME);
    }
  });

  it('switched off: none of it is touched, but for the laps and the sleep days', async () => {
    const { athletes: _a, athlete_wellness: _w, ...before } = JSON.parse(JSON.stringify(t())) as Record<string, Row[]>;
    before.athlete_activities.find((a) => a.athlete_id === ME)!.laps = null;
    const were = JSON.stringify(files);
    expect((await selfDelete({})).ok).toBe(true);
    expect(JSON.stringify(files)).toBe(were);
    const today = ['athletes', 'signup_requests', 'academy_candidates', 'feedback', 'feed_items'];
    for (const table of Object.keys(before).filter((x) => before[x].length && !today.includes(x))) expect(t()[table], table).toEqual(before[table]);
    expect(of('feedback')[0]).toMatchObject({ message: 'it hurts', image_url: 'data:image/png;base64,AA' });
    expect(of('feed_items')[0].body).toBe('words');
  });

  it('the storage is down: it stops with the login alive, and asking again finishes', async () => {
    storageDown = 'run-gpx';
    const r = await selfDelete();
    expect(r.ok).toBe(false);
    expect(r.failed).toEqual(['storage run-gpx: storage down']);
    expect(users).toHaveLength(2);
    expect(row().name).toBe('Dana Levi');
    expect(theRest()).toBe(others);
    storageDown = null;
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    expect(users.map((u) => u.id)).toEqual(['u-other']);
    expect(theRest()).toBe(others);
  });

  it('a failure on the way back in is reported and stops nothing', async () => {
    fail = (q) => q.table === 'race_positions';
    const r = await selfDelete({ everything: true, resume: true });
    expect(r).toMatchObject({ ok: false, failed: ['race_positions: db timeout [57014]'] });
    expect(row().status).toBe('removed');
  });

  it('works on a database without the newer tables, columns and buckets', async () => {
    const { race_positions: _p, race_entries: _e, ...rest } = SCHEMA;
    build({ ...rest, athlete_activities: SCHEMA.athlete_activities.filter((x) => x !== 'route_preview_hd' && x !== 'strava_streams') });
    delete files['run-chat'];
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    expect(of('athlete_activities')[0]).toMatchObject({ start_lat: null, location_name: null, gps_points: null });
  });
});

describe('what else holds their words', () => {
  const k = (id: string) => (id === ME ? 'me' : 'other');
  const seed = (id: string) => {
    const own = id === ME ? { of: 'me' } : {};
    t().academy_candidates.find((r) => r.athlete_id === id)!.goal = 'sub 40';
    t().academy_candidate_events.push({ id: `ce-${k(id)}`, candidate_id: `ac-${k(id)}`, stage: 'call', note: 'very keen', ...own });
    t().academy_coach_decisions.push({ id: `cd-${k(id)}`, athlete_id: id, kind: 'pace', reason: 'tired', evidence: { hr: 1 } });
    t().athlete_group_moves.push({ id: `gm-${k(id)}`, athlete_id: id, reason: 'too fast' });
    t().pack_attendance.push({ id: `pa-${k(id)}`, athlete_id: id, status: 'present', watch_note: 'x' });
    t().content_reports.push({ id: `cr-${k(id)}`, reporter_athlete_id: id, reason: 'spam', note: 'because' });
    t().athlete_devices.push({ id: `dv-${k(id)}`, athlete_id: id, device_name: 'their phone', apns_token: 'tok', revoked_at: null }, { id: `dv0-${k(id)}`, athlete_id: id, device_name: 'their old phone', apns_token: 'tok0', revoked_at: '2026-01-01' });
    t().migration_080_discarded.push({ id: 1, real_id: id, duplicate_id: 'd', table_name: 'x', row_data: { name: 'x' } });
    t().account_deletion_requests.push({ id: `dr-${k(id)}`, athlete_id: id, status: 'cancelled', reason: 'my knee' }, { id: `dr2-${k(id)}`, athlete_id: id, status: 'pending', reason: 'moving away' });
  };
  it('goes, only theirs; what the club counts stays', async () => {
    seed(ME); seed(OTHER);
    const was = theRest();
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    expect(of('academy_candidates')[0].goal).toBeNull();
    expect(of('academy_candidate_events')[0]).toMatchObject({ stage: 'call', note: null });
    expect(of('academy_coach_decisions')[0]).toMatchObject({ kind: 'pace', reason: null, evidence: {} });
    expect(of('athlete_group_moves')[0].reason).toBeNull();
    expect(of('pack_attendance')[0]).toMatchObject({ status: 'present', watch_note: null });
    expect(of('content_reports')[0]).toMatchObject({ reason: 'spam', note: null });
    for (const d of of('athlete_devices')) expect(d).toMatchObject({ device_name: null, apns_token: null, revoked_at: expect.any(String) });
    expect(of('migration_080_discarded')).toEqual([]);
    const asked = of('account_deletion_requests');
    expect(asked.find((r) => r.id === 'dr-me')).toMatchObject({ status: 'cancelled', reason: null });
    expect(asked.find((r) => r.id === 'dr2-me')).toMatchObject({ status: 'done', reason: expect.stringMatching(/^self-service: deleted/) });
    expect(asked.filter((r) => r.status === 'pending')).toEqual([]);
    expect(theRest()).toBe(was);
  });
});

describe('what coaches wrote on tests and on a change of coach', () => {
  const k = (id: string) => (id === ME ? 'me' : 'other');
  const seed = (id: string) => {
    const by = id === ME ? OTHER : ME;   // each is also the staff on the other one's rows
    const test = { athlete_id: id, author_id: by, protocol: '30min', duration_sec: 1800, distance_m: 6000, status: 'approved' };
    t().academy_tests.push({ ...test, id: `t1-${k(id)}`, test_date: '2026-10-01', notes: 'sore knee', excluded_reason: 'ran it sick' },
      { ...test, id: `t2-${k(id)}`, test_date: '2026-11-01', notes: 'strong', excluded_reason: null }, { ...test, id: `t3-${k(id)}`, test_date: '2026-12-01', notes: null, excluded_reason: '' });
    t().academy_coach_history.push({ id: `h1-${k(id)}`, athlete_id: id, coach_id: by, started_on: '2026-09-01', ended_on: null, reason: 'did not get along' });
    t().academy_candidates.find((r) => r.athlete_id === id)!.archived_reason = 'no money';
  };
  const rows = (id: string) => JSON.parse(JSON.stringify([...t().academy_tests, ...t().academy_coach_history, ...t().academy_candidates].filter((r) => r.athlete_id === id))) as Row[];
  beforeEach(() => { seed(ME); seed(OTHER); });

  it('goes; the numbers stay, and a test counts exactly when it did', async () => {
    const [mineWere, otherWere] = [rows(ME), rows(OTHER)];
    expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
    const was = (id: string) => mineWere.find((r) => r.id === id)!;
    const now = (id: string) => rows(ME).find((r) => r.id === id)!;
    expect(now('t1-me')).toEqual({ ...was('t1-me'), notes: null, excluded_reason: 'חשבון שנמחק' });
    expect(now('t2-me')).toEqual({ ...was('t2-me'), notes: null });
    expect(now('t3-me')).toEqual(was('t3-me'));
    expect(now('h1-me')).toEqual({ ...was('h1-me'), reason: null });
    expect(now('ac-me').archived_reason).toBeNull();
    expect(rows(OTHER)).toEqual(otherWere);
  });

  it.each([['academy_tests', 2], ['academy_coach_history', 1]])('%s cannot be written: said, the login stays, and the next try finishes', async (table, times) => {
    fail = (q) => q.table === table && q.op === 'update';
    expect(await selfDelete()).toMatchObject({ ok: false, failed: Array(times).fill(`${table}: db timeout [57014]`) });
    expect(users).toHaveLength(2);
    fail = () => false;
    expect((await selfDelete()).ok).toBe(true);
    expect(JSON.stringify(rows(ME))).not.toMatch(/sore knee|ran it sick|did not get along/);
  });

  it('the switch is off: all of it stays', async () => {
    const texts = (id: string) => rows(id).map((r) => [r.id, r.notes, r.excluded_reason, r.reason, r.archived_reason]);
    const were = [texts(ME), texts(OTHER)];
    expect((await selfDelete({})).ok).toBe(true);
    expect([texts(ME), texts(OTHER)]).toEqual(were);
  });
});

describe.each([['switched off', {}], ['everything', { everything: true }]])('what was decided about their results, %s', (_what, opts) => {
  beforeEach(() => { t().result_approvals.push({ id: 'r1', athlete_id: ME, status: 'waiting' }, { id: 'r2', athlete_id: OTHER, status: 'approved' }); });
  it('goes, only theirs', async () => {
    expect(await selfDelete(opts)).toMatchObject({ ok: true, failed: [] });
    expect(t().result_approvals.map((r) => r.id)).toEqual(['r2']);
  });
  it('a champions or 2000 m result that waits or was turned down: only that stays, with nothing of the person', async () => {
    const item = (id: string, table_key: string, status: string) => ({ id, version: 2, table_key, bucket_key: '10k', athlete_id: ME, runner_name: null, result_key: `${table_key}:${id}`, activity_id: `run-${id}`, start_at: '2026-12-20T06:00:00',
      distance_m: 10000, duration_s: 2300, seconds: 2300, from_segment: false, status, origin: 'new', waiting_since: '2026-12-21T08:00:00Z', decided_at: '2026-12-22T08:00:00Z', decided_by: OTHER, told_at: null, reminded_at: null, created_at: '2026-12-21T08:00:00Z', updated_at: '2026-12-22T08:00:00Z' });
    t().result_approvals.push(item('c-no', 'champions', 'rejected'), item('t-open', 'test2000', 'waiting'), item('c-yes', 'champions', 'approved'), item('t-gone', 'test2000', 'withdrawn'), item('rec-no', 'records', 'rejected'));
    for (const [i, id] of ['c-no', 't-open', 'r2'].entries()) t().result_approval_events.push({ id: i, approval_id: id, action: 'rejected', seconds: 2300, by_athlete: OTHER, note: 'Dana cut the course', at: '2026-12-22T08:00:00Z' });
    expect(await selfDelete(opts)).toMatchObject({ ok: true, failed: [] });
    const kept = t().result_approvals.filter((r) => r.id !== 'r2');
    expect(kept.map((r) => [r.id, r.status])).toEqual([['c-no', 'rejected'], ['t-open', 'waiting']]);
    // Every column that still has a value. The account pages promise a full erase: a new one here is a decision, not a detail.
    for (const r of kept) expect(Object.keys(r).filter((k) => r[k] !== null).sort()).toEqual(['bucket_key', 'created_at', 'from_segment', 'id', 'origin', 'reminded_at', 'result_key', 'runner_name', 'seconds', 'status', 'table_key', 'told_at', 'updated_at', 'version', 'waiting_since']);
    expect(new Set(kept.map((r) => r.runner_name))).toEqual(new Set(['חשבון שנמחק']));
    expect(JSON.stringify(kept)).not.toMatch(new RegExp(`${ME}|${OTHER}|Dana|run-`));
    expect(t().result_approval_events.map((e) => e.approval_id)).toEqual(['r2']);
  });
  it.each(['select', 'update'])('the kept ones could not be cleared (%s): it stops with the login alive, and asking again finishes', async (op) => {
    t().result_approvals.push({ id: 'c-no', table_key: 'champions', athlete_id: ME, status: 'rejected' });
    fail = (q) => q.table === 'result_approvals' && q.op === op;
    expect(await selfDelete(opts)).toMatchObject({ ok: false, failed: ['result_approvals: db timeout'] });
    expect(users).toHaveLength(2);
    fail = () => false;
    expect((await selfDelete(opts)).ok).toBe(true);
    expect(t().result_approvals.map((r) => [r.id, r.athlete_id])).toEqual([['r2', OTHER], ['c-no', null]]);
  });
  it('could not go: it stops with the login alive, and asking again finishes', async () => {
    fail = (q) => q.table === 'result_approvals' && q.op === 'delete';
    expect(await selfDelete(opts)).toMatchObject({ ok: false, failed: ['result_approvals: db timeout'] });
    expect(users).toHaveLength(2); expect(row().name).toBe('Dana Levi');
    fail = () => false;
    expect((await selfDelete(opts)).ok).toBe(true);
    expect(t().result_approvals.map((r) => r.id)).toEqual(['r2']);
  });
  it('the tables are not there yet: the deletion is completed', async () => {
    const { result_approvals: _a, result_approval_events: _b, ...before } = SCHEMA;
    void _a; void _b; build(before);
    expect(await selfDelete(opts)).toMatchObject({ ok: true, failed: [] });
    expect(users.map((u) => u.id)).toEqual(['u-other']);
  });
});

describe('cut off after the login is gone', () => {
  const requests = () => of('account_deletion_requests').map((r) => [r.status, r.reason]);
  it('an open request says so; finishing it closes that one, and there is no second', async () => {
    const from = (db.client as any).from.bind(db.client);
    (db.client as any).from = (table: string) => { if (table === 'activity_streams') throw new Error('the process was cut off'); return from(table); };
    await expect(selfDelete()).rejects.toThrow('cut off');
    expect(users.map((u) => u.id)).toEqual(['u-other']);
    expect(requests()).toEqual([['pending', expect.stringMatching(/did not finish/)]]);
    (db.client as any).from = from;
    expect((await selfDelete({ everything: true, resume: true })).ok).toBe(true);
    expect(requests()).toEqual([['done', expect.stringMatching(/^self-service: deleted/)]]);
  });
  it('switched off: a failed step leaves one open request, and the retry closes it', async () => {
    fail = (q) => q.table === 'activity_streams' && q.op === 'delete';
    expect((await selfDelete({})).ok).toBe(false);
    expect(requests()).toEqual([['pending', expect.stringMatching(/the login is gone and a step is left/)]]);
    fail = () => false;
    expect((await selfDelete({ resume: true })).ok).toBe(true);
    expect(requests()).toEqual([['done', expect.stringMatching(/^self-service: deleted/)]]);
  });
  it.each([true, false])('which requests are open is not read at the end (full deletion %s): not done, and the retry closes the open one', async (everything) => {
    let once = false;
    fail = (q) => { if (once || q.table !== 'account_deletion_requests' || q.op !== 'select' || row().status !== 'removed') return false; once = true; return true; };
    expect(await selfDelete({ everything })).toMatchObject({ ok: false, audit: 'failed', failed: ['audit'] });
    expect(once).toBe(true);
    expect(requests()).toEqual([['pending', expect.stringMatching(/to be finished/)]]);
    expect((await selfDelete({ everything, resume: true })).ok).toBe(true);
    expect(requests()).toEqual([['done', expect.stringMatching(/^self-service: deleted/)]]);
  });
});
