// The three staff lists of content reports: a report about the caller comes without who filed it; to anyone else it is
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
let broken: string | null = null;
const makeDb = () => createMemoryDb({
  schema: {
    content_reports: ['id', 'reporter_athlete_id', 'target_type', 'target_id', 'author_athlete_id', 'author_verified', 'reason', 'note', 'status', 'created_at', 'handled_at', 'handled_by'],
    feedback: ['id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'message', 'category', 'status', 'priority', 'admin_notes', 'sort_order', 'created_at', 'context', 'resolved_at', 'fixed_in_version', 'fix_branch', 'fix_commit', 'triaged_by', 'triaged_at', 'triage_note', 'duplicate_of', 'verified_at', 'archived_at', 'source', 'detector', 'evidence', 'affected_count', 'signal_strength', 'first_seen_version', 'finding_key', 'ticket_no', 'image_url'],
    feed_items: ['id', 'author_athlete_id'],
    feed_comments: ['id', 'athlete_id'],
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
  file('chat', 'run_chat_message', 'msg-1', REPORTED);
  file('chat-upper', 'photo', 'file-1', REPORTED.toUpperCase());
  file('post', 'feed_item', POST_ID, OTHER); // the row says who wrote it, not what was sent
  file('comment', 'comment', COMMENT_ID, null);
  file('about-other', 'run_chat_message', 'msg-2', OTHER);
  file('nobody', 'run_chat_message', 'msg-3', null);
  db.tables.feedback.push({ id: 'plain', athlete_id: REPORTER, athlete_name: NAME, athlete_email: MAIL, group_name: PACK, message: 'a bug', created_at: '2026-12-19T10:00:00Z', image_url: '', context: { page: 'ios', authorId: REPORTED } });
});

describe.each(Object.keys(LISTS))('%s', (path) => {
  const list = LISTS[path];
  const ABOUT = ['chat', 'chat-upper', 'post', 'comment'], REST = ['about-other', 'nobody', ...(path === '/api/feedback' ? ['plain'] : [])];

  it('the reported one gets the report without who filed it', async () => {
    as(REPORTED);
    const rows = await list();
    expect(rows).toHaveLength(ABOUT.length + REST.length);
    for (const id of ABOUT) expect([id, names(rows, id)]).toEqual([id, false]);
    for (const id of REST) expect([id, names(rows, id)]).toEqual([id, true]);
    const row = rows.find((r) => r.id === 'chat')!;
    expect(row).toMatchObject(path === '/api/feedback'
      ? { athlete_id: null, athlete_name: 'Anonymous', athlete_email: null, group_name: null, message: 'a report', context: { kind: 'content_report', targetId: 'msg-1', authorId: REPORTED, reason: 'spam' } }
      : { reporter_athlete_id: null, target_id: 'msg-1', author_athlete_id: REPORTED, reason: 'spam' });
  });

  it('anybody else gets every row as it is stored, and so does staff with no athlete', async () => {
    for (const who of [uid(), null]) {
      as(who);
      const rows = await list();
      const table = db.tables[path === '/api/feedback' ? 'feedback' : 'content_reports'];
      for (const row of rows) {
        const kept = table.find((r) => r.id === row.id)!;
        for (const k of ['reporter_athlete_id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'context', 'author_athlete_id']) if (k in kept) expect(row[k]).toEqual(kept[k]);
      }
    }
  });

  it('the same person looking at the app as somebody else', async () => {
    as(uid(), { viewingAsBy: 'x', viewingAsById: REPORTED });
    const rows = await list();
    for (const id of ABOUT) expect([id, names(rows, id)]).toEqual([id, false]);
  });

  it('the author could not be read: that row comes without who filed it, the others as they are', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    as(REPORTED);
    broken = 'feed_items';
    const rows = await list();
    expect([names(rows, 'post'), names(rows, 'about-other')]).toEqual([false, true]);
  });
});
