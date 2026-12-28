import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaceSession } from '@/lib/academy/coach-tools';
import type { ReadinessInputs } from '@/lib/academy/readiness-board';
import type { ReadinessRead } from '@/lib/academy/readiness-server';

/**
 * The shipped pace suggestion behind the readiness gate (coach-tools-build.ts): a trainee
 * who is very tired, has the 3-morning RHR flag, reported pain this week or felt weak over
 * the last 4 runs is NOT in "מחכה לך" (`pace`) — they are in `paused`, with the reasons.
 * Everyone else keeps the suggestion with `readiness` attached (C2's sentence). A trainee
 * the engine is still learning is never paused on form.
 */

let failNotes = false;
/** The plan weeks (Sundays) that time out. */
let failWeeks: string[] = [];
/** "ok" has a plan this week and none next week. */
let planned = false;
const THIS_WEEK = '2026-10-11', NEXT_WEEK = '2026-10-18';
const IDS = ['tired', 'rhr', 'pain', 'feel', 'ok', 'learning'];

vi.mock('@/lib/academy/book-server', () => ({
  loadTrainees: async (_: unknown, ids: string[]) => ids.map(id => ({ id, name: `${id} Trainee`, isAcademy: true, active: true, bandNumber: 4, hasGarmin: true })),
  loadTraineeWeeks: async (_: unknown, _ids: string[], week: string, o?: { orThrow?: boolean }) => {
    if (o?.orThrow && failWeeks.includes(week)) throw new Error('timeout');
    return planned && week === THIS_WEEK ? { ok: { planId: 'p', workouts: [{}] } } : {};
  },
}));

// Five reps sessions all 7 s/km faster than planned at a flat HR: a pace-up for everyone.
const faster: PaceSession[] = ['2026-09-20', '2026-09-23', '2026-09-27', '2026-09-30', '2026-10-04']
  .map(date => ({ date, kind: 'reps', plannedSec: 245, actualSec: 238, avgHr: 166 }));
const sessions: PaceSession[] = [];
const snoozed = new Set<string>();
const decided: Array<Record<string, unknown>> = [];
vi.mock('@/lib/academy/coach-tools-server', () => ({
  loadTestBasis: async (_: unknown, ids: string[]) => Object.fromEntries(ids.map(id => [id, { testDate: '2026-09-16', thresholdSec: 252 }])),
  loadDecisions: async () => ({
    stored: true,
    rows: [...decided, ...[...snoozed].map(id => ({ athleteId: id, kind: 'pace', action: 'snooze', basisTestDate: '2026-09-16', createdAt: new Date().toISOString(), weekStart: null, changes: null }))],
  }),
  loadNotes: async () => (failNotes ? Promise.reject(new Error('timeout')) : {}),
  loadEvidence: async (_: unknown, ids: string[]) => Object.fromEntries(ids.map(id => [id, { weeks: [], paceSessions: sessions }])),
}));

const ok: ReadinessInputs = {
  status: { kind: 'ok' }, pmcToday: { fitness: 47, fatigue: 56, form: -9, ramp: 1 }, bandKey: 'maintain', rampWordKey: 'maintaining',
  heavyLastWeek: true, spark: [40, 47], rhr: { range: { lo: 46, hi: 50 }, today: 51, isToday: true, date: '2026-09-15', missing: null, judged: true, streak: { flag: false, aboveRun: 1 } },
  sleep: { last: 25920, range: { lo: 24000, hi: 28200 }, date: '2026-09-15', missing: null, judged: true }, pain7: false, painDaysAgo: null, feelAvg4: 3, feelFace: 3, effortAvg4: 6.5, feelN: 4,
  raceDays: null, raceName: null, daysSinceRun: 0, prToday: null, gate: { paused: false, reasons: [] },
};
const READS: Record<string, ReadinessInputs> = {
  tired: { ...ok, pmcToday: { ...ok.pmcToday!, form: -32 }, bandKey: 'veryTired', gate: { paused: true, reasons: ['veryTired'] } },
  rhr: { ...ok, rhr: { ...ok.rhr, streak: { flag: true, aboveRun: 3 } }, gate: { paused: true, reasons: ['rhr'] } },
  pain: { ...ok, pain7: true, painDaysAgo: 1, gate: { paused: true, reasons: ['pain'] } },
  feel: { ...ok, feelAvg4: 1, feelFace: 1, gate: { paused: true, reasons: ['feel'] } },
  ok,
  // Learning: the gate itself never names form (readiness.ts), so a −45 here pauses nothing.
  learning: { ...ok, status: { kind: 'learning', daysLeft: 20, daysSeen: 22 }, pmcToday: null, bandKey: null, gate: { paused: false, reasons: [] } },
};
const loadReadinessInputs = vi.fn(async (_db: unknown, ids: string[], _today: string, _opts?: { write?: boolean }) =>
  Object.fromEntries(ids.map(id => [id, { inputs: READS[id], series: [], rows: [], name: `${id} Trainee`, gender: 'male', isAcademy: true, active: true } satisfies ReadinessRead])));
