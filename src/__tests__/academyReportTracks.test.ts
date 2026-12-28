import { beforeEach, describe, expect, it, vi } from 'vitest';

// The weekly report by track (`academy_track_from_form`): counts, only in the whole academy's report. Nothing is sent. Synthetic people only.
const h = vi.hoisted(() => ({ on: true, fail: false, people: [
  { id: 'a', is_academy: true, academy_track: 'frontal' }, { id: 'b', is_academy: true, academy_track: null, academy_intake: { focus: 'רק תכנית אימון' } },
  { id: 'c', is_academy: true, academy_track: null }, { id: 'y', is_academy: true, academy_track: 'online', is_youth: true },
] }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async () => h.on }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (table: string) => {
  const q: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'in', 'gte', 'lt', 'order']) q[k] = () => q;
  q.range = async () => (table !== 'athletes' ? { data: [], error: null } : h.fail ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: h.people, error: null });
  return q;
} }) }));
vi.mock('@/lib/academy/report', async (o) => {
  const person = (athleteId: string, week: object = {}) => ({ athleteId, name: `Name ${athleteId}`, week: { plannedCount: 4, completedCount: 3, completionRate: 0.75, avgScore: 0.9, workouts: [], ...week } });
  return { ...(await o<object>()), computeAcademyWeekAdherence: async () => ({ weekStart: '2026-12-13', weekEnd: '2026-12-19', athletes: [
    person('a', { all: { plannedCount: 6, completedCount: 5, completionRate: 0.8, avgScore: 0.9 } }), person('b'), person('c'), person('y')] }) };
});
const { buildWeeklyReport, mailParams } = await import('@/lib/academy/weekly-report');
const { academyWeeklyReportEmail } = await import('@/lib/email');
const html = async (opts = {}) => academyWeeklyReportEmail(mailParams(await buildWeeklyReport('2026-12-13', opts))).html;
beforeEach(() => { h.on = true; h.fail = false; });

describe('the weekly report by track', () => {
  it('trainees and workouts of each track, under 21 in the total alone', async () => {
    expect((await buildWeeklyReport('2026-12-13')).tracks).toEqual({ teams: { trainees: 1, planned: 6, done: 5 }, online: { trainees: 1, planned: 4, done: 3 }, unknown: { trainees: 1, planned: 4, done: 3 } });
    const mail = await html();
    expect(mail).toContain('אקדמיה בדבוקות: 1 מתאמן · 5 מתוך 6');
    expect(mail).toContain('עוד לא נבחר: 1 מתאמן · 3 מתוך 4');
  });
  it('off, in a coach\'s own preview, or not read: the report is as before', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.on = false;
    const before = await html();
    expect(before).not.toContain('אקדמיה בדבוקות');
    h.on = true; h.fail = true;
    expect(await html()).toBe(before);
    h.fail = false;
    expect(await html({ onlyAthleteIds: ['a', 'b', 'c', 'y'] })).toBe(before);
    vi.restoreAllMocks();
  });
});
