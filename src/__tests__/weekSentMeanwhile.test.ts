// The planner was opened before the club's week was sent, and saves a new one: the sent week stays (S42 6b4632ac). The
// bodies are the ones the screen sends, read from its source, through the real /api/plans over one in-memory database.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { withoutDraftsFor } from '@/lib/plans/scope';
import { createMemoryDb, uid } from './helpers/memory-db';

const WEEK = '2026-12-20';
const TRAINEE = uid();
const COACH = uid();
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: true, athleteId: COACH, name: 'Coach One', role: 'coach' } }),
}));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));

const { POST, PUT } = await import('@/app/api/plans/route');

const src = (file: string) => readFileSync(join(process.cwd(), 'src', file), 'utf8');
/** The object a screen passes to JSON.stringify in its `method` call after `from`, built with `vars`. */
function sentBy(file: string, from: string, method: 'POST', vars: Record<string, unknown>) {
  const code = src(file);
  const at = code.indexOf(from);
  expect(at).toBeGreaterThan(-1);
  const body = code.slice(at).match(new RegExp(`(?:fetch\\('/api/plans', |sender\\.first\\()\\{\\s*method: '${method}',[\\s\\S]*?body: JSON\\.stringify\\((\\{[\\s\\S]*?\\})\\),\\s*signal:`))![1]; // to its real end: a field may hold `{})` too
  return new Function(...Object.keys(vars), `return ${body}`)(...Object.values(vars)) as Record<string, unknown>;
}
const call = (method: 'POST', body: unknown) =>
  POST(new Request('http://x/api/plans', { method, body: JSON.stringify(body) }) as never);

const day = (name: string) => [{ dayOfWeek: 4, name, steps: [] }];
const lists = (name: string) => ({ group1: { workouts: day(name) }, group2: { workouts: day(name) }, group3: { workouts: day(name) } });
const put = (status: string, parsed: unknown, athleteId: string | null = null) => {
  db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: athleteId, week_start_date: WEEK, status, parsed_workouts: parsed, created_at: '2026-12-19T00:00:00Z' });
};
const row = () => db.tables.weekly_plans[0] as { id: string; status: string; parsed_workouts: any };
/** What the runner's main week screen is left with (plans/week, dashboard/weekly). */
const runnerSees = () => withoutDraftsFor(db.tables.weekly_plans as never[], false).length;

beforeEach(() => { db = createMemoryDb({ schema: SCHEMA }); });

