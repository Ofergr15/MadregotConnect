// POST /api/feedback when the app files a content report through it (Moderation.swift `feedbackFallback`). The real route,
// the real notifyStaff and the real mail builder against an in-memory DB; pushes, inbox rows and mails are only collected.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const id = (n: number) => `${n}`.repeat(8) + `-${`${n}`.repeat(4)}-4${`${n}`.repeat(3)}-8${`${n}`.repeat(3)}-` + `${n}`.repeat(12);
const ME = id(1), REPORTED = id(2), STAFF = id(3), POST_ID = id(4);
const MY_NAME = 'Reporter Fixture', MY_MAIL = 'reporter@example.test';

const h = vi.hoisted(() => ({
  pushes: [] as Array<{ to: string[]; he: Record<string, unknown>; en: Record<string, unknown> }>,
  inbox: [] as Array<Record<string, unknown>>,
  mails: [] as Array<{ to: string; subject: string; html: string }>,
  staff: [] as string[],
}));
const makeDb = () => createMemoryDb({
  schema: {
    feedback: ['id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'message', 'category', 'priority', 'image_url', 'context', 'ticket_no', 'created_at'],
    athletes: ['id', 'name', 'email', 'role', 'extra_roles', 'is_super_user', 'status', 'approved'],
    feed_items: ['id', 'author_athlete_id'],
    feed_comments: ['id', 'athlete_id'],
  },
  defaults: { feedback: () => ({ id: 'f1', ticket_no: 7, created_at: new Date().toISOString() }) },
});
let db = makeDb();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, email: MY_MAIL, isStaff: false } }),
}));
vi.mock('@/lib/notifications/routing', async (orig) => ({ ...(await orig<object>()), recipientsForKind: async () => h.staff }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), isTestAccount: async () => false }));
vi.mock('@/lib/push', () => ({
  notifyAthlete: vi.fn(),
  subscriptionsForAthletes: async (ids: string[]) => ids.map((athlete_id) => ({ athlete_id })),
  sendPushLocalized: async (subs: Array<{ athlete_id: string }>, copy: (l: string) => Record<string, unknown>) => {
    h.pushes.push({ to: subs.map((s) => s.athlete_id), he: copy('he'), en: copy('en') });
    return { sent: subs.length, byAthlete: {} };
  },
  localesForAthletes: async () => new Map(),
  persistNotifications: async (rows: Array<Record<string, unknown>>) => { h.inbox.push(...rows); return true; },
}));
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: (typeof h.mails)[number]) => { h.mails.push(m); return { ok: true }; } }));

