import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * F-11 / TP #7 — the web pain-triage list.
 *  - lib/feedback/pain-triage (pure): the state machine, the order, the counts;
 *  - lib/feedback/pain-triage-server against the in-memory PostgREST stand-in, with the REAL
 *    shared gate (runnersCallerSeesAsStaff → staffMaySeePain);
 *  - GET /api/coach/pain-triage: gate, flag, validation.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'is_academy'],
  pain_reports: ['id', 'athlete_id', 'area', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'status', 'resolved_by', 'created_at', 'edited_at', 'withdrawn_at', 'resolved_at', 'seen_at', 'seen_by', 'last_followup_on', 'escalated_at'],
  pain_report_messages: ['id', 'report_id', 'sender_id', 'from_staff', 'body', 'created_at'],
  pain_checkins: ['id', 'report_id', 'trend', 'severity', 'created_at'],
};

let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const { triageOf, sortTriage, triageCounts } = await import('@/lib/feedback/pain-triage');
const { loadPainTriage } = await import('@/lib/feedback/pain-triage-server');

const NOW = new Date('2026-12-19T10:00:00Z');
const A = 'aaaaaaaa-0000-4000-8000-000000000001'; // club runner
const B = 'aaaaaaaa-0000-4000-8000-000000000002'; // academy runner, not the club coach's
const C = 'aaaaaaaa-0000-4000-8000-000000000003'; // club runner
const COACH = 'cccccccc-0000-4000-8000-000000000001';

const caller = (over: Record<string, unknown> = {}) => ({
  email: 'coach@x.test', isSuperUser: false, canApprove: false, isStaff: true, athleteId: COACH, role: 'coach', roles: ['coach'], ...over,
}) as never;

const report = (id: string, athleteId: string, over: Record<string, unknown> = {}) => ({
  id, athlete_id: athleteId, area: 'knee', side: 'left', severity: 4, since: 'days', effect: 'altered', note: 'a note', activity_id: null,
  status: 'open', resolved_by: null, created_at: '2026-12-15T08:00:00Z', edited_at: null, withdrawn_at: null, resolved_at: null,
  seen_at: null, seen_by: null, last_followup_on: null, escalated_at: null, ...over,
});

const facts = (over: Record<string, unknown> = {}) => ({
  status: 'open' as const, createdAt: '2026-12-15T08:00:00Z', seenAt: null as string | null, escalatedAt: null as string | null,
  severe: false, staffMessageAts: [] as string[], runnerMessageAts: [] as string[],
  checkins: [] as Array<{ trend: string; severity: number | null; createdAt: string }>, ...over,
});

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
  mem.tables.athletes.push(
    { id: A, coach_id: COACH_ID, name: 'Ay', avatar_url: null, is_academy: false },
    { id: B, coach_id: COACH_ID, name: 'Bee', avatar_url: null, is_academy: true },
    { id: C, coach_id: COACH_ID, name: 'Cee', avatar_url: null, is_academy: false },
    { id: COACH, coach_id: COACH_ID, name: 'Coach', avatar_url: null, is_academy: false },
  );
});

