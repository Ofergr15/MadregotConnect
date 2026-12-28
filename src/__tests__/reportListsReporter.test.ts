// The three staff lists of content reports: a report about the caller is not in them; to anyone else it is
// as it always was. Fixture data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

const [REPORTER, REPORTED, OTHER, POST_ID, COMMENT_ID] = Array.from({ length: 5 }, uid);
const NAME = 'Reporter Fixture', MAIL = 'reporter@example.test', PACK = 'Pack Fixture';
let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), requireStaff: async () => null, requireStaffCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => null }));
const NOTE_HELD = 'לא ידוע מי כתב את התוכן, ולכן ההערה לא מוצגת.';
let broken: string | null = null;
const makeDb = () => createMemoryDb({
  schema: {
    content_reports: ['id', 'reporter_athlete_id', 'target_type', 'target_id', 'author_athlete_id', 'author_verified', 'reason', 'note', 'status', 'created_at', 'handled_at', 'handled_by'],
    feedback: ['id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'message', 'category', 'status', 'priority', 'admin_notes', 'sort_order', 'created_at', 'context', 'resolved_at', 'fixed_in_version', 'fix_branch', 'fix_commit', 'triaged_by', 'triaged_at', 'triage_note', 'duplicate_of', 'verified_at', 'archived_at', 'source', 'detector', 'evidence', 'affected_count', 'signal_strength', 'first_seen_version', 'finding_key', 'ticket_no', 'image_url'],
    feed_items: ['id', 'author_athlete_id'],
    moderation_actions: ['id', 'report_id', 'target_type', 'target_id', 'action', 'outcome', 'actor_athlete_id', 'note', 'reports_closed', 'created_at'],
    feed_comments: ['id', 'athlete_id'],
    athletes: ['id', 'role', 'extra_roles', 'status', 'approved', 'is_super_user', 'email'],
  },
  fail: (q) => (q.table === broken ? { message: 'down' } : null),
});
let db = makeDb();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

type Row = Record<string, unknown>;
const as = (athleteId: string | null, more: Row = {}) => { caller = { athleteId, isStaff: true, isSuperUser: true, email: '', role: 'admin', ...more }; };
const LISTS: Record<string, () => Promise<Row[]>> = {
  '/api/moderation/report': async () => (await (await (await import('@/app/api/moderation/report/route')).GET(new Request('http://x/r'))).json()).reports,
  '/api/moderation/reports': async () => (await (await (await import('@/app/api/moderation/reports/route')).GET(new Request('http://x/r'))).json()).reports,
  '/api/feedback': async () => (await (await (await import('@/app/api/feedback/route')).GET(new Request('http://x/f'))).json()).feedback,
};
/** One report in both tables. `author`: what is stored beside it. */
const file = (id: string, type: string, target: string, author: string | null) => {
  db.tables.content_reports.push({ id, reporter_athlete_id: REPORTER, target_type: type, target_id: target, author_athlete_id: author, reason: 'spam', note: null, status: 'open', created_at: '2026-12-20T10:00:00Z' });
  db.tables.feedback.push({
    id, athlete_id: REPORTER, athlete_name: NAME, athlete_email: MAIL, group_name: PACK, message: 'a report', created_at: '2026-12-20T10:00:00Z', image_url: '',
    context: { kind: 'content_report', page: 'ios', targetType: type, targetId: target, ...(author ? { authorId: author } : {}), reason: 'spam', extra: REPORTER },
  });
};
const names = (rows: Row[], id: string) => {
  const text = JSON.stringify(rows.find((r) => r.id === id));
  return [REPORTER, NAME, MAIL, PACK].some((x) => text.includes(x));
};

beforeEach(() => {
  broken = null;
  db = makeDb();
  db.tables.feed_items.push({ id: POST_ID, author_athlete_id: REPORTED });
  db.tables.feed_comments.push({ id: COMMENT_ID, athlete_id: REPORTED });
  file('chat', 'photo', 'msg-1', REPORTED);
  file('chat-upper', 'photo', 'file-1', REPORTED.toUpperCase());
  file('post', 'feed_item', POST_ID, OTHER); // the row says who wrote it, not what was sent
  file('comment', 'comment', COMMENT_ID, null);
  file('about-other', 'photo', 'msg-2', OTHER);
  file('nobody', 'photo', 'msg-3', null);
  db.tables.feedback.push({ id: 'plain', athlete_id: REPORTER, athlete_name: NAME, athlete_email: MAIL, group_name: PACK, message: 'a bug', created_at: '2026-12-19T10:00:00Z', image_url: '', context: { page: 'ios', authorId: REPORTED } });
});

describe.each(Object.keys(LISTS))('%s', (path) => {
  const list = LISTS[path];
  const ABOUT = ['chat', 'chat-upper', 'post', 'comment'], REST = ['about-other', ...(path === '/api/feedback' ? ['plain'] : [])];

  it('a report about the caller is not in their list, whatever its kind; the others are', async () => {
    file('profile', 'profile', REPORTED, null); file('pack', 'group_chat_message', 'm-7', REPORTED);
    as(REPORTED);
    expect((await list()).map((r) => r.id).sort()).toEqual([...REST, 'nobody'].sort());
    for (const id of REST) expect([id, names(await list(), id)]).toEqual([id, true]);
    as(OTHER);
    expect((await list()).map((r) => r.id)).toEqual(expect.arrayContaining([...ABOUT, 'profile', 'pack']));
  });

  it('nobody known behind it: nobody is told who filed it, also with no athlete of their own', async () => {
    for (const who of [REPORTED, uid(), null]) { as(who); expect(names(await list(), 'nobody')).toBe(false); }
  });

  it('anybody else gets every other row as it is stored, and so does staff with no athlete', async () => {
    for (const who of [uid(), null]) {
      as(who);
      const rows = await list();
      const table = db.tables[path === '/api/feedback' ? 'feedback' : 'content_reports'];
      for (const row of rows.filter((r) => r.id !== 'nobody')) {
        const kept = table.find((r) => r.id === row.id)!;
        for (const k of ['reporter_athlete_id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'context', 'author_athlete_id']) if (k in kept) expect(row[k]).toEqual(kept[k]);
      }
    }
  });

  it('the same person looking at the app as somebody else', async () => {
    as(uid(), { viewingAsBy: 'x', viewingAsById: REPORTED });
    const rows = await list();
    expect(rows.filter((r) => ABOUT.includes(r.id as string))).toEqual([]);
  });

  it('the author could not be read: that row comes without who filed it, the others as they are', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    as(REPORTED);
    broken = 'feed_items';
    const rows = await list();
    expect([names(rows, 'post'), names(rows, 'about-other')]).toEqual([false, true]);
  });

  it.each(['academy_message', 'workout_share', 'run_chat_message'])('%s: not in the list of the one it is about, whole in the others; with nobody known, for an admin only', async (type) => {
    file('pair', type, 'pair-1', REPORTED); file('pair-nobody', type, 'pair-2', null);
    const got = async () => (await list()).map((r) => r.id).filter((x) => String(x).startsWith('pair')).sort();
    as(REPORTED);
    expect(await got()).toEqual(['pair-nobody']);
    expect(names(await list(), 'pair-nobody')).toBe(false);
    as(OTHER, { isSuperUser: false, role: 'coach', roles: ['coach'] });
    expect(await got()).toEqual(['pair']);
    expect(names(await list(), 'pair')).toBe(true);
  });

  it('nobody known: a neutral line instead of what the reporter wrote, for an admin too; with an author, it is there', async () => {
    const said = { note: 'the note', message: '[a report]\nסיבה: ספאם\nתוכן: "words"\nהערה: the note\nits second line' };
    for (const t of [db.tables.content_reports, db.tables.feedback]) for (const r of t) Object.assign(r, 'note' in r ? { note: said.note } : { message: said.message });
    as(OTHER);
    const rows = await list(), row = rows.find((r) => r.id === 'nobody')!;
    expect(JSON.stringify(row)).not.toMatch(/the note|second line/);
    if (path === '/api/feedback') {
      expect(row.message).toBe(`[a report]\nסיבה: ספאם\nתוכן: "words"\n${NOTE_HELD}`);
      expect(rows.find((r) => r.id === 'plain')!.message).toBe(said.message);
    } else expect(row.note).toBe(NOTE_HELD);
    expect(row.noteHeld).toBe(true);
    expect(rows.find((r) => r.id === 'chat')!.noteHeld).toBe(false);
    if (path === '/api/feedback') expect(rows.find((r) => r.id === 'plain')).not.toHaveProperty('noteHeld');
    for (const t of [db.tables.content_reports, db.tables.feedback]) for (const r of t) Object.assign(r, 'note' in r ? { note: null } : { message: 'a report' });
    expect((await list()).find((r) => r.id === 'nobody')!.noteHeld).toBe(false); // nothing was held
    expect(JSON.stringify(rows.find((r) => r.id === 'chat'))).toContain('the note');
  });

  it('the author not read, and the report names the caller: not in their list', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    file('post-mine', 'feed_item', uid(), REPORTED);
    as(REPORTED); broken = 'feed_items';
    expect((await list()).map((r) => r.id)).not.toContain('post-mine');
  });
});

describe('the feedback queue: a report about the caller', () => {
  const call = async (method: 'PATCH' | 'DELETE', body: object) => (await (await import('@/app/api/feedback/route'))[method](new Request('http://x/f', { method, body: JSON.stringify(body) }))).status;
  const row = (id: string) => db.tables.feedback.find((r) => r.id === id);
  it('is not closed, changed or deleted by them, whether it is in their list or not; by anybody else, yes', async () => {
    file('pair', 'workout_share', 'pair-1', REPORTED);
    as(REPORTED, { isSuperUser: false, role: 'coach', roles: ['coach'] });
    for (const id of ['chat', 'post', 'comment', 'pair']) {
      expect([id, await call('PATCH', { id, status: 'done' }), await call('PATCH', { id, archived: true }), await call('DELETE', { id })]).toEqual([id, 403, 403, 403]);
      expect(row(id)).not.toHaveProperty('status', 'done');
    }
    expect([await call('PATCH', { id: 'about-other', status: 'sprint' }), await call('PATCH', { id: 'plain', status: 'sprint' }), await call('DELETE', { id: 'plain' })]).toEqual([200, 200, 200]);
    as(OTHER, { isSuperUser: false, role: 'coach', roles: ['coach'] });
    expect([await call('PATCH', { id: 'chat', status: 'sprint' }), await call('DELETE', { id: 'pair' })]).toEqual([200, 200]);
    expect(row('pair')).toBeUndefined();
  });
  it('an admin too, while there is another; the only one does it', async () => {
    as(REPORTED, { isSuperUser: false, roles: ['admin'] });
    db.tables.athletes.push({ id: OTHER, role: 'admin', extra_roles: [], status: 'active', approved: true });
    expect(await call('DELETE', { id: 'chat' })).toBe(403);
    db.tables.athletes[0] = { id: OTHER, role: 'runner', extra_roles: [], status: 'active', approved: true, is_super_user: true };
    expect(await call('DELETE', { id: 'chat' })).toBe(403); // a super user is one too
    db.tables.athletes[0].status = 'removed';
    expect(await call('DELETE', { id: 'chat' })).toBe(200);
  });
  it('is not moved by them in the order of the queue; the rest of the same drag is', async () => {
    const order = ['chat', 'post', 'about-other', 'plain'].map((id, i) => ({ id, sort_order: i + 1, priority: 'high' }));
    as(REPORTED);
    expect(await call('PATCH', { order })).toBe(200);
    expect(['chat', 'post', 'about-other', 'plain'].map((id) => row(id)!.sort_order ?? null)).toEqual([null, null, 3, 4]);
    as(OTHER);
    await call('PATCH', { order });
    expect(row('chat')!.sort_order).toBe(1);
  });
  it('the author was not read: nothing is changed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    as(OTHER); broken = 'feed_items';
    expect(await call('DELETE', { id: 'post' })).toBe(500);
    expect(row('post')).toBeDefined();
  });
  it('one that is not in their list is not in its numbers, and its picture is not given', async () => {
    file('pair', 'workout_share', 'pair-1', REPORTED);
    Object.assign(row('pair')!, { status: 'new', image_url: 'data:x' });
    const get = async (q: string) => (await (await import('@/app/api/feedback/route')).GET(new Request(`http://x/f?${q}`))).json();
    as(OTHER);
    expect(await get('count=1')).toEqual({ total: 7, new: 7 }); // eight, less the one about them
    expect(await get('image=pair')).toEqual({ image_url: 'data:x' });
    as(REPORTED);
    expect(await get('count=1')).toEqual({ total: 3, new: 3 });
    expect(await get('image=pair')).toEqual({ image_url: null });
  });
});

