import { beforeEach, expect, it, vi } from 'vitest';
import { failingReads } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';

/** R119-10: the morning round over open pain reports when the answers were not read: nobody is asked, no coach is told. */

const sent = vi.hoisted(() => vi.fn(async (_a: { athleteId: string; kind: string }) => {}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
vi.mock('@/lib/push', () => ({ notifyAthlete: sent }));
vi.mock('@/lib/feedback/pain-server', () => ({ painRecipientIds: async () => ({ ids: ['coach'] }) }));
const { runPainFollowups } = await import('@/lib/feedback/followups-server');

const NINE = new Date('2026-12-24T07:10:00Z');
let db: ReturnType<typeof createMemoryDb>;
let fails = false;
const round = () => runPainFollowups(failingReads(db.client as never, (table) => fails && table === 'pain_checkins') as never, NINE);
beforeEach(() => {
  fails = false;
  sent.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: {
    pain_reports: ['id', 'athlete_id', 'area', 'status', 'created_at', 'last_followup_on', 'escalated_at'],
    pain_checkins: ['report_id', 'trend', 'created_at'],
    athletes: ['id', 'name'],
  } });
  const report = (id: string, created_at: string) => db.tables.pain_reports.push({ id, athlete_id: id, area: 'knee', status: 'open', created_at, last_followup_on: null, escalated_at: null });
  report('new', '2026-12-20T06:00:00Z');
  report('old', '2026-12-01T06:00:00Z');
});

it('answers not read: the round is skipped, and the next one still asks and tells', async () => {
  fails = true;
  const before = JSON.stringify(db.tables.pain_reports);
  expect(await round()).toEqual({ asked: 0, escalated: 0 });
  expect(sent).not.toHaveBeenCalled();
  expect(JSON.stringify(db.tables.pain_reports)).toBe(before);
  fails = false;
  expect(await round()).toEqual({ asked: 1, escalated: 1 });
  expect(sent.mock.calls.map(([a]) => a.kind).sort()).toEqual(['pain_followup', 'pain_no_checkin']);
});
