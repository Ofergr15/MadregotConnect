import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkoutStep } from '@/lib/ai/types';
import { fitClubWorkout, type ClubFitInput } from '@/lib/academy/club-fit';
import { BAND_PACE_NOTE } from '@/lib/academy/day-send';

/** Item 144: a club workout in a pack's paces, fitted to one trainee before it is added (switch `book_club_to_trainee`, off). */

const steps: WorkoutStep[] = [
  { order: 1, type: 'warmup', durationType: 'distance', durationValue: 3000, targetType: 'no_target' },
  { order: 2, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'no_target', repeatCount: 5, repeatSteps: [
    { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 200, targetPaceMaxPerKm: 204, group2Pace: { min: 206, max: 210 }, group3Pace: { min: 220, max: 226 }, notes: '3:20 (3:26) ((3:40)) חזק' },
    { order: 2, type: 'rest', durationType: 'time', durationValue: 120, targetType: 'no_target', notes: 'הליכה' },
  ] },
];
const input = (over: Partial<ClubFitInput> = {}): ClubFitInput => ({
  workout: { name: '5 × 1 ק״מ', notes: null, steps }, lane: 1, referenceSec: 203,
  trainee: { isAcademy: true, active: true, bandThresholdSec: null }, threshold: { sec: 270, source: 'test' }, adjust: {}, dayOfWeek: 2, ...over,
});

describe('fitClubWorkout', () => {
  it('the paces are the trainee’s, and no number of any pack is in the answer', () => {
    const before = JSON.stringify(steps);
    const fit = fitClubWorkout(input());
    if (!fit.fits) throw new Error(fit.reason);
    const rep = fit.preview.steps[1].repeatSteps![0];
    expect(Math.abs(rep.targetPaceMinPerKm! - (200 * 270) / 203)).toBeLessThanOrEqual(1);
    expect(Math.abs(rep.targetPaceMaxPerKm! - (204 * 270) / 203)).toBeLessThanOrEqual(1);
    expect(JSON.stringify(fit)).not.toMatch(/group[23]Pace|\d:\d{2}/);
    expect(fit.workout.steps[1].repeatSteps![0].intensity).toBeTruthy();
    expect(JSON.stringify(steps), 'the book’s own copy').toBe(before);
  });

  it('nothing to go by: a reason, and no pace', () => {
    expect(fitClubWorkout(input({ threshold: null }))).toEqual({ fits: false, reason: 'no-threshold' });
    expect(fitClubWorkout(input({ referenceSec: null }))).toEqual({ fits: false, reason: 'pace-groups-unclear' });
    expect(fitClubWorkout(input({ trainee: null }))).toEqual({ fits: false, reason: 'not-academy' });
    expect(fitClubWorkout(input({ trainee: { isAcademy: true, active: false } }))).toEqual({ fits: false, reason: 'not-academy' });
    expect(fitClubWorkout(input({ trainee: { isAcademy: false, active: true } }))).toEqual({ fits: false, reason: 'not-academy' });
  });

  it('says what the paces go by', () => {
    const of = (over: Partial<ClubFitInput>) => { const f = fitClubWorkout(input(over)); return f.fits ? [f.paceBasis, f.thresholdSec, f.preview.description ?? null] : f.reason; };
    expect(of({ threshold: { sec: 280, source: 'coach' } })).toEqual(['coach', 280, null]);
    expect(of({ threshold: null, trainee: { isAcademy: true, active: true, bandThresholdSec: 300 } })).toEqual(['band', 300, BAND_PACE_NOTE]);
  });
  it('the workout that is saved says it too, over the note it had', () => {
    const notes = (over: Partial<ClubFitInput>) => { const f = fitClubWorkout(input(over)); return f.fits ? f.workout.notes ?? null : f.reason; };
    const own = notes({ threshold: { sec: 280, source: 'coach' } });
    expect(own ?? '').not.toContain(BAND_PACE_NOTE);
    expect(notes({ threshold: null, trainee: { isAcademy: true, active: true, bandThresholdSec: 300 } })).toBe(own ? `${BAND_PACE_NOTE}\n${own}` : BAND_PACE_NOTE);
  });
});