vi.mock('@/lib/academy/readiness-server', () => ({ loadReadinessInputs: (...a: Parameters<typeof loadReadinessInputs>) => loadReadinessInputs(...a) }));

const open: Array<Record<string, unknown>> = [];
vi.mock('@/lib/academy/pace-update-work', async (real) => ({ ...await real<object>(), loadOpenPaceUpdates: async () => open }));

let slowerSwitch = false;
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (f: string) => f === 'pace_slower_when_hr_rose' && slowerSwitch }));

let caller: Record<string, unknown> = {};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ visibleTraineeIds: async () => new Set(IDS) }));

const { buildCoachTools } = await import('@/lib/academy/coach-tools-build');
const { GET } = await import('@/app/api/academy/coach-tools/route');
const NOW = new Date('2026-10-13T17:15:00Z');

beforeEach(() => {
  loadReadinessInputs.mockClear();
  snoozed.clear();
  open.length = 0;
  sessions.splice(0, sessions.length, ...faster);
  decided.length = 0;
});

describe('a pace update some weeks did not get', () => {
  const at = '2026-10-12T08:00:00Z';
  const half = (athleteId: string) => ({
    athleteId, createdAt: at, basisTestDate: '2026-09-16', action: 'half', fromWeek: '2026-10-18',
    evidence: { kinds: [{ kind: 'reps', fromSec: 245, toSec: 242, moved: 5, of: 5, hr: 'flat', sessions: faster }] },
  });
  it('leaves its suggestion up, marked, until it is finished', async () => {
    decided.push({ athleteId: 'ok', kind: 'pace', action: 'half', basisTestDate: '2026-09-16', createdAt: at, weekStart: '2026-10-18', changes: { reps: -3 } });
    const list = async () => (await buildCoachTools({} as never, ['ok'], { now: NOW, withMissedKm: false })).pace;
    expect(await list()).toEqual([]);
    open.push(half('ok'));
    expect((await list())[0]).toMatchObject({ athleteId: 'ok', unfinished: { action: 'half', fromWeek: '2026-10-18' } });
  });

  it('is listed with the approved change when nothing would suggest it any more', async () => {
    sessions.length = 0;
    open.push(half('ok'));
    const { pace } = await buildCoachTools({} as never, ['ok'], { now: NOW, withMissedKm: false });
    expect(pace).toHaveLength(1);
    expect(pace[0]).toMatchObject({
      key: 'pace:ok:2026-09-16', name: 'ok Trainee', basisTestDate: '2026-09-16', current: { reps: 245 },
      kinds: [{ kind: 'reps', direction: 'faster', currentSec: 245, halfSec: -3, deltaSec: -7, moved: 5, hr: 'flat' }],
    });
  });

  it('is listed for a tired trainee and over a "not now", but not after a newer test', async () => {
    snoozed.add('ok');
    open.push(half('ok'), half('tired'), { ...half('pain'), basisTestDate: '2026-08-01' });
    const r = await buildCoachTools({} as never, ['ok', 'tired', 'pain'], { now: NOW, withMissedKm: false });
    expect(r.pace.map(p => p.athleteId)).toEqual(['ok', 'tired']);
    expect(r.paused?.map(p => p.athleteId)).toEqual(['pain']);
  });
});

it('readiness not read: no suggestion goes out without the gate, the answer says so, and an unfinished update stays', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  loadReadinessInputs.mockRejectedValueOnce(new Error('timeout'));
  open.push({
    athleteId: 'ok', createdAt: '2026-10-12T08:00:00Z', basisTestDate: '2026-09-16', action: 'half', fromWeek: '2026-10-18',
    evidence: { kinds: [{ kind: 'reps', fromSec: 245, toSec: 242, moved: 5, of: 5, hr: 'flat', sessions: faster }] },
  });
  const r = await buildCoachTools({} as never, ['ok', 'pain'], { now: NOW, withMissedKm: false });
  expect(r.pace.map(p => p.athleteId)).toEqual(['ok']);
  expect(r.paused).toEqual([]);
  expect(r.missing).toEqual(['weeks']);
  vi.mocked(console.error).mockRestore();
});