/** Byte for byte what the app sends: the readable text, and the report's own fields as strings in `context`. */
const report = (ctx: Record<string, unknown> = {}) => ({
  message: '[דיווח על תוכן] הודעה בצ׳אט הדבוקה\nסיבה: ספאם או פרסום\nנכתב על ידי: Author Fixture\nתוכן: "quoted words"',
  category: 'general', priority: 'high',
  context: { kind: 'content_report', page: 'ios', targetType: 'group_chat_message', targetId: 'msg-9', authorId: REPORTED, reason: 'spam', ...ctx },
});
const post = async (body: unknown) => {
  const { POST } = await import('@/app/api/feedback/route');
  const res = await POST(new Request('http://x/api/feedback', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer t' } }));
  expect(res.status).toBe(200);
};
const heard = () => h.pushes.flatMap((p) => p.to);
const inboxOf = () => h.inbox.map((r) => r.athleteId);
const everythingSent = () => JSON.stringify([h.pushes, h.inbox, h.mails]);

beforeEach(() => {
  db = makeDb();
  db.tables.athletes.push(
    { id: ME, name: MY_NAME, email: MY_MAIL },
    { id: REPORTED, name: 'Author Fixture', email: 'author@example.test' },
    { id: STAFF, name: 'Staff Fixture', email: 'staff@example.test' },
  );
  h.pushes.length = 0; h.inbox.length = 0; h.mails.length = 0;
  h.staff = [REPORTED, STAFF];
});

describe('POST /api/feedback: a content report from the app', () => {
  it('no alert, inbox row or mail says who filed it: no name, address, id or picture', async () => {
    await post(report());
    expect(h.pushes).toHaveLength(1);
    expect(h.mails).toHaveLength(1);
    for (const mine of [MY_NAME, MY_MAIL, ME]) expect(everythingSent()).not.toContain(mine);
    expect(h.inbox.map((r) => r.actorAthleteId)).toEqual([null]);
    expect(h.pushes[0].he).not.toHaveProperty('icon');
  });

  it('the alert says what to do and quotes nobody; the mail keeps the ticket and the text', async () => {
    await post(report());
    expect(h.pushes[0].he).toMatchObject({ title: 'דיווח על תוכן', body: 'דווח תוכן (ספאם) — לבדוק תוך 24 שעות.', url: '/dashboard/review', tag: 'content-report-group_chat_message-msg-9' });
    expect(h.pushes[0].en).toMatchObject({ title: 'Content reported', body: 'Something was reported (spam). Review within 24 hours.' });
    expect(h.mails[0].subject).toBe('🛠️ דיווח על תוכן #7');
    expect(h.mails[0].html).toContain('quoted words');
  });

  it('a staff member it is about gets no push and no inbox row; the others do', async () => {
    await post(report());
    expect(heard()).toEqual([STAFF]);
    expect(inboxOf()).toEqual([STAFF]);
  });

  it('the only one on the list is the one it is about: the other staff hear instead, and with nobody else only the mailbox', async () => {
    h.staff = [REPORTED];
    await post(report());
    expect([heard(), inboxOf(), h.mails.length]).toEqual([[], [], 1]);
    Object.assign(db.tables.athletes.find((a) => a.id === STAFF)!, { role: 'coach' });
    await post(report({ targetId: 'msg-10' }));
    expect([heard(), inboxOf(), h.mails.length]).toEqual([[STAFF], [STAFF], 2]);
    for (const mine of [MY_NAME, MY_MAIL, ME]) expect(everythingSent()).not.toContain(mine);
  });

  it('a post or a comment: the author comes from our row, not from what the app sent', async () => {
    db.tables.feed_items.push({ id: POST_ID, author_athlete_id: REPORTED });
    db.tables.feed_comments.push({ id: POST_ID, athlete_id: REPORTED });
    for (const targetType of ['feed_item', 'comment']) {
      h.pushes.length = 0;
      await post(report({ targetType, targetId: POST_ID, authorId: STAFF }));
      expect(heard()).toEqual([STAFF]);
    }
  });

  it("a member's page: the page's owner, with no author id in the report too", async () => {
    await post(report({ targetType: 'profile', targetId: REPORTED.toUpperCase(), authorId: undefined }));
    expect(heard()).toEqual([STAFF]);
  });

  it('nobody can tell who it is about (a photo, an academy message): everybody on the list gets the nameless alert', async () => {
    for (const authorId of [undefined, 'not-an-id']) {
      h.pushes.length = 0;
      await post(report({ targetType: 'photo', targetId: 'p1', authorId }));
      expect(heard()).toEqual([REPORTED, STAFF]);
    }
    expect(h.mails).toHaveLength(2);
    expect(everythingSent()).not.toContain(MY_NAME);
  });

  it("the technical mailbox is the reported person's own address: no mail", async () => {
    db.tables.athletes.find((a) => a.id === REPORTED)!.email = 'App@madregot.app';
    await post(report());
    expect(h.mails).toHaveLength(0);
    expect(heard()).toEqual([STAFF]);
  });

  it('the saved row is as before: who filed it, and all of the context', async () => {
    await post(report());
    expect(db.tables.feedback).toHaveLength(1);
    expect(db.tables.feedback[0]).toMatchObject({
      athlete_id: ME, athlete_name: MY_NAME, athlete_email: MY_MAIL, message: report().message, category: 'general', context: report().context,
    });
  });
});

describe('POST /api/feedback: ordinary feedback is unchanged', () => {
  it.each([
    ['no kind', { page: 'ios' }], ['another kind', { kind: 'coach_question', authorId: REPORTED }], ['no context', undefined], ['a text context', 'content_report'],
  ])('%s: named, with the person on the inbox row, to everybody on the list', async (_what, context) => {
    await post({ message: 'broken button', category: 'bug_report', context });
    expect(heard()).toEqual([REPORTED, STAFF]);
    expect(h.pushes[0].he).toMatchObject({ title: '🐞 דיווח חדש על תקלה', body: `${MY_NAME}: broken button`, tag: `problem-report-${ME}` });
    expect(h.inbox.map((r) => r.actorAthleteId)).toEqual([ME, ME]);
    expect(h.mails[0].subject).toBe(`🛠️ דיווח תקלה #7 — ${MY_NAME}`);
  });
});
