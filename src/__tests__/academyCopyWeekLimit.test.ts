import { beforeEach, describe, expect, it, vi } from 'vitest';

/** POST /api/academy/copy-week to more people than one copy takes: whoever is left out is named, never dropped. */

const written: string[] = [];
let noWatch: (id: string) => boolean = () => false;
const alerted = vi.hoisted(() => vi.fn(async (_p: { about: string; failed: number; total: number }) => {}));
vi.mock('@/lib/academy/watch-failed-alert', () => ({ alertAcademyWatchFailed: alerted }));
/** The loader whose read fails: like the real ones, it says so only to a caller that asked with `orThrow`. */
let down = '';
const read = <T,>(what: string, opts: { orThrow?: boolean } | undefined, value: T, none: T): T => {
  if (down !== what) return value;
  if (opts?.orThrow) throw new Error('timeout');
  return none;
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-10-20' }));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireTraineeAccess: async (_r: Request, id: string) => (id === 'unread'
    ? { denied: new Response('{}', { status: 503 }), caller: {} } : id === 'stranger'
    ? { denied: new Response('no', { status: 403 }), caller: {} } : { denied: null, caller: { athleteId: 'c' } }),
  visibleTraineeIds: async () => null,
}));
vi.mock('@/lib/academy/book-server', () => ({
  allAcademyTraineeIds: async () => [], loadSeniorSeed: async () => [],
  loadTraineeWeeks: async (_s: unknown, _i: string[], _w: string, o?: { orThrow?: boolean }) => read<Record<string, unknown>>('weeks', o, { src: { workouts: [{ dayOfWeek: 2, name: 'Easy', steps: [{ type: 'active', durationType: 'time', durationValue: 2400, targetType: 'no_target' }] }] } }, {}),
  loadTrainees: async (_s: unknown, ids: string[], o?: { orThrow?: boolean }) => read<unknown[]>('trainees', o, ids.map((id) => ({ id, name: `Name ${id}`, isAcademy: id !== 'left', active: id !== 'paused', bandNumber: null, bandThresholdSec: null, hasGarmin: true })), []),
}));
vi.mock('@/lib/academy/coach-tools-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/coach-tools-server')>()),
  loadTestBasis: async (_s: unknown, _i: string[], o?: { orThrow?: boolean }) => read('basis', o, {}, {}),
  loadDecisions: async (_s: unknown, _i: string[], o?: { orThrow?: boolean }) => read('decisions', o, { stored: true, rows: [] }, { stored: false, rows: [] }), recordDecision: async () => {},
  weekAlreadyThere: async () => null,
  writeWeek: async (_s: unknown, w: { athleteId: string; weekStart: string }, o?: { onWatchFailed?: () => void }) => {
    written.push(w.athleteId);
    if (noWatch(w.athleteId)) { o?.onWatchFailed?.(); return { athleteId: w.athleteId, weekStart: w.weekStart, status: 'failed', stage: 'push' }; }
    return { athleteId: w.athleteId, weekStart: w.weekStart, status: 'sent' }; },
}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async () => {} }));

const { POST } = await import('@/app/api/academy/copy-week/route');
const people = (n: number) => Array.from({ length: n }, (_, i) => `t${i + 1}`);
const copy = (recipients: string[], weeks = 1) => POST(new Request('http://x/api/academy/copy-week', {
  method: 'POST', body: JSON.stringify({ sourceAthleteId: 'src', sourceWeek: '2026-10-18', weeks, recipients, mode: 'same', send: true }),
}));

beforeEach(() => { written.length = 0; down = ''; noWatch = () => false; alerted.mockClear(); });

describe('copying a week to many', () => {
  it('30 get it; the 31st and 32nd come back by name as not saved, a row for each week', async () => {
    const res = await copy(people(32), 2);
    expect(res.status).toBe(200);
    const { results } = await res.json() as { results: Array<{ athleteId: string; name: string; status: string; stage?: string; reason?: string }> };
    expect(new Set(written)).toEqual(new Set(people(30)));
    expect(results).toHaveLength(64);
    const left = results.filter((r) => r.status === 'failed');
    expect(left.map((r) => r.name)).toEqual(['Name t31', 'Name t31', 'Name t32', 'Name t32']);
    for (const r of left) expect(r).toMatchObject({ stage: 'save', reason: 'too-many' });
  });

  it('whoever is not an active trainee is named as not saved; the others get it', async () => {
    const { results } = await (await copy(['t1', 'left', 'paused'])).json() as { results: Array<Record<string, unknown>> };
    expect(written).toEqual(['t1']);
    expect(results.filter((r) => r.status === 'failed')).toEqual(['left', 'paused'].map((id) => expect.objectContaining({ athleteId: id, name: `Name ${id}`, stage: 'save', reason: 'not-active' })));
  });

  it('no watch takes it: one alert for the whole copy, with how many of how many', async () => {
    noWatch = () => true;
    await copy(people(30), 2);
    expect(alerted.mock.calls).toEqual([[{ about: '2026-10-18', failed: 60, total: 60 }]]);
    alerted.mockClear();
    noWatch = (id) => id === 't3';
    await copy(people(32));
    expect(alerted.mock.calls).toEqual([[{ about: '2026-10-18', failed: 1, total: 30 }]]);
  });

  it('exactly 30: nobody is left out', async () => {
    const { results } = await (await copy(people(30))).json() as { results: Array<{ status: string }> };
    expect(results.every((r) => r.status === 'sent')).toBe(true);
    expect(results).toHaveLength(30);
  });

  it('somebody else\'s trainee past the 30th is refused like any other, and nothing is written', async () => {
    const res = await copy([...people(30), 'stranger']);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ recipients: ['stranger'] });
    expect(written).toEqual([]);
  });

  it('whose trainee somebody is was not read: 503, not "not yours", and nothing is written', async () => {
    expect((await copy(['t1', 'unread', 'stranger'])).status).toBe(503);
    expect(written).toEqual([]);
  });

  it.each(['trainees', 'basis', 'decisions', 'weeks'])('a failed read of %s is an error, and nothing is written', async (what) => {
    down = what;
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await copy(people(2))).status).toBe(500);
    expect(written).toEqual([]);
  });

  it('more than 300 is refused before anything is written', async () => {
    expect((await copy(people(301))).status).toBe(400);
    expect(written).toEqual([]);
  });
});
