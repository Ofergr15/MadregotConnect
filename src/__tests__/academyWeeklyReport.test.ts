import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

// The mailer's only way out. Every test asserts on it: the preview must never call it.
const sendEmail = vi.fn(async (_p: unknown) => ({ ok: true, status: 'sent', logId: 'l1' }));
vi.mock('@/lib/cron/auth', async () => (await import('./helpers/legacyCronAuth')).legacyCronAuth);
vi.mock('@/lib/email/send', () => ({ sendEmail: (p: unknown) => sendEmail(p) }));

const compute = vi.fn();
vi.mock('@/lib/academy/report', async (orig) => ({
  ...(await orig<object>()),
  computeAcademyWeekAdherence: (...a: unknown[]) => compute(...a),
}));

let runs: Array<Record<string, unknown>> = [];
const runQueries: Array<Record<string, unknown>> = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      const chain = {
        select: () => chain,
        in: (_c: string, v: unknown) => { q.in = v; return chain; },
        gte: (_c: string, v: unknown) => { q.gte = v; return chain; },
        lt: (_c: string, v: unknown) => { q.lt = v; return chain; },
        range: async () => { runQueries.push(q); return { data: runs, error: null }; },
      };
      return chain;
    },
  }),
}));

let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
const visible = vi.fn();
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()),
  visibleTraineeIds: (...a: unknown[]) => visible(...a),
}));
vi.mock('@/lib/academy/settings-server', () => ({
  loadAcademySettings: async () => ({ report: { recipients: ['manager@club.test'], day: 1 }, tolerances: {} }),
}));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: async () => [] }));
vi.mock('@/lib/academy/load-server', () => ({ sweepActivityLoads: async () => ({ priced: 0 }) }));

import { kmWindowOf, reportPlanWeek, sumRunKm } from '@/lib/academy/weekly-report';
import { academyWeeklyReportEmail } from '@/lib/email';

const athlete = (id: string, name: string, planned: number, done: number) => ({
  athleteId: id, name,
  week: { plannedCount: planned, completedCount: done, completionRate: planned ? done / planned : 0, avgScore: 0.9, workouts: [] },
});

beforeEach(() => {
  sendEmail.mockClear();
  compute.mockReset();
  visible.mockReset();
  runQueries.length = 0;
  compute.mockImplementation(async (o: { weekStart: string; onlyAthleteIds?: string[] | null }) => {
    const all = [athlete('a', 'אבי', 4, 3), athlete('b', 'בתיה', 3, 3)];
    return {
      weekStart: o.weekStart, weekEnd: '2026-11-21',
      athletes: o.onlyAthleteIds ? all.filter((x) => o.onlyAthleteIds!.includes(x.athleteId)) : all,
    };
  });
  runs = [
    { athlete_id: 'a', distance: 10000, start_time: '2026-11-16T06:00:00+00:00', activity_type: 'running' }, // Mon: in the km week
    { athlete_id: 'a', distance: 12500, start_time: '2026-11-22T07:00:00+00:00', activity_type: 'running' }, // Sun after the plan week: still in Mon–Sun
    { athlete_id: 'a', distance: 30000, start_time: '2026-11-18T07:00:00+00:00', activity_type: 'cycling' }, // not a run
    { athlete_id: 'b', distance: 8000, start_time: '2026-11-15T07:00:00+00:00', activity_type: 'running' }, // plan-week Sunday: previous activity week
  ];
});

// The routes pull in a wide import graph; load them once, outside any one test's 5 s budget.
beforeAll(async () => {
  await import('@/app/api/academy/weekly-report/preview/route');
  await import('@/app/api/cron/academy-report/route');
}, 120_000);

describe('the two anchors', () => {
  it('the report covers the last completed plan week (Sunday), or ?weekStart= snapped to its Sunday', () => {
    expect(reportPlanWeek('2026-11-18')).toBe('2026-11-15');
    expect(new Date(`${reportPlanWeek(null)}T12:00:00Z`).getUTCDay()).toBe(0);
  });
  it('km counts the Monday activity week inside the plan week (six days of overlap)', () => {
    expect(kmWindowOf('2026-11-15')).toEqual({ kmWeekStart: '2026-11-16', kmWeekEnd: '2026-11-22' });
  });
  it('sumRunKm: runs only, and only the activity week asked for', () => {
    const km = sumRunKm(runs as never, '2026-11-16');
    expect(km.get('a')).toBeCloseTo(22.5);
    expect(km.has('b')).toBe(false);
  });
});

