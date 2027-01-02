// "You can close this, we will tell you": a reading that failed is told as well, and the push says whose week it was.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

type Sent = { athleteId: string; kind: string; url: string; copy: (l: string) => { title: string; body: string } };
const sent = vi.hoisted(() => [] as unknown[]);
const parse = vi.hoisted(() => vi.fn());
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: unknown) => { sent.push(o); return {}; }, notifyAthletes: vi.fn() }));
vi.mock('@/lib/ai/parser', async (orig) => ({ ...(await orig<object>()), parseWorkoutPlan: parse }));
const report = vi.hoisted(() => vi.fn());
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: report }));
const { runParseJob } = await import('@/lib/plan-builder/server');
const { isValidPushUrl, matchPushTarget } = await import('@/lib/notifications/push-targets');

const schema = { plan_parse_jobs: ['id', 'status', 'stage', 'started_at', 'finished_at', 'error', 'error_code', 'result'] };
let db = createMemoryDb({ schema });
const run = (to: string | null = 'c1') => runParseJob(db.client as never, 'j1', { text: 'x' }, to, '2026-12-27');
const pushes = () => sent as Sent[];
beforeEach(() => {
  sent.length = 0; parse.mockReset(); report.mockReset();
  db = createMemoryDb({ schema });
  db.tables.plan_parse_jobs.push({ id: 'j1', status: 'queued' });
});

it('failed: the coach is told once, with the week', async () => {
  parse.mockRejectedValue(new Error('boom'));
  await run();
  expect(db.tables.plan_parse_jobs[0]).toMatchObject({ status: 'failed', error_code: 'parse_failed' });
  expect(pushes()).toHaveLength(1);
  expect(report).toHaveBeenCalledWith('plan-builder/parse-job', expect.any(Error), { jobId: 'j1', code: 'parse_failed' });
  expect(pushes()[0]).toMatchObject({ athleteId: 'c1', kind: 'plan_parse_failed', url: '/dashboard/week?job=j1&week=2026-12-27' });
  expect(pushes()[0].copy('he')).toEqual({ title: 'התוכנית לא נקראה', body: 'הקריאה לא הצליחה. אפשר להעלות שוב.' });
  expect(isValidPushUrl(pushes()[0].url)).toBe(true);
  expect(matchPushTarget(pushes()[0].url)?.nativeOnly).toBeFalsy();
});

it('cancelled, or nobody to tell: no push', async () => {
  parse.mockImplementation(async () => { db.tables.plan_parse_jobs[0].status = 'cancelled'; throw new Error('boom'); });
  await run();
  parse.mockRejectedValue(new Error('boom'));
  await run(null);
  expect(pushes()).toHaveLength(0);
});
