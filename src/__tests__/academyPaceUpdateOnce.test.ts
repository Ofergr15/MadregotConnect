import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaceSession } from '@/lib/academy/coach-tools';

/**
 * S85: a pace update that was approved is not suggested again from the same runs, and approving it twice moves
 * the paces once. The suggestion, the route and the decision row are real; the runs and the plan are given.
 */

type Row = Record<string, unknown>;
const ME = '00000000-0000-4000-8000-0000000000a1', COACH = '00000000-0000-4000-8000-0000000000c1';
const TEST = '2026-09-16';
let rows: Row[] = [];
let sessions: PaceSession[] = [];
let weeks: unknown[] = [];
let readinessFails: 'all' | 'part' | false = false;
/** Holds the reads of the decisions until this many have arrived: two calls that both read before either wrote. */
let meet: { left: number; go: () => void; all: Promise<void> } | null = null;
/** The read of the past decisions fails; the one of the unfinished updates does not. */
let decisionsFail = false;
/** Runs between the two reads of the unfinished updates. */
let between: (() => void) | null = null;
let insertError: { code: string; message: string } | null = null;
const targets: unknown[] = [];

const from = (table: string) => {
  const tests: Array<(r: Row) => boolean> = [];
  const b: Record<string, unknown> = {};
  let columns = '';
  const settle = async () => (decisionsFail && columns.includes('coach:athletes') ? { data: null, error: { code: '57014', message: 'canceling statement' } } : { data: table === 'academy_coach_decisions' ? rows.filter((r) => tests.every((t) => t(r))) : [], error: null });
  Object.assign(b, {
    select: (c?: string) => { columns = c ?? ''; return b; }, order: () => b, limit: () => b,
    eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return b; },
    in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return b; },
    gte: (c: string, v: string) => { tests.push((r) => String(r[c]) >= v); return b; },
    update: (p: Row) => ({ eq: async (c: string, v: unknown) => { rows.filter((r) => r[c] === v).forEach((r) => Object.assign(r, p)); return { error: null }; } }),
    insert: async (p: Row) => {
      if (insertError) return { error: insertError };
      if (p.id && rows.some((r) => r.id === p.id)) return { error: { code: '23505', message: 'duplicate key' } };
      rows.push({ id: `auto-${rows.length}`, created_at: new Date().toISOString(), ...p });
      return { error: null };
    },
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => settle().then(ok, no),
  });
  return b;
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/academy/pairing-server', async (o) => ({ ...(await o<object>()), requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: COACH } }) }));
vi.mock('@/lib/academy/loop-notify', async (o) => ({ ...(await o<object>()), notifyPaceUpdate: async () => {} }));
vi.mock('@/lib/academy/book-server', async (o) => ({
  ...(await o<object>()),
  loadTrainees: async () => [{ id: ME, name: 'A', isAcademy: true, active: true }],
  loadTraineeWeeks: async () => ({}),
}));
vi.mock('@/lib/academy/readiness-server', async (o) => ({ ...(await o<object>()), loadReadinessInputs: async () => { between?.(); if (readinessFails === 'all') throw new Error('timeout'); return readinessFails ? { [ME]: { inputs: { gate: { paused: false, reasons: [] } }, gateUnread: true } } : {}; } }));
vi.mock('@/lib/academy/coach-tools-server', async (o) => {
  const real = await o<typeof import('@/lib/academy/coach-tools-server')>();
  return {
    ...real,
    loadTestBasis: async () => ({ [ME]: { testDate: TEST, thresholdSec: 268 } }),
    loadNotes: async () => ({}),
    loadEvidence: async () => ({ [ME]: { weeks, paceSessions: sessions } }),
    loadDecisions: async (...a: Parameters<typeof real.loadDecisions>) => {
      const read = await real.loadDecisions(...a);
      const m = meet;
      if (m) { if (--m.left <= 0) m.go(); await m.all; }
      return read;
    },
    reresolveFuturePlans: async (_db: unknown, input: { target: unknown }) => { targets.push(input.target); return { weeks: [], sent: 0, unfinished: [] }; },
  };
});

const { POST } = await import('@/app/api/academy/pace-update/route');
const { buildCoachTools } = await import('@/lib/academy/coach-tools-build');
const press = async (action: string) => {
  const res = await POST(new Request('http://x/api/academy/pace-update', { method: 'POST', body: JSON.stringify({ athleteId: ME, action }) }));
  return { status: res.status, body: await res.json() };
};
const suggested = async () => (await buildCoachTools({ from } as never, [ME], { withMissedKm: false })).pace;
/** Runs 8 seconds faster than planned, at the same heart rate. */
const runs = (dates: string[], plannedSec = 245): PaceSession[] => dates.map((date) => ({ date, kind: 'reps', plannedSec, actualSec: plannedSec - 8, avgHr: 160 }));
const handSet = (week_start: string, created_at: string): Row => ({
  id: `old-${rows.length}`, athlete_id: ME, coach_id: COACH, kind: 'pace', action: 'zones', basis_test_date: TEST, week_start,
  changes: { zones: { tempo: 262 } }, evidence: {}, created_at,
});
const approvals = () => rows.filter((r) => r.action === 'apply' || r.action === 'half');

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-22T09:00:00+03:00') }); // Thursday
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  rows = [];
  targets.length = 0;
  meet = null;
  insertError = null;
  between = null;
  decisionsFail = false;
  readinessFails = false;
  weeks = [];
  sessions = runs(['2026-09-29', '2026-10-06', '2026-10-13', '2026-10-20']);
  vi.setSystemTime(new Date('2026-10-22T09:00:00+03:00'));
});