describe('triageOf (pure)', () => {
  it('unseen is new, whatever else happened', () => {
    expect(triageOf(facts({ staffMessageAts: ['2026-12-16T00:00:00Z'] }), NOW)).toMatchObject({ state: 'new', needsReply: true, ageDays: 4 });
  });

  it('seen and quiet is seen; a staff answer makes it answered', () => {
    expect(triageOf(facts({ seenAt: '2026-12-15T09:00:00Z' }), NOW)).toMatchObject({ state: 'seen', needsReply: false });
    expect(triageOf(facts({ seenAt: '2026-12-15T09:00:00Z', staffMessageAts: ['2026-12-15T10:00:00Z'] }), NOW))
      .toMatchObject({ state: 'answered', lastStaffReplyAt: '2026-12-15T10:00:00Z' });
  });

  it('the runner writing after the last staff message puts it back in staff hands', () => {
    const t = triageOf(facts({
      seenAt: '2026-12-15T09:00:00Z', staffMessageAts: ['2026-12-15T10:00:00Z'], runnerMessageAts: ['2026-12-16T07:00:00Z'],
    }), NOW);
    expect(t).toMatchObject({ state: 'runner_waiting', needsReply: true, lastRunnerAt: '2026-12-16T07:00:00Z', lastActivityAt: '2026-12-16T07:00:00Z' });
  });

  it('a "worse" check-in counts as the runner writing; "better" does not', () => {
    const base = { seenAt: '2026-12-15T09:00:00Z', staffMessageAts: ['2026-12-15T10:00:00Z'] };
    const worse = triageOf(facts({ ...base, checkins: [{ trend: 'worse', severity: 6, createdAt: '2026-12-17T07:00:00Z' }] }), NOW);
    expect(worse).toMatchObject({ state: 'runner_waiting', worsening: true, lastCheckin: { trend: 'worse', severity: 6 } });
    const better = triageOf(facts({ ...base, checkins: [{ trend: 'better', severity: 2, createdAt: '2026-12-17T07:00:00Z' }] }), NOW);
    expect(better).toMatchObject({ state: 'answered', worsening: false });
  });

  it('withdrawn wins, and escalated / severe ride along', () => {
    expect(triageOf(facts({ status: 'withdrawn', escalatedAt: '2026-12-18T00:00:00Z', severe: true }), NOW))
      .toMatchObject({ state: 'withdrawn', needsReply: false, escalated: true, severe: true });
  });
});

describe('sortTriage / triageCounts (pure)', () => {
  it('staff turn first, then escalated, severe, worsening, oldest', () => {
    const mk = (id: string, over: Record<string, unknown>) => ({ id, triage: triageOf(facts(over), NOW) });
    const seen = { seenAt: '2026-12-15T09:00:00Z' };
    const items = [
      mk('answered', { ...seen, staffMessageAts: ['2026-12-15T10:00:00Z'] }),
      mk('seen', seen),
      mk('new-late', { createdAt: '2026-12-18T08:00:00Z' }),
      mk('new-early', { createdAt: '2026-12-14T08:00:00Z' }),
      mk('new-severe', { createdAt: '2026-12-18T09:00:00Z', severe: true }),
      mk('new-escalated', { createdAt: '2026-12-18T09:00:00Z', escalatedAt: '2026-12-18T10:00:00Z' }),
      mk('waiting', { ...seen, runnerMessageAts: ['2026-12-16T07:00:00Z'] }),
      mk('withdrawn', { status: 'withdrawn' }),
    ];
    expect(sortTriage(items).map((i) => i.id)).toEqual([
      'new-escalated', 'new-severe', 'new-early', 'new-late', 'waiting', 'seen', 'answered', 'withdrawn',
    ]);
    expect(triageCounts(items)).toEqual({ new: 4, runner_waiting: 1, seen: 1, answered: 1, withdrawn: 1, needsReply: 5 });
  });
});