describe('academyWeeklyReportEmail', () => {
  const base = { weekStart: '2026-11-15', weekEnd: '2026-11-21', rows: [{ name: 'אבי', completedCount: 3, plannedCount: 4, completionRate: 0.75, avgScore: 0.9, kmWeek: 22.5 }] };
  it('draws the km column and says which week it counts', () => {
    const { subject, html } = academyWeeklyReportEmail({ ...base, kmWeekStart: '2026-11-16', kmWeekEnd: '2026-11-22' });
    expect(subject).toContain('15.11–21.11');
    expect(html).toContain('22.5');
    expect(html).toContain('16.11–22.11');
  });
  it('without a km window the column is not drawn (old callers unchanged)', () => {
    const { html } = academyWeeklyReportEmail(base);
    expect(html).not.toContain('ק״מ</th>');
  });
});

describe('GET /api/academy/weekly-report/preview — dry run', () => {
  const get = async (q = '') => (await import('@/app/api/academy/weekly-report/preview/route')).GET(new Request(`http://x/api/academy/weekly-report/preview${q}`));

  it('manager: the whole academy, the exact mail, recipients shown — and nothing sent', async () => {
    caller = { athleteId: 'm', isStaff: true, isSuperUser: false, role: 'academy_manager' };
    visible.mockResolvedValue(null);
    const res = await get('?weekStart=2026-11-15');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ dryRun: true, scope: 'academy', wouldSend: true, weekStart: '2026-11-15', kmWeekStart: '2026-11-16', kmWeekEnd: '2026-11-22', recipients: ['manager@club.test'] });
    expect(body.rows.map((r: { name: string }) => r.name)).toEqual(['אבי', 'בתיה']);
    expect(body.rows.find((r: { athleteId: string }) => r.athleteId === 'a').kmWeek).toBe(22.5);
    expect(body.html).toContain('אבי');
    expect(runQueries[0]).toMatchObject({ gte: '2026-11-16T00:00:00', lt: '2026-11-23T00:00:00' });
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it('academy coach: own trainees only, no recipient addresses', async () => {
    caller = { athleteId: 'c', isStaff: true, isSuperUser: false, role: 'academy_coach' };
    visible.mockResolvedValue(new Set(['b']));
    const body = await (await get('?weekStart=2026-11-15')).json();
    expect(body.scope).toBe('own');
    expect(body.rows.map((r: { athleteId: string }) => r.athleteId)).toEqual(['b']);
    expect(body).not.toHaveProperty('recipients');
    expect(body.html).not.toContain('אבי');
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it('a coach with no trainees: no rows, wouldSend false, no report query', async () => {
    caller = { athleteId: 'c', isStaff: true, isSuperUser: false, role: 'academy_coach' };
    visible.mockResolvedValue(new Set());
    const body = await (await get()).json();
    expect(body).toMatchObject({ wouldSend: false, reason: 'no academy athletes', rows: [], html: null });
    expect(compute).not.toHaveBeenCalled();
  });
  it('a runner is refused; a malformed weekStart is 400', async () => {
    caller = { athleteId: 'r', isStaff: false, isSuperUser: false, role: 'runner' };
    expect((await get()).status).toBe(403);
    caller = { athleteId: 'm', isStaff: true, isSuperUser: true, role: 'admin' };
    expect((await get('?weekStart=junk')).status).toBe(400);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('cron /api/cron/academy-report — same data, does send', () => {
  it('mails the plan-week compliance with the activity-week km column', async () => {
    delete process.env.CRON_SECRET;
    const { GET } = await import('@/app/api/cron/academy-report/route');
    const res = await GET(new Request('http://x/api/cron/academy-report?weekStart=2026-11-15'));
    const body = await res.json();
    expect(body).toMatchObject({ sent: true, weekStart: '2026-11-15', kmWeekStart: '2026-11-16', athletes: 2 });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = sendEmail.mock.calls[0][0] as { html: string; to: string; template: string };
    expect(mail.template).toBe('academy_weekly_report');
    expect(mail.to).toBe('manager@club.test');
    expect(mail.html).toContain('22.5');
  });
  it('nothing planned → no mail', async () => {
    compute.mockResolvedValue({ weekStart: '2026-11-15', weekEnd: '2026-11-21', athletes: [athlete('a', 'אבי', 0, 0)] });
    const { GET } = await import('@/app/api/cron/academy-report/route');
    const body = await (await GET(new Request('http://x/api/cron/academy-report?weekStart=2026-11-15'))).json();
    expect(body).toMatchObject({ sent: false, reason: 'no planned workouts' });
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
