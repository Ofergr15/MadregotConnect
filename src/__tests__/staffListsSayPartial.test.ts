import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

/** Staff lists that stop at a number of rows say so, and answers to a poll that were not read are never "nobody answered". Synthetic data only. */
let db: ReturnType<typeof createMemoryDb>;
let broken = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/access/require-content', () => ({ requireContentLevel: async () => ({ denied: null }) }));
vi.mock('@/lib/auth/require-approver', async (orig) => ({ ...(await orig<object>()), requireApprover: async () => ({ denied: null }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireMember: async () => null }));
const { COACH_ID } = await import('@/lib/constants');
const training = await import('@/app/api/plans/training/route');
const nutrition = await import('@/app/api/plans/nutrition/route');
const surveys = await import('@/app/api/admin/surveys/route');
const post = await import('@/app/api/admin/content/post/route');
const { recentPublished } = await import('@/lib/publish/server');

const POST_ID = '00000000-0000-4000-8000-000000000001';
const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString();
beforeEach(() => {
  broken = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: { plans: ['id', 'coach_id', 'type', 'week_label', 'content', 'created_at'], ...Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)])) },
    maxRows: 1000,
    fail: (q) => (broken && q.table === 'survey_responses' ? { code: '57014', message: 'timeout' } : null),
  });
});

describe.each([['training', training], ['nutrition', nutrition]] as const)('the %s plans', (type, route) => {
  const fill = (n: number) => { for (let i = 0; i < n; i++) db.tables.plans.push({ id: `p${i}`, coach_id: COACH_ID, type, week_label: `w${i}`, content: 'x', created_at: at(i) }); };
  const read = async () => (await route.GET(new Request('http://x'))).json();
  it('200 or fewer: all of them, and nothing is said', async () => {
    fill(200);
    const j = await read();
    expect([j.plans.length, 'truncated' in j]).toEqual([200, false]);
  });
  it('more: the newest 200, and it says that there are older ones', async () => {
    fill(203);
    const j = await read();
    expect([j.plans.length, j.plans[0].id, j.truncated]).toEqual([200, 'p202', true]);
  });
});

describe('the answers to a poll, on the other staff screens', () => {
  beforeEach(() => {
    db.tables.surveys.push({ id: 's1', question_he: 'q', options_he: ['x', 'y'], closes_at: null, created_at: at(1), audience_type: 'all', audience_id: null, created_by: null });
    db.tables.feed_items.push({ id: POST_ID, type: 'announcement', body: 'q', payload: { surveyId: 's1' }, media: null, occurred_at: at(1), comment_count: 0, like_count: 0, author_athlete_id: null, deleted_at: null });
    // More than one page of them: two answers each.
    for (let i = 0; i < 1100; i++) db.tables.survey_responses.push({ id: `r${String(i).padStart(4, '0')}`, survey_id: 's1', athlete_id: `m${i >> 1}`, option_index: i % 2 });
  });
  const list = () => surveys.GET(new Request('http://x'));
  const page = () => post.GET(new Request(`http://x?id=${POST_ID}`));
  it('read: everybody, past the first thousand rows', async () => {
    expect((await (await list()).json()).surveys[0]).toMatchObject({ totalResponses: 550, counts: [550, 550] });
    expect(await (await list()).json()).not.toHaveProperty('answersRead');
    expect(JSON.stringify((await (await page()).json()).results)).toContain('550');
    expect((await recentPublished(db.client as never))[0].answers).toBe(550);
  });
  it('nobody answered: 0', async () => {
    db.tables.survey_responses.length = 0;
    expect((await recentPublished(db.client as never))[0].answers).toBe(0);
  });
  it('not read: an error on the post, the list of polls with a mark, and "not known" beside the other posts', async () => {
    broken = true;
    const res = await list();
    expect([res.status, await res.json()]).toMatchObject([200, { answersRead: false, surveys: [{ id: 's1', totalResponses: 0, counts: [0, 0] }] }]);
    expect((await page()).status).toBe(500);
    expect((await recentPublished(db.client as never))[0].answers).toBeNull();
  });
});