describe('loadPainTriage', () => {
  it('lists the caller-visible reports with their state, names and no message body', async () => {
    mem.tables.pain_reports.push(
      report('p1', A, { seen_at: '2026-12-15T09:00:00Z' }),
      report('p2', C),
      report('p3', A, { status: 'resolved' }),
    );
    mem.tables.pain_report_messages.push(
      { id: 'm1', report_id: 'p1', sender_id: COACH, from_staff: true, body: 'how is it?', created_at: '2026-12-15T10:00:00Z' },
      { id: 'm2', report_id: 'p1', sender_id: A, from_staff: false, body: 'still hurts', created_at: '2026-12-16T10:00:00Z' },
    );
    const out = await loadPainTriage(mem.client as never, caller(), NOW);
    expect(out.items.map((i) => [i.id, i.triage.state, i.athleteName])).toEqual([
      ['p2', 'new', 'Cee'],
      ['p1', 'runner_waiting', 'Ay'],
    ]);
    expect(out.counts).toMatchObject({ new: 1, runner_waiting: 1, needsReply: 2 });
    // The list never carries a thread body, and never reads one.
    expect(JSON.stringify(out).includes('still hurts')).toBe(false);
    const msgReads = mem.log.filter((q) => q.table === 'pain_report_messages');
    expect(msgReads.every((q) => !(q.columns || '').includes('body'))).toBe(true);
    // A list read stamps nothing.
    expect(mem.log.filter((q) => q.op !== 'select')).toEqual([]);
  });

  it('a club coach never reads an academy runner\'s reports, threads or check-ins', async () => {
    mem.tables.pain_reports.push(report('pa', A), report('pb', B));
    mem.tables.pain_checkins.push({ id: 'c1', report_id: 'pb', trend: 'worse', severity: 7, created_at: '2026-12-16T00:00:00Z' });
    const out = await loadPainTriage(mem.client as never, caller(), NOW);
    expect(out.items.map((i) => i.id)).toEqual(['pa']);
    // Past the ids-only read and the shared gate, nothing names B or B's report.
    const scoped = mem.log.filter((q) => ['pain_report_messages', 'pain_checkins'].includes(q.table)
      || (q.table === 'pain_reports' && (q.columns || '').includes('severity')));
    expect(JSON.stringify(scoped).includes(B)).toBe(false);
    expect(JSON.stringify(scoped).includes('pb')).toBe(false);
  });

  it('the caller\'s own report is not on their staff list', async () => {
    mem.tables.pain_reports.push(report('own', COACH));
    const out = await loadPainTriage(mem.client as never, caller(), NOW);
    expect(out.items).toEqual([]);
  });

  it('a plain member (not staff) gets nothing and no report is read', async () => {
    mem.tables.pain_reports.push(report('pa', A));
    const out = await loadPainTriage(mem.client as never, caller({ isStaff: false, role: 'athlete', roles: ['athlete'] }), NOW);
    expect(out.items).toEqual([]);
    expect(mem.log.filter((q) => q.table === 'pain_reports' && (q.columns || '').includes('severity'))).toEqual([]);
  });

  it('migration 191 missing → empty, flagged', async () => {
    mem = createMemoryDb({ schema: { athletes: SCHEMA.athletes } });
    const out = await loadPainTriage(mem.client as never, caller(), NOW);
    expect(out).toMatchObject({ items: [], migrationPending: true });
  });
});

// ── The route ────────────────────────────────────────────────────────────────

describe('GET /api/coach/pain-triage', () => {
  it('gates, flags and validates', async () => {
    vi.resetModules();
    const state = { denied: null as Response | null, flag: true };
    const load = vi.fn(async () => ({
      items: [
        { id: 'x', triage: { state: 'new', needsReply: true } },
        { id: 'y', triage: { state: 'answered', needsReply: false } },
      ],
      counts: { new: 1, runner_waiting: 0, seen: 0, answered: 1, withdrawn: 0, needsReply: 1 },
    }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({
      requireStaffCaller: async () => ({ denied: state.denied, caller: caller() }),
    }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'web_pain_triage' && state.flag }));
    vi.doMock('@/lib/feedback/pain-triage-server', () => ({ loadPainTriage: load }));
    const { GET } = await import('@/app/api/coach/pain-triage/route');
    const req = (q = '') => new Request(`https://x.test/api/coach/pain-triage${q}`);

    // A plain member: requireStaffCaller refuses, nothing is loaded.
    state.denied = new Response('no', { status: 403 });
    expect((await GET(req())).status).toBe(403);
    state.denied = null;
    expect(load).not.toHaveBeenCalled();

    state.flag = false;
    expect((await GET(req())).status).toBe(404);
    state.flag = true;
    expect(load).not.toHaveBeenCalled();

    expect((await GET(req('?state=everything'))).status).toBe(400);

    const all = await GET(req());
    expect(all.status).toBe(200);
    expect(all.headers.get('cache-control')).toBe('private, no-store');
    expect((await all.json()).items.map((i: { id: string }) => i.id)).toEqual(['x', 'y']);

    const turn = await (await GET(req('?state=needsReply'))).json();
    expect(turn.items.map((i: { id: string }) => i.id)).toEqual(['x']);
    expect(turn.counts.answered).toBe(1);
  });
});
