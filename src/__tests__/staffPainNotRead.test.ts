import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';
import { FEEDBACK_UNREAD_NOTICE } from '@/lib/feedback/pain-view';

/**
 * R119-01: GET /api/coach/athlete/[id] when the pain reports or the last feedback could not be read.
 * An empty list there reads as "no open pain reports", so a failed read is said, and the rest of the card stands.
 */

const RUNNER = 'runner';
let db = createMemoryDb({ schema: {} });
/** table → how many of its reads fail, from the first on. */
let failing: Record<string, number> = {};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => failingReads(db.client as never, (table) => (failing[table] ?? 0) > 0 && failing[table]-- > 0),
}));
const caller = { athleteId: 'coach', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 'c@x' };
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ weeks: [], byAthlete: new Map([[RUNNER, [{ meters: 12_000 }]]]) }) }));
vi.mock('@/lib/features/server', () => ({ featureResolution: async () => ({ enabled: false, source: 'default' }) }));
vi.mock('@/lib/features/manage-server', () => ({ athleteToggleFacts: async () => null, toggleCaller: () => ({}) }));
vi.mock('@/lib/coach/roster-server', () => ({
  readLists: async () => null,
  computeRoster: async () => ({ meta: { today: '2026-12-23', activityWeek: '2026-12-21' }, squads: [], runners: [{ id: RUNNER, lists: [], accuracy: [] }] }),
}));

const { GET } = await import('@/app/api/coach/athlete/[id]/route');
const card = async () => {
  const res = await GET(new Request(`http://x/api/coach/athlete/${RUNNER}`), { params: Promise.resolve({ id: RUNNER }) });
  return { status: res.status, staff: (await res.json()).staff };
};

beforeEach(() => {
  failing = {};
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: {
    pain_reports: ['id', 'athlete_id', 'area', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'mark_injured', 'status', 'resolved_by', 'created_at', 'edited_at', 'updated_at', 'withdrawn_at', 'resolved_at', 'seen_at', 'seen_by', 'last_followup_on', 'escalated_at'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'pain', 'pain_detail', 'difficulty', 'feel', 'comment', 'created_at'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration', 'laps'],
  } });
  db.tables.pain_reports.push({ id: 'p1', athlete_id: RUNNER, area: 'knee', severity: 7, status: 'open', created_at: '2026-12-22T06:00:00Z', seen_at: null });
  db.tables.workout_feedback.push({ id: 'f1', athlete_id: RUNNER, pain: true, pain_detail: 'knee', difficulty: 8, feel: 1, comment: null, created_at: '2026-12-22T06:00:00Z' });
});

describe('the pain reports were not read', () => {
  it('says so instead of an empty list, and the rest of the card stands', async () => {
    failing = { pain_reports: 2 };
    const { status, staff } = await card();
    expect(status).toBe(200);
    expect(staff.painReports).toBeNull();
    expect(staff.painReportsUnread).toBe(true);
    expect(staff.feedback).toMatchObject({ pain: true, rpe: 8 });
    expect(staff.load.weekToDateKm).toBe(12);
    // Nobody has seen a report that did not reach the screen.
    expect(db.tables.pain_reports[0].seen_at).toBeNull();
  });

  it('one bad moment: the second try is the answer', async () => {
    failing = { pain_reports: 1 };
    const { staff } = await card();
    expect(staff.painReports.map((r: { id: string }) => r.id)).toEqual(['p1']);
    expect(staff).not.toHaveProperty('painReportsUnread');
  });

  it('a runner with none: an empty list, and no mark', async () => {
    db.tables.pain_reports.length = 0;
    const { staff } = await card();
    expect(staff.painReports).toEqual([]);
    expect(staff).not.toHaveProperty('painReportsUnread');
  });
});

describe('the last feedback was not read', () => {
  it('has words of its own: a missing one reads as "nothing was written"', async () => {
    failing = { workout_feedback: 2 };
    const { status, staff } = await card();
    expect(status).toBe(200);
    expect(staff.feedback).toMatchObject({ unread: true, pain: false, detail: FEEDBACK_UNREAD_NOTICE });
    expect(staff.painReports).toHaveLength(1);
  });

  it('none written: null, as before', async () => {
    db.tables.workout_feedback.length = 0;
    expect((await card()).staff.feedback).toBeNull();
  });
});