it('part of the gate not read: a faster pace stays out and is said, a slower one and the others go through', async () => {
  const unread = (ids: string[]) => Object.fromEntries(ids.map(id => [id, { inputs: READS[id], series: [], rows: [], name: id, gender: 'male', isAcademy: true, active: true, ...(id === 'ok' ? { gateUnread: true as const } : {}) } satisfies ReadinessRead]));
  const list = () => buildCoachTools({} as never, ['ok', 'learning', 'pain'], { now: NOW, withMissedKm: false });
  loadReadinessInputs.mockImplementationOnce(async (_db, ids) => unread(ids));
  const r = await list();
  expect(r.pace.map(p => p.athleteId)).toEqual(['learning']);
  expect(r.paused?.map(p => p.athleteId)).toEqual(['pain']);
  expect(r.missing).toEqual(['weeks']);
  sessions.splice(0, sessions.length, ...faster.map(s => ({ ...s, actualSec: 252 })));
  loadReadinessInputs.mockImplementationOnce(async (_db, ids) => unread(ids));
  const slower = await list();
  expect(slower.pace.map(p => p.athleteId)).toContain('ok');
  expect(slower).not.toHaveProperty('missing');
});

it('row 106: slower at a higher pulse is suggested only with the switch on', async () => {
  sessions.splice(0, sessions.length, ...faster.map((x, i) => ({ ...x, actualSec: 254, avgHr: 150 + i * 4 })));
  const list = async () => (await buildCoachTools({} as never, ['ok'], { now: NOW, withMissedKm: false })).pace;
  expect(await list()).toEqual([]);
  slowerSwitch = true;
  try {
    expect((await list())[0]?.kinds[0]).toMatchObject({ kind: 'reps', direction: 'slower', hr: 'rose' });
  } finally { slowerSwitch = false; }
});

it('the paces the coach set by hand come with the suggestion, and only then', async () => {
  const one = async () => (await buildCoachTools({} as never, ['ok'], { now: NOW, withMissedKm: false })).pace[0];
  expect(await one()).not.toHaveProperty('zones');
  decided.push({ athleteId: 'ok', kind: 'pace', action: 'zones', basisTestDate: '2026-09-16', createdAt: '2026-09-17T08:00:00Z', weekStart: '2026-09-13', changes: { zones: { interval: 240 } } });
  expect((await one()).zones).toEqual({ interval: 240 });
});

describe('the readiness gate on the pace suggestion', () => {
  it.each([
    ['tired', ['veryTired']], ['rhr', ['rhr']], ['pain', ['pain']], ['feel', ['feel']],
  ])('%s → out of "מחכה לך", listed as paused', async (id, reasons) => {
    const r = await buildCoachTools({} as never, IDS, { now: NOW, withMissedKm: false });
    expect(r.pace.map(p => p.athleteId)).not.toContain(id);
    expect(r.paused).toContainEqual({ athleteId: id, name: `${id} Trainee`, reasons });
  });

  it('an ok trainee keeps the suggestion, with the readiness C2 prints', async () => {
    const r = await buildCoachTools({} as never, IDS, { now: NOW, withMissedKm: false });
    const sug = r.pace.find(p => p.athleteId === 'ok')!;
    expect(sug.kinds[0]).toMatchObject({ kind: 'reps', direction: 'faster' });
    expect(sug.readiness).toEqual({
      form: -9, bandKey: 'maintain', rhrFlag: false, rhrKnown: true, pain: false, feelKey: 'trainee.feel.faces.3', gender: 'male',
    });
  });

  it('a trainee still being learned is never paused on form', async () => {
    const r = await buildCoachTools({} as never, IDS, { now: NOW, withMissedKm: false });
    expect(r.pace.find(p => p.athleteId === 'learning')?.readiness).toMatchObject({ form: null, bandKey: null });
    expect(r.paused?.map(p => p.athleteId)).not.toContain('learning');
  });

  it('reads readiness once, only for the trainees with a suggestion, and passes view-as through', async () => {
    await buildCoachTools({} as never, IDS, { now: NOW, withMissedKm: false, write: false });
    expect(loadReadinessInputs).toHaveBeenCalledTimes(1);
    expect(loadReadinessInputs.mock.calls[0][1].sort()).toEqual([...IDS].sort());
    expect(loadReadinessInputs.mock.calls[0][3]).toEqual({ write: false });
  });

  it('uses readiness the caller already read (C2), reading nothing more', async () => {
    const pre = await loadReadinessInputs({}, ['tired'], '2026-10-13');
    loadReadinessInputs.mockClear();
    const r = await buildCoachTools({} as never, ['tired'], { now: NOW, withMissedKm: false, readiness: pre });
    expect(loadReadinessInputs).not.toHaveBeenCalled();
    expect(r.paused).toEqual([{ athleteId: 'tired', name: 'tired Trainee', reasons: ['veryTired'] }]);
  });

  it('the gate comes before the snooze: a held suggestion is listed as held either way', async () => {
    snoozed.add('pain');
    snoozed.add('ok');
    const r = await buildCoachTools({} as never, IDS, { now: NOW, withMissedKm: false });
    expect(r.paused?.map(p => p.athleteId)).toContain('pain');
    expect(r.pace.map(p => p.athleteId)).not.toContain('ok');
  });
});