it.each(['all', 'part'] as const)('the readiness was not read (%s): an error and no change, never "no suggestion" (the web closes on that as if it were done)', async (what) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  readinessFails = what;
  expect(await press('apply')).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  expect(approvals()).toEqual([]);
  expect(targets).toEqual([]);
  vi.mocked(console.error).mockRestore();
  readinessFails = false;
  expect((await press('apply')).body).toMatchObject({ ok: true });
});

it('a missed week that was answered is not asked about again when the answers were not read', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  weeks = [{ weekStart: '2026-10-11', sessions: ['2026-10-12', '2026-10-14'].map((date) => ({ date, color: 'red', isLong: false, excused: false })) }];
  const asked = async () => { const t = await buildCoachTools({ from } as never, [ME], { withMissedKm: false }); return [t.missed.map((m) => m.weekStart), t.missing ?? []]; };
  expect(await asked()).toEqual([['2026-10-11'], []]);
  rows.push({ id: 'answered', athlete_id: ME, coach_id: COACH, kind: 'missed', action: 'light', basis_test_date: TEST, week_start: '2026-10-11', changes: null, evidence: {}, created_at: '2026-10-19T08:00:00Z' });
  expect(await asked()).toEqual([[], []]);
  decisionsFail = true;
  expect(await asked()).toEqual([[], ['weeks']]);
  vi.mocked(console.error).mockRestore();
});

describe('an approved pace update beside paces the coach set by hand', () => {
  it('the past decisions were not read: nothing is recorded or sent, so the paces set by hand are not lost', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rows.push(handSet('2026-09-27', '2026-09-28T08:00:00Z'));
    decisionsFail = true;
    expect(await press('apply')).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(approvals()).toEqual([]);
    expect(targets).toEqual([]);
    vi.mocked(console.error).mockRestore();
    decisionsFail = false;
    expect((await press('apply')).body).toMatchObject({ ok: true });
    expect(targets).toEqual([expect.objectContaining({ zones: { tempo: 262 } })]);
  });

  it('set weeks before it: the same runs do not suggest it again, and a second press changes nothing', async () => {
    rows.push(handSet('2026-09-27', '2026-09-28T08:00:00Z'));
    expect(await suggested()).toHaveLength(1);
    expect((await press('apply')).body).toMatchObject({ ok: true, changes: { reps: -8 } });
    expect(await suggested()).toEqual([]);
    expect(await press('apply')).toMatchObject({ status: 409, body: { error: 'no-suggestion' } });
    // The next week has begun, with no new run in it.
    vi.setSystemTime(new Date('2026-10-26T09:00:00+02:00'));
    expect(await suggested()).toEqual([]);
    expect(approvals()).toHaveLength(1);
    expect(targets).toHaveLength(1);
  });

  it('set after it, in the week before it starts: the runs of that week do not count', async () => {
    sessions = runs(['2026-10-18', '2026-10-19', '2026-10-20', '2026-10-21']);
    await press('apply');
    vi.setSystemTime(new Date('2026-10-23T09:00:00+03:00'));
    rows.push(handSet('2026-10-18', '2026-10-23T06:00:00Z'));
    expect(await suggested()).toEqual([]);
  });

  it('new runs, planned at the new paces, do suggest again', async () => {
    rows.push(handSet('2026-09-27', '2026-09-28T08:00:00Z'));
    await press('apply');
    vi.setSystemTime(new Date('2026-11-20T09:00:00+02:00'));
    sessions = [...sessions, ...runs(['2026-10-27', '2026-11-03', '2026-11-10'], 237)];
    expect(await suggested()).toEqual([]);
    sessions = [...sessions, ...runs(['2026-11-17'], 237)];
    const again = await suggested();
    expect(again).toHaveLength(1);
    expect(again[0].kinds[0].sessions.map((s) => s.date)).toEqual(['2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17']);
    expect((await press('apply')).body).toMatchObject({ ok: true });
    expect(approvals()).toHaveLength(2);
    expect(targets.at(-1)).toMatchObject({ reps: -16 });
  });

  it('paces set by hand and no update: the runs count from the week they were set, as before', async () => {
    rows.push(handSet('2026-10-11', '2026-10-12T08:00:00Z'));
    expect(await suggested()).toEqual([]);
    rows = [];
    rows.push(handSet('2026-09-27', '2026-09-28T08:00:00Z'));
    expect(await suggested()).toHaveLength(1);
  });
});

describe('the same suggestion approved by two calls at once', () => {
  it.each([['apply', 'apply'], ['apply', 'half']])('%s and %s: one is recorded and carried out, the other is told it is running', async (...actions) => {
    let go = () => {};
    const all = new Promise<void>((r) => { go = r; });
    meet = { left: actions.length, go, all };
    const answers = await Promise.all(actions.map(press));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 422]);
    expect(answers.find((a) => a.status === 422)?.body).toMatchObject({ ok: false, error: 'unfinished', message: expect.any(String) });
    expect(approvals()).toHaveLength(1);
    expect(targets).toHaveLength(1);
  });

  it('one that finishes while a second press reads: its change is not added again', async () => {
    await press('apply');
    const [row] = approvals();
    const done = row.evidence as Row;
    row.evidence = { ...done, work: { state: 'running', at: new Date().toISOString(), owed: [], told: false } };
    expect((await suggested())[0]).toMatchObject({ unfinished: { action: 'apply' } });
    between = () => { row.evidence = done; };
    expect(await press('apply')).toMatchObject({ status: 409, body: { error: 'no-suggestion' } });
    expect(approvals()).toHaveLength(1);
    expect(targets).toHaveLength(1);
  });

  it('a row that could not be written is still an error, not "running"', async () => {
    insertError = { code: '57014', message: 'timeout' };
    expect(await press('apply')).toMatchObject({ status: 503, body: { error: 'not-stored' } });
    expect(targets).toEqual([]);
  });
});
