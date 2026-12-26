// A coach finds their own readings of a week again, and one file is not read twice at the same time. No AI service, no push.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

const held = vi.hoisted(() => ({ db: null as unknown, me: 'c1', later: [] as Array<() => Promise<unknown>>, parse: null as unknown as (i: unknown) => Promise<unknown> }));
vi.mock('@/lib/ai/parser', async (orig) => ({ ...(await orig<object>()), parseWorkoutPlan: (i: unknown) => held.parse(i) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => held.db }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => Promise<unknown>) => { held.later.push(f); } }));
vi.mock('@/lib/plan-builder/route-helpers', async (orig) => ({ ...(await orig<object>()), staff: async () => ({ denied: null, me: held.me, caller: { athleteId: held.me } }) }));

const { GET, POST } = await import('@/app/api/plan-builder/parse-jobs/route');
const one = await import('@/app/api/plan-builder/parse-jobs/[id]/route');

const W = '2026-12-27', NOW = Date.parse('2026-12-25T10:00:00Z');
const PNG = Buffer.from('\x89PNG\r\n\x1a\n' + '\0'.repeat(32), 'latin1').toString('base64');
const COLUMNS = ['id', 'week_start', 'input_kind', 'created_by', 'status', 'stage', 'started_at', 'finished_at', 'error', 'error_code', 'result', 'created_at'];
let db: ReturnType<typeof createMemoryDb>, fail: ((q: { op: string }) => boolean) | null;
let error = { code: '57014', message: 'timeout' };
const jobs = () => db.tables.plan_parse_jobs;
const post = async (body: object = { image: PNG }) => { const r = await POST(new Request('http://x/api/plan-builder/parse-jobs', { method: 'POST', body: JSON.stringify({ week: W, ...body }) }) as never); return { status: r.status, ...(await r.json()) }; };
const list = async (week = W) => { const r = await GET(new Request(`http://x/api/plan-builder/parse-jobs?week=${week}`) as never); return { status: r.status, ...(await r.json()) }; };
const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();
const job = (id: string, o: object = {}) => jobs().push({ id, week_start: W, input_kind: 'image', created_by: 'c1', status: 'running', stage: 'reading', started_at: minutesAgo(1), finished_at: null, created_at: minutesAgo(1), result: null, ...o });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  held.me = 'c1'; held.later = []; fail = null; error = { code: '57014', message: 'timeout' };
  held.parse = async () => ({ workouts: [{ dayOfWeek: 0, name: 'קלה', steps: [] }] });
  db = createMemoryDb({ schema: { plan_parse_jobs: COLUMNS }, unique: { plan_parse_jobs: [['id']] }, defaults: { plan_parse_jobs: () => ({ id: uid(), created_at: new Date().toISOString() }) },
    fail: (q) => (fail?.(q) ? error : null) });
  held.db = db.client;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); });

describe('GET parse-jobs', () => {
  it("this coach's own of that week: running, and ended in the last day; newest first, nothing of what is in them", async () => {
    job('run');
    job('done', { status: 'done', stage: 'done', created_at: minutesAgo(30), started_at: minutesAgo(30), finished_at: minutesAgo(29), result: { workouts: [{ name: 'סוד' }] } });
    job('bad', { status: 'failed', created_at: minutesAgo(40), started_at: minutesAgo(40), finished_at: minutesAgo(39), error: 'סוד', error_code: 'parse_failed' });
    job('other', { created_by: 'c2' });
    job('week', { week_start: '2027-01-03' });
    job('gone', { status: 'cancelled' });
    job('old', { status: 'done', created_at: minutesAgo(25 * 60) });
    job('cut', { created_at: minutesAgo(7) }); // its request is over, it will never end
    const { status, jobs: found } = await list();
    expect(status).toBe(200);
    expect(found).toEqual([
      { id: 'run', status: 'running', stage: 'reading', inputKind: 'image', elapsedSec: 60, createdAt: minutesAgo(1) },
      { id: 'done', status: 'done', stage: 'done', inputKind: 'image', elapsedSec: 60, createdAt: minutesAgo(30) },
      { id: 'bad', status: 'failed', stage: 'reading', inputKind: 'image', elapsedSec: 60, createdAt: minutesAgo(40) },
    ]);
  });
  it('none: an empty list; not a week: 400; no table: 503; not read: 500, never an empty list', async () => {
    expect(await list()).toEqual({ status: 200, jobs: [] });
    expect((await list('2026-12-28')).status).toBe(400);
    fail = () => true;
    expect((await list()).status).toBe(500);
    held.db = createMemoryDb({ schema: {} }).client;
    expect(await list()).toMatchObject({ status: 503, code: 'migration_pending' });
  });
});

