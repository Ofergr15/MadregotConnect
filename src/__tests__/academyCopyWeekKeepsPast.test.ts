import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaceGroupsUnclearError } from '@/lib/plans/pace-group';

/**
 * R3-17: copying a week into the week that is running replaced the days that had already passed, so what the trainee ran
 * was graded against a workout nobody gave them. Those days stay as they were; only today and on are copied.
 */

type W = { dayOfWeek: number; name: string; steps: unknown[] };
const step = { type: 'active', durationType: 'time', durationValue: 2400, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 };
const w = (dayOfWeek: number, name: string): W => ({ dayOfWeek, name, steps: [step] });
// 20.10 is a Tuesday: Sunday and Monday (0, 1) of the week of 18.10 have passed.
const LAST = '2026-10-11', NOW = '2026-10-18', NEXT = '2026-10-25';
let stored: Record<string, { planId: string | null; workouts: W[] } | Error> = {};
let club: W[] | Error = [];
let noClub = false, whoFails = false, unclear = false;
const written: Array<{ athleteId: string; weekStart: string; workouts: W[]; pushDays: number[] }> = [];
const told = vi.fn(async (_o: { days: number }) => {});

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-10-20' }));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'c', isSuperUser: false } }), visibleTraineeIds: async () => null,
}));
vi.mock('@/lib/plans/scope-server', async (orig) => ({
  ...(await orig<object>()),
  noClubWeekIds: async (_s: unknown, ids: string[]) => { if (whoFails) throw new Error('timeout'); return new Set(noClub ? ids : []); },
}));
vi.mock('@/lib/academy/book-server', () => ({
  allAcademyTraineeIds: async () => [],
  loadTraineeWeeks: async (_s: unknown, ids: string[], week: string, o: { orThrow?: boolean } = {}) => Object.fromEntries(ids.map((id) => {
    const got = stored[`${id}|${week}`] ?? { planId: null, workouts: [] };
    if (got instanceof Error) { if (o.orThrow) throw got; return [id, { planId: null, workouts: [] }]; }
    return [id, got];
  })),
  loadTrainees: async (_s: unknown, ids: string[]) => ids.map((id) => ({ id, name: id, isAcademy: true, active: true, bandNumber: 4, bandThresholdSec: null, hasGarmin: true })),
  loadSeniorSeed: async (_s: unknown, _i: string, _w: string, _t: number, o: { orThrow?: boolean; clearPacks?: boolean } = {}) => { if (unclear && o.clearPacks) throw new PaceGroupsUnclearError(); if (club instanceof Error) { if (o.orThrow) throw club; return []; } return club; },
}));
vi.mock('@/lib/academy/coach-tools-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/coach-tools-server')>()),
  loadTestBasis: async (_s: unknown, ids: string[]) => Object.fromEntries(ids.map((id) => [id, { thresholdSec: 247, testDate: '2026-10-01', source: 'test' }])),
  loadDecisions: async () => ({ stored: true, rows: [] }), recordDecision: async () => true, weekCounts: async () => ({}),
  writeWeek: async (_s: unknown, x: (typeof written)[number]) => { written.push(x); return { athleteId: x.athleteId, weekStart: x.weekStart, status: 'saved' }; },
}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: (o: { days: number }) => told(o) }));