describe('what could not be read', () => {
  it('is named: the notes, and next week, which is then not called empty', async () => {
    const one = () => buildCoachTools({} as never, ['ok'], { now: NOW, withMissedKm: false });
    planned = true;
    const all = await one();
    expect(all.missing).toBeUndefined();
    expect(all.emptyNext).not.toBeNull();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failNotes = true;
    failWeeks = [NEXT_WEEK];
    try {
      const r = await one();
      expect(r.missing).toEqual(['notes', 'nextWeek']);
      expect(r.emptyNext).toBeNull();

      // This week not read: whose next week is worth saying is not known either. Said once.
      failNotes = false;
      for (failWeeks of [[THIS_WEEK], [THIS_WEEK, NEXT_WEEK]]) {
        const w = await one();
        expect(w.missing).toEqual(['nextWeek']);
        expect(w.emptyNext).toBeNull();
      }
    } finally {
      failNotes = planned = false;
      failWeeks = [];
    }
  });
});

describe('GET /api/academy/coach-tools, "view as" a coach who trains too', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });
  const list = async (athleteId: string, viewing: boolean) => {
    caller = { athleteId, isStaff: true, isSuperUser: false, ...(viewing ? { viewingAsBy: 'admin@example.com' } : {}) };
    const res = await GET(new Request('http://x/api/academy/coach-tools'));
    expect(res.status).toBe(200);
    return res.json() as Promise<{ pace: Array<{ athleteId: string; readiness?: object }>; paused: Array<{ athleteId: string; reasons: string[] }> }>;
  };
  const own = <T extends { athleteId: string }>(rows: T[], id: string) => rows.find((r) => r.athleteId === id);
  const others = <T extends { athleteId: string }>(rows: T[], id: string) => rows.filter((r) => r.athleteId !== id);

  it.each(['pain', 'rhr'])('their own row (%s) is not among the paused and says neither', async (id) => {
    const was = await list(id, false);
    const now = await list(id, true);
    expect(own(was.paused, id)?.reasons).toEqual([id]);
    expect(own(now.paused, id)).toBeUndefined();
    expect(own(now.pace, id)?.readiness).toMatchObject({ pain: false, rhrFlag: false, rhrKnown: false });
    expect(others(now.paused, id)).toEqual(was.paused.filter((r) => r.athleteId !== id));
    expect(others(now.pace, id)).toEqual(was.pace);
  });

  it('a slower pace, which is never held, does not carry it either', async () => {
    sessions.splice(0, sessions.length, ...faster.map((s) => ({ ...s, actualSec: 252 })));
    expect(own((await list('pain', false)).pace, 'pain')?.readiness).toMatchObject({ pain: true, rhrKnown: true });
    expect(own((await list('pain', true)).pace, 'pain')?.readiness).toMatchObject({ pain: false, rhrKnown: false });
  });

  it('what is not theirs alone stays: very tired, a weak feel, and every row of a coach who has none', async () => {
    for (const id of ['tired', 'feel']) expect((await list(id, true)).paused).toEqual((await list(id, false)).paused);
    expect(await list('coach', true)).toEqual(await list('coach', false));
  });
});