describe('the planner saves a new week it saw no plan for', () => {
  const PAGE = 'app/(app)/dashboard/plan/new/page.tsx';
  const vars = { HARDCODED_COACH_ID: COACH_ID, weekStartDate: WEEK, inputText: 'text', imageFile: null, grouped: lists('parsed'), wasRead: {}, weekLabel: 'week', quiet: true };
  const doors: Array<[string, string]> = [['text or a file', 'const parsePlan ='], ['the week\'s program', 'const doSyncFromProgram =']];
  const save = (from: string) => call('POST', sentBy(PAGE, from, 'POST', vars));

  it.each(doors)('%s: a week published meanwhile is left as it is, and comes back in the answer', async (_n, from) => {
    put('pushed', lists('published'));
    const res = await save(from);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'week_sent', plan: { id: row().id, status: 'pushed', week_start_date: WEEK, parsed_workouts: { group1: { workouts: [{ name: 'published' }] } } } });
    expect(row()).toMatchObject({ status: 'pushed', parsed_workouts: lists('published') });
    expect(runnerSees()).toBe(1);
  });

  it.each(doors)('%s: also when it was sent and is being edited', async (_n, from) => {
    put('draft', lists('edited'));
    db.tables.weekly_plan_versions.push({ id: uid(), plan_id: row().id, week_start: WEEK, athlete_id: null, version: 1, state: 'published', body: {}, published_at: '2026-12-19T00:00:00Z' });
    expect((await save(from)).status).toBe(409);
    expect(row().parsed_workouts).toEqual(lists('edited'));
  });

  it.each(doors)('%s: no week, or a draft nobody got, is saved as before', async (_n, from) => {
    db.client.storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
    expect((await save(from)).status).toBe(201);
    expect(row().status).toBe('draft');
    expect((await save(from)).status).toBe(201);
    expect(db.tables.weekly_plans).toHaveLength(1);
  });

  it.each(['pushed', 'partial'])('a page that does not ask for it: a %s week is not turned into a draft either', async (status) => {
    put(status, lists('published'));
    const old = { coach_id: COACH_ID, week_start_date: WEEK, original_input: 'x', parsed_workouts: lists('parsed') };
    for (const body of [{ ...old, status: 'draft' }, old]) {
      const res = await call('POST', body);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('week_sent');
    }
    expect(row()).toMatchObject({ status, parsed_workouts: lists('published') });
    expect((await call('POST', { ...old, status: 'pushed' })).status).toBe(201); // sent over a sent week: as before
  });

  it('a trainee\'s own published week does not stand in the club week\'s way', async () => {
    put('pushed', { workouts: day('own') }, TRAINEE);
    expect((await save(doors[0][1])).status).toBe(201);
    expect(db.tables.weekly_plans).toHaveLength(2);
  });

  it('the page shows the published week and says why nothing was saved', () => {
    const code = src(PAGE);
    expect(code.match(/await stopIfSent\(saveRes\);/g)).toHaveLength(2);
    expect(code).toMatch(/setWeekPlans\(\[body\.plan\]\);\s+throw new Error\(t\('errors\.weekSentMeanwhile'\)\);/);
  });

  it("not known whether it was sent: nothing is written", async () => {
    put('draft', lists('edited'));
    const real = db.client.from.bind(db.client);
    db.client.from = ((t: string) => (t === 'weekly_plan_versions' ? { select: () => { throw new Error('timeout'); } } : real(t))) as never;
    expect((await save(doors[0][1])).status).toBe(500);
    expect(row().parsed_workouts).toEqual(lists('edited'));
  });

  it("asked for a trainee's week, which has weekVersion: refused, never ignored", async () => {
    expect((await call('POST', { coach_id: COACH_ID, week_start_date: WEEK, athlete_id: TRAINEE, parsed_workouts: { workouts: day('x') }, ifWeekExists: 'refuseSent' })).status).toBe(400);
    expect(db.tables.weekly_plans).toEqual([]);
  });
});

describe('a new text for a draft (PUT onlyWhileDraft)', () => {
  const save = (more: object = {}) => PUT(new Request('http://x/api/plans', { method: 'PUT', body: JSON.stringify({ plan_id: row().id, parsed_workouts: lists('new'), onlyWhileDraft: true, ...more }) }) as never);
  it('a draft takes it, and stays a draft', async () => {
    put('draft', lists('old'));
    const res = await save();
    expect(res.status).toBe(200);
    expect((await res.json()).plan).toMatchObject({ id: row().id, status: 'draft' });
    expect(row()).toMatchObject({ status: 'draft', parsed_workouts: { group1: { workouts: [{ name: 'new' }] } } });
  });
  it.each(['pushed', 'partial'])('published meanwhile (%s): nothing is written, and the week comes back in the answer', async (status) => {
    put(status, lists('published'));
    const res = await save();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'week_sent', plan: { id: row().id, status, parsed_workouts: lists('published') } });
    expect(row()).toMatchObject({ status, parsed_workouts: lists('published') });
  });
  it('goes with the workouts alone', async () => {
    put('draft', lists('old'));
    expect((await save({ status: 'draft' })).status).toBe(400);
    expect((await save({ parsed_workouts: undefined })).status).toBe(400);
    expect(row().parsed_workouts).toEqual(lists('old'));
  });
});