const { GET, POST } = await import('@/app/api/academy/copy-week/route');
const send = async (body: unknown) => { const r = await POST(new Request('http://x/api/academy/copy-week', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, json: await r.json() }; };
const copy = (o: Record<string, unknown> = {}) => send({ sourceAthleteId: 'src', sourceWeek: LAST, weeks: 1, recipients: ['r'], mode: 'same', send: true, ...o });
const fromClub = (weekStart = NOW) => send({ fromClub: true, athleteId: 'r', weekStart, send: true });
const names = (i = 0) => written[i].workouts.map((x) => `${x.dayOfWeek}:${x.name}`);

beforeEach(() => {
  written.length = 0; told.mockClear(); noClub = false; whoFails = false; unclear = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  club = [w(0, 'club0'), w(2, 'club2'), w(4, 'club4')];
  stored = {
    [`src|${LAST}`]: { planId: 'p', workouts: [w(0, 'new0'), w(1, 'new1'), w(3, 'new3'), w(5, 'new5')] },
    [`r|${NOW}`]: { planId: 'q', workouts: [w(0, 'old0'), w(2, 'old2'), w(5, 'old5')] },
  };
});

describe('copying into the week that is running', () => {
  it('the days that passed stay, and today and on are replaced', async () => {
    await copy();
    expect(names()).toEqual(['0:old0', '3:new3', '5:new5']);
    expect(written[0].pushDays).toEqual([3, 5]);
    // Told about the days that are new, not about the ones that were kept.
    expect(told).toHaveBeenCalledWith(expect.objectContaining({ days: 2 }));
  });

  it('without a week of their own, the passed days are the club\'s, which is what they had', async () => {
    delete stored[`r|${NOW}`];
    await copy();
    expect(names()).toEqual(['0:club0', '3:new3', '5:new5']);
  });

  it('whoever follows no club week and has none of their own: nothing on the days that passed, or they would be missed ones', async () => {
    delete stored[`r|${NOW}`]; noClub = true;
    await copy();
    expect(names()).toEqual(['3:new3', '5:new5']);
    expect(written[0].pushDays).toEqual([3, 5]);
  });

  it('a week of their own that is empty stays empty on the days that passed, for a club member too', async () => {
    stored[`r|${NOW}`] = { planId: 'q', workouts: [] };
    await copy();
    expect(names()).toEqual(['3:new3', '5:new5']);
  });

  it('it holds for each of them in one copy', async () => {
    stored[`empty|${NOW}`] = { planId: 'e', workouts: [] };
    noClub = true;
    await copy({ recipients: ['r', 'empty', 'none'] });
    expect([0, 1, 2].map(names)).toEqual([['0:old0', '3:new3', '5:new5'], ['3:new3', '5:new5'], ['3:new3', '5:new5']]);
  });

  it('packs that are not clear: whose club week they had is not known, so nothing is written', async () => {
    delete stored[`r|${NOW}`]; unclear = true;
    expect((await copy()).json.results).toEqual([expect.objectContaining({ status: 'failed', stage: 'save', detail: 'pace-groups-unclear' })]);
    expect(written).toEqual([]);
  });

  it('GET says so, by the name the app looks for', async () => {
    const got = await (await GET(new Request(`http://x/api/academy/copy-week?athleteId=src&weekStart=${LAST}`))).json();
    expect(got.keepsPassedDays).toBe(true);
  });

  it('the weeks after it are copied whole', async () => {
    await copy({ weeks: 2 });
    expect(written.map((x) => x.weekStart)).toEqual([NOW, NEXT]);
    expect(names(1)).toEqual(['0:new0', '1:new1', '3:new3', '5:new5']);
  });

  it.each([['their week', () => { stored[`r|${NOW}`] = new Error('timeout'); }], ['the club week', () => { delete stored[`r|${NOW}`]; club = new Error('timeout'); }], ['whether they follow the club', () => { delete stored[`r|${NOW}`]; whoFails = true; }]])(
    'when %s cannot be read, nothing is written and it is a failure', async (_n, breakIt) => {
      breakIt();
      const r = await copy();
      expect(written).toEqual([]);
      expect(r.json.results).toEqual([expect.objectContaining({ athleteId: 'r', weekStart: NOW, status: 'failed', stage: 'save', detail: 'read-failed' })]);
      expect(told).not.toHaveBeenCalled();
    });

  it('a week that is over, or with nothing left to copy, is not written', async () => {
    stored['src|2026-10-04'] = { planId: 'p', workouts: [w(3, 'x')] };
    expect((await copy({ sourceWeek: '2026-10-04' })).json.results[0]).toMatchObject({ status: 'failed', stage: 'save', detail: 'no-days-left' });
    stored[`src|${LAST}`] = { planId: 'p', workouts: [w(0, 'new0')] };
    expect((await copy()).json.results[0]).toMatchObject({ status: 'failed', stage: 'save', detail: 'no-days-left' });
    expect(written).toEqual([]);
  });
});

describe('the whole club week, into the week that is running', () => {
  it('keeps the trainee\'s own passed days', async () => {
    await fromClub();
    expect(names()).toEqual(['0:old0', '2:club2', '4:club4']);
    expect(written[0].pushDays).toEqual([2, 4]);
  });
  it('to whoever follows no club week and has none of their own: only today and on', async () => {
    delete stored[`r|${NOW}`]; noClub = true;
    await fromClub();
    expect(names()).toEqual(['2:club2', '4:club4']);
  });
  it('to a club member who followed it: the passed days stay the club\'s', async () => {
    delete stored[`r|${NOW}`];
    await fromClub();
    expect(names()).toEqual(['0:club0', '2:club2', '4:club4']);
  });
  it('a failed read of their week writes nothing', async () => {
    stored[`r|${NOW}`] = new Error('timeout');
    expect((await fromClub()).json.results[0]).toMatchObject({ status: 'failed', stage: 'save', detail: 'read-failed' });
    expect(written).toEqual([]);
  });
  it('a week that is over is refused', async () => {
    const r = await fromClub(LAST);
    expect([r.status, r.json.error]).toEqual([409, 'no-days-left']);
    expect(written).toEqual([]);
  });
});
