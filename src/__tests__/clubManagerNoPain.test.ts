import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Q-107a: the club manager (מנהל מדרגות) is staff but never sees pain (owner decision 16.12).
 * Three staff routes read workout_feedback.pain without going through staffMaySeePain; each
 * must strip pain (and what it derives) for a caller with ['runner', 'club_manager'], and keep
 * the rest of the answer. A coach still gets pain. The real gates run; only the session is faked.
 */

let user: any;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: any) => fn }));
vi.mock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => null, inScope: (rows: any[]) => rows }));
vi.mock('@/lib/coach/roster-server', () => ({
  computeRoster: async () => ({ runners: [{ id: 'r1', lists: [], accuracy: [] }], meta: { today: '2026-12-17', activityWeek: '2026-12-14' }, squads: [] }),
  readLists: async () => null,
}));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ byAthlete: new Map() }) }));
vi.mock('@/lib/features/server', () => ({ featureResolution: async () => ({ enabled: false, source: 'default' }) }));
vi.mock('@/lib/features/manage-server', () => ({ athleteToggleFacts: async () => null, toggleCaller: (c: any) => c }));

const recent = new Date(Date.now() - 86_400_000).toISOString();
const FEEDBACK = [
  { id: 'f1', athlete_id: 'r1', created_at: recent, pain: true, pain_detail: 'ברך שמאל', wants_feedback: false, comment: null, coach_reply_at: null, difficulty: 6, feel: null },
  { id: 'f2', athlete_id: 'r2', created_at: recent, pain: false, pain_detail: null, wants_feedback: true, comment: 'שאלה', coach_reply_at: null, difficulty: 5, feel: null },
];
const TABLES: Record<string, any[]> = {
  workout_feedback: FEEDBACK,
  workout_feedback_messages: [],
  athletes: [
    { id: 'r1', name: 'רץ', avatar_url: null, group_id: null, groups: null, is_academy: false },
    { id: 'r2', name: 'רצה', avatar_url: null, group_id: null, groups: null, is_academy: false },
  ],
  pain_reports: [],
  athlete_activities: [],
  athlete_prs: [],
};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (t: string) => {
      let rows = [...(TABLES[t] ?? [])];
      const q: any = {};
      q.returns = () => q;
      for (const k of ['select', 'gte', 'lte', 'or', 'order', 'in', 'not', 'is', 'limit', 'neq', 'update']) q[k] = () => q;
      q.eq = (col: string, v: unknown) => { if (col === 'athlete_id' || col === 'id') rows = rows.filter((r) => r[col] === v); return q; };
      q.range = (f: number, to: number) => { rows = rows.slice(f, to + 1); return q; };
      q.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      q.then = (ok: any) => Promise.resolve({ data: rows, error: null }).then(ok);
      return q;
    },
  }),
}));

const base = { email: 'm@x', isSuperUser: false, canApprove: false, isStaff: true, athleteId: 'm1', isCoreRunner: false };
const manager = { ...base, role: 'runner', roles: ['runner', 'club_manager'] };
const coach = { ...base, role: 'coach', roles: ['coach'] };
const req = (url: string) => new Request(`http://x${url}`, { headers: { authorization: 'Bearer t' } });

const athleteRoute = await import('@/app/api/coach/athlete/[id]/route');
const pulse = await import('@/app/api/coach/pulse/route');
const attention = await import('@/app/api/staff/attention/route');

beforeEach(() => { user = manager; });

describe('club manager gets no pain', () => {
  it('coach/athlete/[id]: the feedback stays, pain/where/repeat do not', async () => {
    const res = await athleteRoute.GET(req('/api/coach/athlete/r1'), { params: Promise.resolve({ id: 'r1' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.staff.feedback).toMatchObject({ pain: false, where: null, repeat: false });
    expect(JSON.stringify(body)).not.toContain('ברך');
    expect(body.staff.painReports).toEqual([]);
  });
  it('coach/pulse: no pain reason, count, detail or pain-only runner', async () => {
    const body = await (await pulse.GET(req('/api/coach/pulse'))).json();
    expect(body.counts.pain).toBe(0);
    expect(body.attention.map((a: any) => a.athleteId)).toEqual(['r2']);
    expect(JSON.stringify(body)).not.toContain('ברך');
    expect(body.attention.every((a: any) => !a.reasons.includes('pain') && a.painDetail === null && a.painTimes === 0)).toBe(true);
  });
  it('staff/attention: pain is 0 and a pain-only report is not counted as waiting', async () => {
    const body = await (await attention.GET(req('/api/staff/attention'))).json();
    expect(body).toEqual({ pain: 0, wantsReply: 1, people: 1, total: 1 });
  });
});

describe('a coach still gets pain', () => {
  beforeEach(() => { user = coach; });
  it('in all three routes', async () => {
    const a = await (await athleteRoute.GET(req('/api/coach/athlete/r1'), { params: Promise.resolve({ id: 'r1' }) })).json();
    expect(a.staff.feedback.pain).toBe(true);
    const p = await (await pulse.GET(req('/api/coach/pulse'))).json();
    expect(p.counts.pain).toBe(1);
    const s = await (await attention.GET(req('/api/staff/attention'))).json();
    expect(s.pain).toBe(1);
  });
});