const access = vi.fn();
const state = { on: true, fail: '' as '' | 'trainees' | 'thresholds' | 'packs' | 'adjusts', refs: { 1: 203, 2: 209, 3: 223 } as Record<number, number> | null };
const asked: string[] = [];
const read = async <T>(what: typeof state.fail, value: T): Promise<T> => { if (state.fail === what) throw { code: '57014' }; return value; };
vi.mock('@/lib/academy/pairing-server', () => ({ requireTraineeAccess: (_r: Request, id: string) => access(id) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => { throw new Error('no other read, and no write'); } }) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (key: string) => { asked.push(key); return state.on; } }));
vi.mock('@/lib/academy/book-server', () => ({
  loadTrainees: (_d: unknown, ids: string[]) => read('trainees', ids.map((id) => ({ id, name: 'A', isAcademy: true, active: true, bandThresholdSec: null }))),
  loadThresholdSources: (_d: unknown, ids: string[]) => read('thresholds', Object.fromEntries(ids.map((id) => [id, id === 'untested' ? null : { sec: 270, source: 'test' }]))),
  loadPackReferences: () => read('packs', state.refs),
}));
vi.mock('@/lib/academy/coach-tools-server', () => ({ loadPaceAdjusts: () => read('adjusts', {}) }));
const { POST } = await import('@/app/api/academy/day-plan/club-fit/route');

const ask = async (over: Record<string, unknown> = {}, workout: Record<string, unknown> = {}) => {
  const res = await POST(new Request('http://x/api/academy/day-plan/club-fit', {
    method: 'POST', body: JSON.stringify({ athleteId: 'a', date: '2026-12-29', workout: { name: 'x', steps, paceLane: 2, ...workout }, ...over }),
  }));
  return { status: res.status, body: await res.json() };
};

describe('POST /api/academy/day-plan/club-fit', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(state, { on: true, fail: '', refs: { 1: 203, 2: 209, 3: 223 } });
    asked.length = 0;
    access.mockImplementation(async () => ({ denied: null, caller: { athleteId: 'coach' } }));
  });

  it('answers with the workout and its preview, and writes nothing', async () => {
    const r = await ask();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ fits: true, lane: 2, thresholdSec: 270, paceBasis: 'test', workout: { name: 'x' }, preview: { dayOfWeek: 2 } });
    expect(asked).toEqual(['book_club_to_trainee']);
  });

  it('off = 404; somebody else’s trainee is refused before the switch is asked', async () => {
    state.on = false;
    expect(await ask()).toMatchObject({ status: 404, body: { code: 'not_found' } });
    asked.length = 0;
    access.mockImplementation(async () => ({ denied: Response.json({ error: 'no' }, { status: 403 }), caller: { athleteId: 'coach' } }));
    expect((await ask()).status).toBe(403);
    expect(asked).toEqual([]);
  });

  it('no threshold, or packs that are not clear: closed with the reason', async () => {
    expect((await ask({ athleteId: 'untested' })).body).toEqual({ fits: false, reason: 'no-threshold' });
    state.refs = null;
    expect((await ask()).body).toEqual({ fits: false, reason: 'pace-groups-unclear' });
  });

  it.each(['trainees', 'thresholds', 'packs', 'adjusts'] as const)('%s not read: 500 and no pace', async (what) => {
    state.fail = what;
    expect(await ask()).toEqual({ status: 500, body: { error: 'Failed to fit the workout', code: 'unread' } });
  });

  it('a wrong request is refused with a code', async () => {
    for (const paceLane of [undefined, 0, 4, '1']) expect(await ask({}, { paceLane })).toMatchObject({ status: 400, body: { code: 'bad-pace-lane' } });
    for (const s of [undefined, [], [{ type: 'active' }]]) expect(await ask({}, { steps: s })).toMatchObject({ status: 400, body: { code: 'bad-steps' } });
    expect(await ask({}, { notes: 5 })).toMatchObject({ status: 400, body: { code: 'bad_request' } });
    expect(await ask({ date: '2026-02-31' })).toMatchObject({ status: 400, body: { code: 'bad_request' } });
    expect(await ask({}, { name: ' ' })).toMatchObject({ status: 400, body: { code: 'bad_request' } });
  });
});
