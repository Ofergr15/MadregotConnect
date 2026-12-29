import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** The staff's surveys: answers that were not read are not "0 answers", and a close that was not saved is not "closed". */
let db: ReturnType<typeof createMemoryDb>;
let broken: { table: string; op: string } | null = null;
let asked: string[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/access/require-content', () => ({ requireContentLevel: async () => ({ denied: null }) }));
vi.mock('@/lib/auth/require-admin', () => ({ requireAdminCaller: async () => ({ denied: null, caller: { email: 'admin@example.test' } }) }));
const cancelled = vi.fn(async () => {});
vi.mock('@/lib/surveys', () => ({ surveyAudienceIds: async (_db: unknown, _type: string, _id: unknown, o?: { orThrow?: boolean }) => {
  if (broken?.table !== 'audience') return asked;
  if (o?.orThrow) throw new Error('not read');
  return [];
}, cancelSurveyReminders: () => cancelled(), notifySurveyNonResponders: async () => 0 }));
vi.mock('@/lib/push', () => ({ pushReach: async () => new Set(['a']) }));

const list = await import('@/app/api/admin/content/surveys/route');
const one = await import('@/app/api/admin/content/surveys/[id]/route');
const at = { params: Promise.resolve({ id: 's1' }) };
const getList = () => list.GET(new Request('http://x'));
const getOne = () => one.GET(new Request('http://x'), at);
const close = () => one.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'close' }) }), at);

beforeEach(() => {
  broken = null; asked = ['a', 'b']; cancelled.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      surveys: ['id', 'question_he', 'options_he', 'closes_at', 'created_at', 'audience_type', 'audience_id', 'multi_answer', 'anonymous', 'created_by'],
      survey_responses: ['id', 'survey_id', 'athlete_id', 'option_index', 'created_at'],
      scheduled_notifications: ['id', 'survey_id', 'kind', 'status', 'next_run_at', 'scheduled_at', 'last_sent_at', 'sent_count'],
      feed_items: ['id', 'type', 'payload', 'deleted_at'], athletes: ['id', 'name', 'group_id'], groups: ['id', 'name'],
    },
    fail: (q) => (broken && q.table === broken.table && q.op === broken.op ? { code: '57014', message: 'timeout' } : null),
  });
  const created_at = new Date(Date.now() - 3_600_000).toISOString();
  db.tables.surveys.push({ id: 's1', question_he: 'q', options_he: ['x', 'y'], closes_at: null, created_at, audience_type: 'all', audience_id: null, multi_answer: false, anonymous: false, created_by: null });
  db.tables.survey_responses.push({ id: 'r1', survey_id: 's1', athlete_id: 'a', option_index: 0, created_at });
});

describe('the answers were not read', () => {
  it('read: one answer on both screens', async () => {
    expect((await (await getList()).json()).surveys[0].answers).toBe(1);
    expect((await (await getOne()).json()).answered).toBe(1);
  });
  it('not read: an error on both', async () => {
    broken = { table: 'survey_responses', op: 'select' };
    expect((await getList()).status).toBe(500);
    expect((await getOne()).status).toBe(500);
  });
  it.each(['scheduled_notifications', 'feed_items'])('the list: %s not read is an error, never "no push went" or "no post"', async (table) => {
    broken = { table, op: 'select' };
    expect((await getList()).status).toBe(500);
  });
  it.each(['audience', 'athletes', 'groups', 'scheduled_notifications', 'feed_items', 'surveys'])('one poll: %s not read is an error, never an empty list, "not sent" or "no such poll"', async (table) => {
    broken = { table, op: 'select' };
    expect((await getOne()).status).toBe(500);
  });
});

describe('who was asked was not read', () => {
  it('an error, not "asked 0"', async () => {
    expect((await (await getOne()).json()).asked).toBe(2);
    broken = { table: 'audience', op: 'select' };
    expect((await getOne()).status).toBe(500);
  });
});
describe('several hundred people', () => {
  it('names are read a hundred at a time, everybody is there, and whoever answered from outside is still named', async () => {
    asked = Array.from({ length: 250 }, (_, i) => `m${i}`);
    db.tables.athletes.push(...asked.map((id) => ({ id, name: `name ${id}`, group_id: null })), { id: 'a', name: 'outside', group_id: null });
    const sizes: number[] = [];
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      const q = from(t) as unknown as { in: (c: string, v: unknown[]) => unknown };
      const real = q.in.bind(q);
      if (t === 'athletes') q.in = (c, v) => { sizes.push(v.length); return real(c, v); };
      return q;
    }) as never;
    const body = await (await getOne()).json();
    expect(sizes).toEqual([100, 100, 50, 1]);
    expect(body.asked).toBe(250);
    expect(body.waiting.flatMap((p: { people: unknown[] }) => p.people)).toHaveLength(250);
    expect(body.options[0].people).toEqual([{ id: 'a', name: 'outside' }]);
  });
  it('one part of the names not read is an error, not a shorter list', async () => {
    asked = Array.from({ length: 250 }, (_, i) => `m${i}`);
    broken = { table: 'athletes', op: 'select' };
    expect((await getOne()).status).toBe(500);
  });
});

describe('closing', () => {
  it('saved: closed, and the reminders are dropped', async () => {
    expect(await (await close()).json()).toEqual({ ok: true });
    expect(db.tables.surveys[0].closes_at).toBeTruthy();
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
  it('not saved: an error, and its reminders stay', async () => {
    broken = { table: 'surveys', op: 'update' };
    expect((await close()).status).toBe(500);
    expect(db.tables.surveys[0].closes_at).toBeNull();
    expect(cancelled).not.toHaveBeenCalled();
  });
});