describe('the same file sent again', () => {
  it('while it is read: the same reading, run once; after it ended: a new one', async () => {
    const first = await post();
    expect(first.status).toBe(202);
    expect(await post()).toEqual(first);
    expect((await list()).jobs.map((j: { id: string }) => j.id)).toEqual([first.jobId]);
    expect(held.later).toHaveLength(1);
    await held.later[0]();
    expect(jobs()[0]).toMatchObject({ status: 'done', result: { workouts: [{ name: 'קלה' }] } });
    expect(jobs()[0].result).not.toHaveProperty('file');
    expect((await post()).jobId).not.toBe(first.jobId);
    expect(held.later).toHaveLength(2);
  });
  it('two at the same moment: one reading', async () => {
    const [a, b] = await Promise.all([post(), post()]);
    expect(a).toEqual(b);
    expect([jobs().length, held.later.length]).toEqual([1, 1]);
  });
  it('another file, another week or another coach is another reading', async () => {
    await post(); await post({ text: 'ריצה קלה' }); await post({ image: PNG, week: '2027-01-03' });
    held.me = 'c2'; await post();
    expect(new Set(jobs().map((j) => j.id)).size).toBe(4);
    expect(held.later).toHaveLength(4);
  });
  it('one that was cancelled, or cut in the middle, does not hold the file', async () => {
    const { jobId } = await post();
    await one.DELETE(new Request('http://x') as never, { params: Promise.resolve({ id: jobId }) });
    vi.setSystemTime(NOW + 1000);
    const next = await post();
    expect(next.jobId).not.toBe(jobId);
    vi.setSystemTime(NOW + 7 * 60_000);
    expect((await post()).jobId).not.toBe(next.jobId);
    expect(held.later).toHaveLength(3);
  });
  it.each([['queued', 30], ['running', 300]])('one that is %s holds the file for %i seconds, and then a new one starts', async (state, sec) => {
    const { jobId } = await post();
    jobs()[0].status = state;
    vi.setSystemTime(NOW + (sec - 1) * 1000);
    expect((await post()).jobId).toBe(jobId);
    vi.setSystemTime(NOW + sec * 1000);
    const next = await post();
    expect([next.status, next.jobId === jobId, held.later.length]).toEqual([202, false, 2]);
    expect((await post()).jobId).toBe(next.jobId); // the new one has it now
  });
  it('it is not known whether one is running: it is read; the hash is never in an answer', async () => {
    fail = (q) => q.op === 'select';
    const { status, jobId } = await post();
    expect([status, held.later.length]).toEqual([202, 1]);
    fail = null;
    const res = await one.GET(new Request('http://x') as never, { params: Promise.resolve({ id: jobId }) });
    expect(await res.json()).not.toHaveProperty('result');
  });
  it('the look-up answered with "schema cache" or a missing column: it is read; with no table there is nothing to read into', async () => {
    for (const e of [{ code: 'PGRST002', message: 'Could not query the database for the schema cache. Retrying.' }, { code: '42703', message: 'column plan_parse_jobs.created_at does not exist' }]) {
      error = e; fail = (q) => q.op === 'select';
      expect((await post({ text: e.code })).status).toBe(202);
    }
    expect(held.later).toHaveLength(2);
    held.db = createMemoryDb({ schema: {} }).client;
    expect(await post()).toMatchObject({ status: 503, code: 'migration_pending' });
    expect(held.later).toHaveLength(2);
  });
});