it('the audit trail: a decision on the caller\'s own content is not in it; not read = no answer, not a short one', async () => {
  const at = '2026-12-21T10:00:00Z';
  for (const [id, target_type, target_id] of [['a1', 'photo', 'msg-1'], ['a2', 'comment', COMMENT_ID], ['a3', 'photo', 'msg-2'], ['a4', 'photo', 'msg-3']]) db.tables.moderation_actions.push({ id, target_type, target_id, action: 'dismiss', note: id === 'a1' ? 'staff note' : null, created_at: at });
  const get = async () => (await import('@/app/api/moderation/actions/route')).GET(new Request('http://x/a'));
  const got = async () => (await (await get()).json()).actions.map((r: Row) => r.id).sort();
  as(REPORTED);
  expect(await got()).toEqual(['a3', 'a4']);
  as(OTHER);
  expect(await got()).toEqual(['a1', 'a2', 'a4']);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken = 'content_reports';
  expect((await get()).status).toBe(500);
});

it('how many reports there are on the same content: without the ones about the caller', async () => {
  file('one', 'photo', 'same', OTHER); file('two', 'photo', 'same', REPORTED); file('three', 'photo', 'same', OTHER);
  const n = async () => (await LISTS['/api/moderation/reports']()).find((r) => r.target_id === 'same')!.reportsOnTarget;
  as(REPORTED);
  expect(await n()).toBe(2);
  as(uid());
  expect(await n()).toBe(3);
});
