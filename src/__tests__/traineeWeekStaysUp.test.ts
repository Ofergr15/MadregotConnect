// A trainee's published week stays with them while the coach's board saves it and sends it to the watch. The board saved
// it as a draft and put it back in a request nobody waits for, so it was hidden, and stayed hidden if that one was lost.
// The bodies are the board's own, read from its source, through the real /api/plans. Synthetic data only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { withoutDraftsFor } from '@/lib/plans/scope';
import { createMemoryDb, uid } from './helpers/memory-db';

const WEEK = '2026-12-20';
const A = uid(), B = uid();
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: true, athleteId: 'me', name: 'Coach', role: 'admin', roles: ['admin'] } }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
const { POST, PUT } = await import('@/app/api/plans/route');

const board = readFileSync(join(process.cwd(), 'src/components/AcademyPlanComposer.tsx'), 'utf8');
const push = board.slice(board.indexOf('const push = useCallback('));
/** The bodies of the board's PUTs: for a trainee with no watch, and at the end of the send. */
const ends = [...push.matchAll(/method: 'PUT', headers,\s*body: JSON\.stringify\((\{[^\n]*\})\),/g)].map((m) => m[1]);
const words = (name: string) => ({ workouts: [{ dayOfWeek: 4, name, steps: [] }] });
const send = async (method: 'POST' | 'PUT', body: object) => {
  const r = await (method === 'POST' ? POST : PUT)(new Request('http://x/api/plans', { method, body: JSON.stringify(body) }) as never);
  return { status: r.status, body: await r.json() };
};
/** What the board does with the answer of its save, from its own source. */
const endOf = (i: number, plan: { id: string; status: string }, ok: boolean) => {
  const flag = /const whileUp = ([^\n]*);/.exec(push)?.[1] ?? '{}';
  const whileUp = new Function('saved', 'athlete', `return (${flag})`)(new Map([[A, plan]]), { id: A });
  return new Function('planId', 'ok', 'whileUp', `return (${ends[i]})`)(plan.id, ok, whileUp) as object;
};
const save = (id = A) => send('POST', { coach_id: COACH_ID, week_start_date: WEEK, original_input: '[built in-app]', status: 'draft', trainees: [{ athlete_id: id, parsed_workouts: words('new') }] });
const put = (status: string, id = A) => db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: id, week_start_date: WEEK, status, parsed_workouts: words('old'), created_at: '2026-12-19T00:00:00Z' });
const row = (id = A) => db.tables.weekly_plans.find((r) => r.athlete_id === id)!;
const seen = () => withoutDraftsFor(db.tables.weekly_plans as never[], false).length;

beforeEach(() => {
  db = createMemoryDb({
    schema: Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)])),
    defaults: { weekly_plans: () => ({ id: uid(), created_at: '2026-12-19T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid() }) },
  });
});

describe.each(['pushed', 'partial'])('a %s week', (st) => {
  it('has the new words and is still up while it is sent, and if the last request never comes', async () => {
    put(st);
    const r = await save();
    expect(r).toMatchObject({ status: 201, body: { plans: [{ plan: { status: st } }] } });
    expect(row()).toMatchObject({ status: st, parsed_workouts: words('new') });
    expect(seen()).toBe(1);
  });
  it('also when one trainee is saved alone, by a client that asks for a draft', async () => {
    put(st);
    await send('POST', { coach_id: COACH_ID, week_start_date: WEEK, athlete_id: A, parsed_workouts: words('new'), status: 'draft' });
    expect(row()).toMatchObject({ status: st, parsed_workouts: words('new') });
  });
  it.each([[true, 'pushed'], [false, 'partial']])('the send ended, all of it arrived: %s → %s', async (ok, end) => {
    put(st);
    const { body } = await save();
    expect((await send('PUT', endOf(1, body.plans[0].plan, ok))).status).toBe(200);
    expect(row().status).toBe(end);
  });
  it.each([0, 1])('taken back while it was being sent: it stays back (request %i)', async (i) => {
    put(st);
    const { body } = await save();
    row().status = 'draft';
    expect(await send('PUT', endOf(i, body.plans[0].plan, true))).toMatchObject({ status: 409, body: { code: 'week_taken_back' } });
    expect(row().status).toBe('draft');
  });
});

describe('a real draft, or no week yet: as before', () => {
  it.each(['draft', null])('%s: a draft until the send ended', async (st) => {
    if (st) put(st);
    const { body } = await save();
    expect(row().status).toBe('draft');
    expect(seen()).toBe(0);
    expect((await send('PUT', endOf(1, body.plans[0].plan, false))).status).toBe(200);
    expect(row().status).toBe('partial');
  });
  it("one trainee's week is up and the other's is not: each by its own", async () => {
    put('pushed'); put('draft', B);
    await send('POST', { coach_id: COACH_ID, week_start_date: WEEK, status: 'draft', trainees: [A, B].map((id) => ({ athlete_id: id, parsed_workouts: words('new') })) });
    expect([row(A).status, row(B).status]).toEqual(['pushed', 'draft']);
  });
});

it('the flag goes with a status alone', async () => {
  put('pushed');
  expect((await send('PUT', { plan_id: row().id, onlyWhileSent: true, parsed_workouts: words('x') })).status).toBe(400);
  expect((await send('PUT', { plan_id: row().id, onlyWhileSent: true, status: 'pushed', parsed_workouts: words('x') })).status).toBe(400);
  expect(row().parsed_workouts).toEqual(words('old'));
});
