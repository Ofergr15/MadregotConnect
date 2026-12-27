// The week screen's poll, asked for twice with one id (a double tap, an answer that got lost): one poll, one push.
// Through the real route. Synthetic data only; nothing is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ sends: 0, during: null as null | (() => Promise<unknown>), fail: false, refuse: (() => false) as (q: { table: string; op: string }) => boolean }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'me', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, canApprove: true, email: 'a@x.test' } }) }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => true }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async () => {
  h.sends++;
  const during = h.during; h.during = null;
  if (during) await during();
  if (h.fail) throw new Error('push down');
  return { sent: 1 };
} }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), resolveAudience: async () => [] }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => {}, whoOf: async () => ({ name: 'Coach' }) }));
const { POST } = await import('@/app/api/week-setup/polls/route');
const { sendDuePolls } = await import('@/lib/week-setup/planned-polls-server');

const WEEK = '2026-12-27';
const ID = '3f2b8c1a-5d4e-4f60-9a7b-0c1d2e3f4a5b', ID2 = '4f2b8c1a-5d4e-4f60-9a7b-0c1d2e3f4a5b';
const ask = async (over: object = {}, now = true) => {
  const r = await POST(new Request('http://x/api/week-setup/polls', { method: 'POST', body: JSON.stringify({
    week: WEEK, now, poll: { id: ID, question: 'מה מביאים?', options: ['א', 'ב'], closesAt: null, multi: false, anonymous: false, feed: true, audienceType: 'all', audienceId: null, sendAt: '2026-12-28T06:00:00.000Z', ...over },
  }) }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
const kept = () => { const r = db.tables.app_settings.find((x) => x.key === 'week_planned_polls'); return r ? (typeof r.value === 'string' ? JSON.parse(r.value) : r.value)[WEEK] : undefined; };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-26T18:00:00Z'), toFake: ['Date'] });
  h.sends = 0; h.during = null; h.fail = false; h.refuse = () => false;
  db = createMemoryDb({
    schema: {
      surveys: ['id', 'question_he', 'question_en', 'options_he', 'options_en', 'audience_type', 'audience_id', 'created_by', 'closes_at', 'multi_answer', 'anonymous'],
      scheduled_notifications: ['id', 'kind', 'survey_id', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'audience_type', 'audience_id', 'schedule_type', 'next_run_at', 'status', 'last_sent_at', 'sent_count', 'created_by', 'updated_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'group_id', 'visibility', 'occurred_at', 'pinned_until', 'deleted_at'],
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'name', 'coach_id', 'status', 'role', 'group_id', 'is_academy'],
    },
    unique: { surveys: [['id']], app_settings: [['key']] },
    fail: (q) => (h.refuse(q) ? { message: 'refused' } : null),
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the same poll asked for twice', () => {
  it('sent now: the second answer is the first poll, and nothing goes out again', async () => {
    expect(await ask()).toEqual({ status: 200, body: { ok: true, surveyId: ID } });
    expect(await ask()).toEqual({ status: 200, body: { ok: true, surveyId: ID } });
    expect(await ask({ id: ID.toUpperCase() })).toEqual({ status: 200, body: { ok: true, surveyId: ID } });
    expect([h.sends, db.tables.surveys.length, db.tables.feed_items.length, kept().length]).toEqual([1, 1, 1, 1]);
  });
  it('it went, and the week list was not written: known from the poll itself, and the list is put right', async () => {
    h.refuse = (q) => q.table === 'app_settings' && q.op !== 'select';
    expect((await ask()).status).toBe(500);
    h.refuse = () => false;
    expect(await ask()).toEqual({ status: 200, body: { ok: true, surveyId: ID } });
    expect(h.sends).toBe(1);
    expect(kept()).toMatchObject([{ id: ID, surveyId: ID }]);
  });
  it('while the first is still being sent: not known, and nothing is sent', async () => {
    let second: Awaited<ReturnType<typeof ask>> | null = null;
    h.during = async () => { second = await ask(); };
    expect((await ask()).status).toBe(200);
    expect(second).toMatchObject({ status: 409, body: { code: 'poll_unsure' } });
    expect(h.sends).toBe(1);
  });
  it('the first broke off in the middle of its push: not known, and nothing is sent', async () => {
    h.fail = true;
    expect((await ask()).status).toBe(500);
    h.fail = false;
    expect(await ask()).toMatchObject({ status: 409, body: { code: 'poll_unsure' } });
    expect(h.sends).toBe(1);
  });
  it('for later: kept once, and "send now" after it is that one poll', async () => {
    expect(await ask({}, false)).toEqual({ status: 200, body: { ok: true, id: ID } });
    expect(await ask({}, false)).toEqual({ status: 200, body: { ok: true, id: ID } });
    expect(kept()).toHaveLength(1);
    await ask();
    expect(kept()).toMatchObject([{ id: ID, surveyId: ID }]);
  });
});

describe('another poll', () => {
  it('the poll itself could not be made: the next try makes it', async () => {
    h.refuse = (q) => q.table === 'surveys' && q.op === 'insert';
    expect((await ask()).status).toBe(500);
    h.refuse = () => false;
    expect((await ask()).status).toBe(200);
    expect(h.sends).toBe(1);
  });
  it('the same words with an id of their own, or with none, are a new poll', async () => {
    await ask(); await ask({ id: ID2 }); await ask({ id: undefined }); await ask({ id: 'not-an-id' });
    expect(h.sends).toBe(4);
    expect(new Set(db.tables.surveys.map((s) => s.id)).size).toBe(4);
  });
  it('other words under the id of one that went are refused, as an edit of a sent poll always was', async () => {
    await ask();
    expect(await ask({ question: 'אחר' })).toMatchObject({ status: 409, body: { error: 'already sent' } });
    expect(h.sends).toBe(1);
  });
});

describe('a setting changed after an answer that got lost', () => {
  const CHANGES = [{ anonymous: true }, { multi: true }, { closesAt: '2026-12-29T06:00:00.000Z' }, { options: ['א', 'ג'] }];
  it.each(CHANGES)('%o: not "saved", the poll that is out is another one', async (over) => {
    await ask();
    expect(await ask(over)).toMatchObject({ status: 409, body: { code: 'poll_already_sent' } });
    expect(h.sends).toBe(1);
  });
  it.each(CHANGES)('%o, and the week list was not written', async (over) => {
    h.refuse = (q) => q.table === 'app_settings' && q.op !== 'select';
    await ask();
    h.refuse = () => false;
    expect(await ask(over)).toMatchObject({ status: 409, body: { code: 'poll_already_sent' } });
    expect(h.sends).toBe(1);
  });
});

describe('"send now" that the week list does not know of, and then the timed job', () => {
  const DUE = new Date('2026-12-28T06:01:00.000Z');
  it('it went out: the job does not send it again, and the list gets its poll', async () => {
    h.refuse = (q) => q.table === 'app_settings' && q.op !== 'select';
    await ask();
    h.refuse = () => false;
    await ask({}, false);
    vi.setSystemTime(DUE);
    expect(await sendDuePolls(db.client as never, DUE)).toBe(0);
    expect(h.sends).toBe(1);
    expect(kept()).toMatchObject([{ id: ID, surveyId: ID }]);
  });
  it('not known if it went: not sent, and the list says so', async () => {
    h.fail = true;
    await ask();
    h.fail = false;
    await ask({}, false);
    vi.setSystemTime(DUE);
    expect(await sendDuePolls(db.client as never, DUE)).toBe(0);
    expect(h.sends).toBe(1);
    expect(kept()[0].error).toBe('לא ידוע אם הסקר כבר נשלח');
    expect(await ask()).toMatchObject({ status: 409, body: { code: 'poll_unsure' } });
    expect(h.sends).toBe(1);
  });
  it('a poll nobody sent goes, once', async () => {
    await ask({}, false);
    vi.setSystemTime(DUE);
    expect(await sendDuePolls(db.client as never, DUE)).toBe(1);
    expect(await sendDuePolls(db.client as never, DUE)).toBe(0);
    expect(h.sends).toBe(1);
  });
});
