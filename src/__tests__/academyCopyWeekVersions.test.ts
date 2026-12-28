import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { weekVersionOf } from '@/lib/plan-builder/week-version';

/**
 * Copying a week over one that somebody else changed since the coach's screen read it: POST /api/academy/copy-week,
 * `weekVersions` (a trainee's week to others) and `weekVersion` (the club's week to one trainee). The names are the app's.
 */

const w = (dayOfWeek: number, name: string, metres = 5000) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: metres, targetType: 'no_target' }] }) as unknown as ParsedWorkout;
// 20.10 is a Tuesday: Sunday and Monday of the week of 18.10 have passed.
const LAST = '2026-10-11', NOW = '2026-10-18', NEXT = '2026-10-25';
let stored: Record<string, ParsedWorkout[] | Error> = {};
let rowsFail = false;
const written: Array<{ athleteId: string; weekStart: string; workouts: ParsedWorkout[] }> = [];
const told = vi.fn(async (_o: { athleteId: string }) => {}), decided = vi.fn(async () => true);
const club = [w(2, 'club2'), w(4, 'club4')];

type Query = { select: () => Query; eq: () => Query; in: () => Query; order: () => Query; range: () => Promise<unknown> };
const query: Query = { select: () => query, eq: () => query, in: () => query, order: () => query, range: async () => (rowsFail ? { data: null, error: { code: '57014', message: 'timeout' } } : {
  data: Object.entries(stored).flatMap(([k, v]) => { const [athlete_id, week_start_date] = k.split('|'); return v instanceof Error ? [] : [{ athlete_id, week_start_date, parsed_workouts: { workouts: v }, created_at: '2026-10-01' }]; }), error: null,
}) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => query }) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-10-20' }));
vi.mock('@/lib/academy/pairing-server', () => ({ requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'c' } }), visibleTraineeIds: async () => new Set(['a', 'b']) }));
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), noClubWeekIds: async (_s: unknown, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/academy/book-server', () => ({
  allAcademyTraineeIds: async () => [],
  loadTraineeWeeks: async (_s: unknown, ids: string[], week: string, o: { orThrow?: boolean } = {}) => Object.fromEntries(ids.map((id) => {
    const got = stored[`${id}|${week}`];
    if (got instanceof Error) { if (o.orThrow) throw got; return [id, { planId: null, workouts: [] }]; }
    return [id, got ? { planId: 'p', workouts: got } : { planId: null, workouts: [] }];
  })),
  loadTrainees: async (_s: unknown, ids: string[]) => ids.map((id) => ({ id, name: id, isAcademy: true, active: true, bandNumber: 4, bandThresholdSec: null, hasGarmin: true })),
  loadSeniorSeed: async () => club,
}));
vi.mock('@/lib/academy/coach-tools-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/coach-tools-server')>()),
  loadTestBasis: async () => ({}), loadDecisions: async () => ({ stored: true, rows: [] }), recordDecision: () => decided(),
  writeWeek: async (_s: unknown, x: (typeof written)[number]) => { written.push(x); return { athleteId: x.athleteId, weekStart: x.weekStart, status: 'saved' }; },
}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: (o: { athleteId: string }) => told(o) }));

const { GET, POST } = await import('@/app/api/academy/copy-week/route');
const get = async () => { const r = await GET(new Request(`http://x/api/academy/copy-week?athleteId=src&weekStart=${LAST}`)); return { status: r.status, json: await r.json() }; };
const send = async (body: unknown) => { const r = await POST(new Request('http://x/api/academy/copy-week', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, json: await r.json() }; };
const copy = (over: object = {}) => send({ sourceAthleteId: 'src', sourceWeek: LAST, weeks: 2, recipients: ['a', 'b'], mode: 'same', send: true, ...over });
/** `weekVersions` as the app sends them: each candidate's, unchanged. */
const seen = async () => Object.fromEntries(((await get()).json.candidates as Array<{ id: string; weekVersions: Record<string, string> }>).map((c) => [c.id, c.weekVersions]));
/** By trainee and week: the trainees are written side by side. */
const wrote = () => written.map((x) => `${x.athleteId}|${x.weekStart}`).sort();

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  written.length = 0; told.mockClear(); decided.mockClear(); rowsFail = false;
  stored = { [`src|${LAST}`]: [w(3, 'new3'), w(5, 'new5')], [`a|${NOW}`]: [w(1, 'old1'), w(3, 'old3')], [`a|${NEXT}`]: [w(3, 'old3')] };
});

