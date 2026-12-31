import { describe, expect, it, vi } from 'vitest';
import { buildMonthStory, recordsOfMonth, type MonthStoryRun } from '@/lib/month-story/model';

/** W2: the runner's own month as data (lib/month-story) and GET /api/month-story. */

const run = (date: string, km: number, over: Partial<MonthStoryRun> = {}): MonthStoryRun => ({ id: `${date}-${km}`, date, distance: km * 1000, duration: km * 300, elevation: null, ...over });
const story = (runs: MonthStoryRun[], over: Partial<Parameters<typeof buildMonthStory>[0]> = {}) =>
  buildMonthStory({ runs, month: '2026-11', today: '2026-12-16', hidden: [], records: [], ...over });

const NOVEMBER = [run('2026-11-01', 10, { elevation: 40.4 }), run('2026-11-02', 5), run('2026-11-02', 3), run('2026-11-03', 21.1), run('2026-11-15', 21.1), run('2026-11-30', 8)];

describe('buildMonthStory (pure)', () => {
  it('the month in numbers', () => {
    const s = story([...NOVEMBER, run('2026-12-01', 99), run('2026-10-31', 12)], { records: [{ label: '10K', seconds: 2400 }], plan: { done: 9, planned: 12 } })!;
    expect(s).toMatchObject({
      month: '2026-11', from: '2026-11-01', through: '2026-11-30', complete: true, hidden: [],
      km: 68.2, runs: 6, activeDays: 5, daysCounted: 30, seconds: 20460, paceSeconds: 300, climbM: 40, streakDays: 3,
      longest: { date: '2026-11-03', km: 21.1, seconds: 6330 }, // the first of two alike
      previous: { month: '2026-10', through: '2026-10-31', km: 12, runs: 1 },
      records: [{ label: '10K', seconds: 2400 }], plan: { done: 9, planned: 12 },
    });
    expect(s.days).toHaveLength(30);
    expect(s.days[1]).toEqual({ date: '2026-11-02', km: 8 });
    expect(s.weeks.map((w) => [w.from, w.to, w.runs])).toEqual([
      ['2026-11-01', '2026-11-07', 4], ['2026-11-08', '2026-11-14', 0], ['2026-11-15', '2026-11-21', 1], ['2026-11-22', '2026-11-28', 0], ['2026-11-29', '2026-11-30', 1],
    ]);
    expect(s.byDay).toEqual([2, 3, 1, 0, 0, 0, 0]);
    expect(s.topDay).toBe(1);
  });

  it('a hidden pace leaves no time anywhere, and the km stay', () => {
    const s = story(NOVEMBER, { hidden: ['pace'], records: [{ label: '10K', seconds: 2400 }] })!;
    expect(s).toMatchObject({ hidden: ['pace'], km: 68.2, seconds: null, paceSeconds: null, longest: { km: 21.1, seconds: null }, records: [{ label: '10K', seconds: null }] });
    expect(JSON.stringify(s)).not.toMatch(/econds":\d/);
  });

  it('records that were not read are not "no records"', () => {
    expect(story(NOVEMBER)!.records).toEqual([]);
    expect(story(NOVEMBER, { records: null })!.records).toBeNull();
  });

  it('a record is of one month: its run\'s, or else the day it was said, the night being the day before\'s', () => {
    const said = (bucket: string, sentAt: string, activityId: string | null = null) => ({ bucket, label: bucket, seconds: 1, activityId, sentAt });
    const sent = [
      said('night', '2026-12-01T03:00:00+00:00'), said('morning', '2026-12-01T06:00:00+00:00'),
      said('late-sync', '2026-12-04T10:00:00+00:00', 'nov'), said('first-night', '2026-12-01T01:00:00+00:00', 'dec'),
      said('october', '2026-11-01T02:00:00+00:00'),
    ];
    const dates = new Map([['nov', '2026-11-30'], ['dec', '2026-12-01']]);
    const of = (month: string) => recordsOfMonth(sent, dates, month).map((r) => r.label).sort();
    expect(of('2026-10')).toEqual(['october']);
    expect(of('2026-11')).toEqual(['late-sync', 'night']);
    expect(of('2026-12')).toEqual(['first-night', 'morning']);
    // Twice in a month: the last one said.
    expect(recordsOfMonth([{ ...said('5K', '2026-11-05T10:00:00+00:00'), seconds: 1300 }, { ...said('5K', '2026-11-20T10:00:00+00:00'), seconds: 1250 }], dates, '2026-11')).toEqual([{ label: '5K', seconds: 1250 }]);
  });

  it('no run = no story', () => {
    expect(story([run('2026-10-31', 10)])).toBeNull();
    expect(story([run('2026-11-10', 0)])).toBeNull();
  });

  it('the biggest month in how many: months in a row before it that are smaller, from their first run on', () => {
    const before = [run('2026-08-05', 90), run('2026-09-05', 20), run('2026-10-05', 30)];
    expect(story([...before, ...NOVEMBER])!.biggestInMonths).toBe(3);
    expect(story(NOVEMBER)!.biggestInMonths).toBe(0);
    expect(story([run('2026-10-05', 300), ...NOVEMBER])!.biggestInMonths).toBe(0);
  });

  it('a month still going: up to today, against the same days, and not the biggest of anything yet', () => {
    const s = story([run('2026-12-03', 50), run('2026-11-10', 10), run('2026-11-20', 10)], { month: '2026-12' })!;
    expect(s).toMatchObject({ through: '2026-12-16', complete: false, daysCounted: 16, biggestInMonths: 0, previous: { through: '2026-11-16', km: 10, runs: 1 }, plan: null, climbM: null });
  });
});

describe('GET /api/month-story', () => {
  it('only the caller, only with the switch, never a youth', async () => {
    vi.resetModules();
    const state = { flag: true, id: 'me' as string | null, youth: { ids: new Set<string>(), failed: false } };
    const load = vi.fn(async () => ({ month: '2026-11' }));
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
    vi.doMock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: state.id, isStaff: true, isSuperUser: true } }) }));
    vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'runner_month_story' && state.flag }));
    vi.doMock('@/lib/youth/world', () => ({ youthAthleteIds: async () => state.youth }));
    vi.doMock('@/lib/coach/runner-month', () => ({ MONTH_RE: /^\d{4}-(0[1-9]|1[0-2])$/ }));
    vi.doMock('@/lib/month-story/server', () => ({ loadMonthStory: load, lastMonth: () => '2026-11' }));
    const { GET } = await import('@/app/api/month-story/route');
    const call = (q = '') => GET(new Request(`https://x.test/api/month-story${q}`));

    state.flag = false;
    expect((await call()).status).toBe(404);
    state.flag = true;
    expect((await call('?month=2026-00')).status).toBe(400);
    expect((await call('?month=2999-01')).status).toBe(400);
    for (const youth of [{ ids: new Set(['me']), failed: false }, { ids: new Set<string>(), failed: true }]) {
      state.youth = youth;
      expect((await call()).status).toBe(404);
    }
    state.youth = { ids: new Set(), failed: false };
    expect(load).not.toHaveBeenCalled();

    // The admin too: somebody else's id in the address changes nothing.
    expect(await (await call('?athleteId=other')).json()).toEqual({ story: { month: '2026-11' } });
    expect(load).toHaveBeenCalledWith(expect.anything(), 'me', '2026-11');
    state.id = null;
    expect((await call()).status).toBe(404);
  });
});