describe('a trainee\'s week to others', () => {
  it('GET gives the version of each of the four weeks, \'\' for none, and what it gave passes', async () => {
    const v = await seen();
    expect(Object.keys(v.a)).toHaveLength(4);
    expect(v.a[NOW]).toBe(weekVersionOf(stored[`a|${NOW}`] as ParsedWorkout[]));
    expect(v.b[NOW]).toBe('');
    expect((await copy({ weekVersions: v })).status).toBe(200);
    expect(wrote()).toEqual([`a|${NOW}`, `a|${NEXT}`, `b|${NOW}`, `b|${NEXT}`]);
  });

  it('the same name with other steps: that week is not written and its row says which day; the others go on', async () => {
    const weekVersions = await seen();
    stored[`a|${NOW}`] = [w(1, 'old1'), w(3, 'old3', 9000)];
    const r = await copy({ weekVersions });
    expect(r.status).toBe(200);
    expect(wrote()).toEqual([`a|${NEXT}`, `b|${NOW}`, `b|${NEXT}`]);
    // Told about the week they got, and not that their watch failed.
    expect(told).toHaveBeenCalledWith(expect.objectContaining({ athleteId: 'a', days: 2, failedWatch: false }));
    expect(r.json.results[0]).toMatchObject({ athleteId: 'a', name: 'a', weekStart: NOW, status: 'failed', stage: 'save', code: 'week_changed', days: [3] });
    expect(r.json.results.slice(1).every((x: { code?: string }) => x.code === undefined)).toBe(true);
  });

  it('a week that was not there, and a day the copy has nothing for, count too', async () => {
    const weekVersions = await seen();
    stored[`b|${NOW}`] = [w(4, 'hers')];
    expect((await copy({ weekVersions })).json.results[2]).toMatchObject({ athleteId: 'b', code: 'week_changed', days: [4] });
  });

  it('a day that has passed stays anyway: a change there stops nothing', async () => {
    const weekVersions = await seen();
    stored[`a|${NOW}`] = [w(1, 'changed'), w(3, 'old3')];
    expect((await copy({ weekVersions })).status).toBe(200);
    expect(written.find((x) => x.athleteId === 'a' && x.weekStart === NOW)?.workouts.map((x) => x.name)).toEqual(['changed', 'new3', 'new5']);
  });

  it('when it is all of them: 409 with the rows, and nobody is told', async () => {
    const weekVersions = await seen();
    stored[`a|${NEXT}`] = [];
    const r = await copy({ sourceWeek: NOW, sourceAthleteId: 'a', recipients: ['a'], weeks: 1, weekVersions });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'week_changed', results: [{ athleteId: 'a', weekStart: NEXT, code: 'week_changed', days: [3] }] });
    expect(written).toEqual([]);
    expect(told).not.toHaveBeenCalled();
    expect(decided).not.toHaveBeenCalled();
  });

  it('without versions it is as it was: the week is replaced', async () => {
    stored[`a|${NOW}`] = [w(3, 'anything')];
    expect((await copy()).status).toBe(200);
    expect((await copy({ weekVersions: { b: {} } })).status).toBe(200);
    expect(written).toHaveLength(8);
  });

  it('a week that cannot be read is never "unchanged": it is not written', async () => {
    const weekVersions = await seen();
    stored[`b|${NEXT}`] = new Error('timeout');
    expect((await copy({ weekVersions })).json.results[3]).toMatchObject({ athleteId: 'b', weekStart: NEXT, status: 'failed', stage: 'save', detail: 'read-failed' });
    expect(wrote()).not.toContain(`b|${NEXT}`);
  });

  it('GET with the weeks not read is an error, not four empty weeks', async () => {
    rowsFail = true;
    expect((await get()).status).toBe(500);
  });

  it.each([['a text', 'x'], ['a list', []], ['null', null], ['a trainee without weeks', { a: 'x' }], ['a number', { a: { [NOW]: 1 } }]])('%s is refused, and nothing is written', async (_n, weekVersions) => {
    expect((await copy({ weekVersions })).status).toBe(400);
    expect(written).toEqual([]);
  });
});

describe('the club\'s week to one trainee', () => {
  const fromClub = (over: object = {}) => send({ fromClub: true, athleteId: 'a', weekStart: NOW, send: true, ...over });

  it('as the coach saw it: written', async () => {
    expect((await fromClub({ weekVersion: weekVersionOf(stored[`a|${NOW}`] as ParsedWorkout[]) })).status).toBe(200);
    expect(written[0].workouts.map((x) => x.name)).toEqual(['old1', 'club2', 'club4']);
  });
  it('changed since: 409 with the days and the version now, which then passes', async () => {
    const r = await fromClub({ weekVersion: '' });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'week_changed', days: [3], weekVersion: weekVersionOf(stored[`a|${NOW}`] as ParsedWorkout[]) });
    expect(written).toEqual([]);
    expect((await fromClub({ weekVersion: r.json.weekVersion })).status).toBe(200);
  });
  it('without it: written, as before; of the wrong kind: 400', async () => {
    expect((await fromClub()).status).toBe(200);
    expect((await fromClub({ weekVersion: 7 })).status).toBe(400);
    expect(written).toHaveLength(1);
  });
});