describe('loadMonthStory', () => {
  it('reads one runner, drops the copy of a run, and hides heart rate and calories when what is hidden was not read', async () => {
    vi.resetModules();
    vi.doUnmock('@/lib/month-story/server');
    vi.doUnmock('@/lib/coach/runner-month');
    vi.doMock('@/lib/coach/runner-month', async (orig) => ({ ...(await orig<object>()), computeRunnerMonth: async () => { throw new Error('down'); } }));
    const { createMemoryDb } = await import('./helpers/memory-db');
    let failAthlete = false, failRecords = false;
    const mem = createMemoryDb({
      schema: {
        athletes: ['id', 'default_hidden_fields'], feed_items: ['id', 'activity_id', 'payload'],
        athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'elevation_gain', 'activity_type', 'source'],
        scheduled_notifications: ['id', 'audience_id', 'kind', 'url', 'title_he', 'body_he', 'last_sent_at'],
      },
      fail: (q) => (q.table === 'feed_items' || (failRecords && q.table === 'scheduled_notifications') || (failAthlete && q.table === 'athlete_activities') ? { code: '57014', message: 'down' } : null),
    });
    const row = (id: string, athlete: string, start: string, over = {}) => ({ id, athlete_id: athlete, start_time: start, distance: 10000, duration: 3000, elevation_gain: null, activity_type: 'running', source: 'garmin', ...over });
    mem.tables.athletes.push({ id: 'me', default_hidden_fields: [] });
    mem.tables.athlete_activities.push(
      row('1', 'me', '2026-11-10T06:00:00Z'), row('2', 'me', '2026-11-10T06:00:10Z', { source: 'strava' }),
      row('3', 'other', '2026-11-11T06:00:00Z'), row('4', 'me', '2026-11-12T06:00:00Z', { activity_type: 'cycling' }),
      row('5', 'me', '2026-11-30T23:30:00Z'),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { loadMonthStory } = await import('@/lib/month-story/server');
    const s = await loadMonthStory(mem.client as never, 'me', '2026-11', new Date('2026-12-16T10:00:00Z'));
    expect(s).toMatchObject({ km: 20, runs: 2, seconds: 6000, plan: null });
    expect([...s!.hidden].sort()).toEqual(['calories', 'heart_rate']); // pace is no longer part of the fail-closed set
    expect(s!.records).toEqual([]);
    // As the alert writes them: the time is in the title, how much faster in the body.
    const { newRecordCopy } = await import('@/lib/notifications/copy');
    const { newRecordUrl } = await import('@/lib/prs/new-record-alert');
    const me = '00000000-0000-4000-8000-0000000000aa', first = '00000000-0000-4000-8000-000000000001';
    const said = (bucket: string, time: string, at: string, activityId: string) => {
      const c = newRecordCopy('he', { distancesHe: [bucket], distancesEn: [bucket], time, gainSec: 65 });
      mem.tables.scheduled_notifications.push({ id: `n-${bucket}`, audience_id: 'me', kind: 'record', url: newRecordUrl(me, { bucket, activityId }), title_he: c.title, body_he: c.body, last_sent_at: at });
    };
    // Ten past midnight on the 1st, told of while it was still October in UTC.
    mem.tables.athlete_activities.push(row(first, 'me', '2026-11-01T00:10:00Z'));
    said('10k', '45:30', '2026-10-31T22:50:00+00:00', first);
    // Of October, and its run is not known.
    said('5k', '20:00', '2026-10-31T21:00:00+00:00', '00000000-0000-4000-8000-000000000002');
    mem.tables.feed_items.length = 0;
    const withRecord = await loadMonthStory(mem.client as never, 'me', '2026-11', new Date('2026-12-16T10:00:00Z'));
    expect(withRecord!.records!.map((r) => r.label)).toEqual(['10 ק״מ']);
    failRecords = true;
    expect((await loadMonthStory(mem.client as never, 'me', '2026-11', new Date('2026-12-16T10:00:00Z')))!.records).toBeNull();
    failAthlete = true;
    await expect(loadMonthStory(mem.client as never, 'me', '2026-11', new Date('2026-12-16T10:00:00Z'))).rejects.toBeTruthy();
  });
});
