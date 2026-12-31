// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { buildLast7Report, withWellness } from '@/lib/reports/last-7-days';
import { availableNumbers, initialStoryState } from '@/lib/reports/week-story';
import { availableMetrics } from '@/lib/reports/week-share';
import { maskShareItem, maskWeekReport, maskWeekStory, realPoints, sharePictureRoute, shareHiddenSet, yearSlideShareable } from '@/lib/share/mask';
import { readShareHidden, readYearShareHidden } from '@/lib/share/mask-server';
import { secondaryStats } from '@/lib/feed/share-image';
import { WORKOUT_CARD_TEXT } from '@/lib/share/card-text';
import { haversineM } from '@/lib/privacy/route-ends';
import type { BirthdayStory } from '@/lib/birthday-year/server';
import type { WeekStory as WeekStoryData } from '@/lib/week-story/server';
import type { FeedItem } from '@/lib/feed/project';

/** What a shared picture leaves out (lib/share/mask.ts), and that each share really goes through it. */

const api = vi.hoisted(() => ({ data: {} as Record<string, unknown>, asked: [] as string[], error: undefined as unknown, viewing: false, readOnly: 0, answer: undefined as undefined | (() => Promise<unknown>) }));
// Monday weeks here, as with the switch off; the club's Sunday week is in weekSundayWeb.test.tsx.
vi.mock('@/lib/week-choice-client', async (orig) => ({ ...(await orig<object>()), useWeekPlan: () => false }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  // The answer to one request, as the server gives it at that moment; nothing set = still on its way.
  prefetchApi: (key: string) => {
    api.asked.push(key);
    const hit = Object.keys(api.data).find((k) => key.startsWith(k));
    if (api.answer) return api.answer();
    return api.error ? Promise.reject(api.error) : hit ? Promise.resolve(api.data[hit]) : new Promise(() => {});
  },
  useApi: (key: string | null) => {
    if (key) api.asked.push(key);
    const hit = key ? Object.keys(api.data).find((k) => key.startsWith(k)) : undefined;
    return { data: hit ? api.data[hit] : undefined, error: api.error, isLoading: false, mutate: async () => {} };
  },
}));
vi.mock('@/lib/stories/client', () => ({ useStoryAccess: () => ({ allowed: true, tester: false, preview: false }), showTesterBar: () => false }));
vi.mock('@/lib/use-evening-release', () => ({ useEveningRelease: () => true }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'me' }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => api.viewing, announceReadOnly: () => { api.readOnly++; }, isViewingPerson: () => api.viewing }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/' }));
const packRun = vi.hoisted(() => ({ item: null as unknown }));
vi.mock('@/lib/feed-client', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchFeedItemByActivity: async () => ({ item: packRun.item }) }));
vi.mock('@/lib/features/use-feature', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useFeature: () => false, useFeatureKnown: () => false }));
const full = vi.hoisted(() => ({ item: null as unknown }));
vi.mock('@/lib/share/full-route', () => ({ useFullRoute: (item: unknown) => full.item ?? item }));
const editor = vi.hoisted(() => ({ week: [] as unknown[], run: [] as unknown[] }));
vi.mock('@/components/share/WeekShareEditor', () => ({ WeekShareEditor: (p: unknown) => { editor.week.push(p); return <p>week editor</p>; } }));
vi.mock('@/components/share/WorkoutShareEditor', () => ({ WorkoutShareEditor: (p: unknown) => { editor.run.push(p); return <p>run editor</p>; } }));
const sent = vi.hoisted(() => ({ pictures: [] as Array<{ text: string; path: string | null }> }));
vi.mock('@/components/birthday/capture', () => ({
  EXPORT_W: 1080, EXPORT_H: 1920,
  captureSlide: async (n: HTMLElement) => { sent.pictures.push({ text: n.textContent ?? '', path: n.querySelector('.broute path')?.getAttribute('d') ?? null }); return new Blob(); },
  captureCard: async () => new Blob(), shareImages: async () => 'shared',
}));

const wrap = (node: React.ReactNode) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>;
beforeEach(() => { api.data = {}; api.asked = []; api.error = undefined; api.viewing = false; api.readOnly = 0; api.answer = undefined; full.item = null; editor.week = []; editor.run = []; sent.pictures = []; });
afterEach(cleanup);

// 21 points, 100 m apart, straight north: 2 km.
const track = Array.from({ length: 21 }, (_, i) => ({ lat: 32 + (i * 100) / 111_195, lng: 34.8 }));
const report = withWellness(buildLast7Report([
  { id: 'a', activity_type: 'running', start_time: '2026-12-20T06:00:00Z', distance: 10_000, duration: 3000, calories: 600, elevation_gain: 50 },
], '2026-12-24'), [{ date: '2026-12-20', sleep_seconds: 25_200, resting_hr: 48 }]);

describe('which stats are hidden', () => {
  it('a list is read as it is; no list hides everything', () => {
    // Pace can no longer be hidden (owner decision 31.12.2026): a stored 'pace' is dropped.
    expect([...shareHiddenSet(['pace', 'nonsense'])]).toEqual([]);
    expect([...shareHiddenSet(['pace', 'calories'])]).toEqual(['calories']);
    expect(shareHiddenSet([]).size).toBe(0);
    expect([...shareHiddenSet(undefined)].sort()).toEqual(['calories', 'heart_rate']);
  });

  const db = (own: unknown, items: unknown) => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'gte', 'lt', 'not']) q[m] = () => q;
      q.maybeSingle = async () => own;
      q.limit = async () => items;
      return t === 'athletes' || t === 'feed_items' ? q : null;
    },
  }) as never;
  const span = { from: '2026-12-18', to: '2026-12-24' };

  it('the default list, and what was hidden on a run of those days', async () => {
    const own = { data: { default_hidden_fields: ['calories'] }, error: null };
    expect(await readShareHidden(db(own, null), 'me')).toEqual(['calories']);
    const items = { data: [{ payload: { hiddenFields: ['pace', 'heart_rate'] } }, { payload: {} }], error: null };
    expect((await readShareHidden(db(own, items), 'me', span)).sort()).toEqual(['calories', 'heart_rate']);
  });

  it('a read that failed, was cut short or found nobody hides everything', async () => {
    const own = { data: { default_hidden_fields: [] }, error: null };
    const all = ['calories', 'heart_rate'];
    expect((await readShareHidden(db({ data: null, error: { code: '500' } }, null), 'me')).sort()).toEqual(all);
    expect((await readShareHidden(db({ data: null, error: null }, null), 'me')).sort()).toEqual(all);
    expect((await readShareHidden(db(own, { data: null, error: { code: '500' } }), 'me', span)).sort()).toEqual(all);
    expect((await readShareHidden(db(own, { data: Array(1000).fill({ payload: {} }), error: null }), 'me', span)).sort()).toEqual(all);
    expect((await readShareHidden({} as never, 'me')).sort()).toEqual(all);
  });
});

describe('the week card', () => {
  it('a hidden stat is not offered; a stored pace is ignored, so the time and pace stay', () => {
    const r = maskWeekReport(report, shareHiddenSet(['pace', 'calories', 'heart_rate']));
    expect(availableNumbers(r)).toEqual(expect.arrayContaining(['km', 'runs', 'time', 'pace', 'elev', 'sleep']));
    expect(availableNumbers(r)).not.toEqual(expect.arrayContaining(['cal']));
    expect(availableNumbers(r)).not.toContain('rhr');
    expect(availableMetrics(r).map((m) => m.key)).toEqual(expect.arrayContaining(['km', 'runs', 'elev', 'sleep']));
    expect(r.days.every((d) => d.calories === 0)).toBe(true);
    expect(r.days.some((d) => d.seconds > 0)).toBe(true);
    expect(r.seconds).toBe(3000);
    expect(r.km).toBe(10);
  });

  it('nothing hidden leaves the report alone', () => {
    expect(maskWeekReport(report, shareHiddenSet([]))).toBe(report);
  });

  it('sleep and the resting pulse are offered and never on by themselves', () => {
    expect(availableNumbers(report)).toEqual(expect.arrayContaining(['sleep', 'rhr']));
    const s = initialStoryState(report, 'he');
    expect(Object.values(s.picks).flat().filter((k) => k === 'sleep' || k === 'rhr')).toEqual([]);
    expect(s.sleepStrip).toBe(false);
    expect(s.look).not.toBe('body');
  });

  it('the sheet waits for the list, then hands the editor the masked week', async () => {
    const { ShareSheet } = await import('@/components/ShareSheet');
    const closed = vi.fn();
    const node = <ShareSheet subject={{ kind: 'week', report, previous: report }} onClose={closed} />;
    const first = render(wrap(node));
    await act(async () => {});
    expect(api.asked).toHaveLength(1);
    expect(editor.week).toEqual([]);
    // Something is on screen meanwhile, and it can be closed.
    expect(first.getByRole('dialog').textContent).toContain((he as unknown as { shareSheet: Record<string, string> }).shareSheet.checkingHidden);
    expect(closed).not.toHaveBeenCalled();
    fireEvent.click(first.getByLabelText((he as unknown as { common: Record<string, string> }).common.close));
    expect(closed).toHaveBeenCalledTimes(1);
    first.unmount();
    api.data = { '/api/week-story?mode=share&from=2026-12-18&to=2026-12-24': { hidden: ['pace', 'calories'] } };
    render(wrap(<ShareSheet subject={{ kind: 'week', report, previous: report }} onClose={() => {}} />));
    await waitFor(() => expect(editor.week.length).toBeGreaterThan(0));
    expect(editor.week.at(-1)).toMatchObject({ report: { km: 10, seconds: 3000, calories: 0 }, note: null });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('a list that was not read hides everything', async () => {
    const { ShareSheet } = await import('@/components/ShareSheet');
    api.error = new Error('500');
    render(wrap(<ShareSheet subject={{ kind: 'week', report }} onClose={() => {}} />));
    await waitFor(() => expect(editor.week.length).toBeGreaterThan(0));
    expect(editor.week.at(-1)).toMatchObject({ report: { seconds: 3000, calories: 0, restingHr: null }, note: (he as unknown as { shareSheet: Record<string, string> }).shareSheet.hiddenUnknown });
  });

  it('every opening asks again: an earlier answer is not used, not while waiting and not after an error', async () => {
    const { ShareSheet } = await import('@/components/ShareSheet');
    const open = () => render(wrap(<ShareSheet subject={{ kind: 'week', report }} onClose={() => {}} />));
    const url = '/api/week-story?mode=share';
    api.data = { [url]: { hidden: [] } };
    const first = open();
    await waitFor(() => expect(editor.week.at(-1)).toMatchObject({ report: { seconds: 3000 } }));
    first.unmount();
    // Hidden since then, and the second answer is slow: nothing opens on the first one's word.
    api.data = {}; editor.week = [];
    const second = open();
    await act(async () => {});
    expect(api.asked).toHaveLength(2);
    expect(editor.week).toEqual([]);
    second.unmount();
    // An answer is there and the read fails: everything is hidden.
    api.data = { [url]: { hidden: [] } }; api.error = new Error('500');
    open();
    await waitFor(() => expect(editor.week.length).toBeGreaterThan(0));
    for (const p of editor.week) expect(p).toMatchObject({ report: { seconds: 3000, calories: 0, restingHr: null } });
  });

  it('is not opened by somebody viewing as the person', async () => {
    api.viewing = true;
    api.data = { '/api/week-story?mode=share': { hidden: [] } };
    const { ShareSheet } = await import('@/components/ShareSheet');
    const closed = vi.fn();
    render(wrap(<ShareSheet subject={{ kind: 'week', report }} onClose={closed} />));
    await act(async () => {});
    expect(closed).toHaveBeenCalledTimes(1);
    expect(api.readOnly).toBe(1);
    expect(editor.week).toEqual([]);
    expect(api.asked).toEqual([]);
  });

  it('the button is on the person\'s own week only', async () => {
    const { MyWeekCard } = await import('@/components/profile/MyWeekCard');
    const zeros = [0, 0, 0, 0, 0, 0, 0], none = zeros.map(() => []);
    api.data = { '/api/athletes/a1/stats': { last7: report, planWeek: { weekStart: '2026-12-20', today: 4, km: 10, runs: 1, seconds: 3000, days: [10, 0, 0, 0, 0, 0, 0], dayRuns: none, lastWeekSoFar: 0, lastDays: zeros, lastDayRuns: none, weeks: [{ weekStart: '2026-12-20', km: 10 }], avgKm: 0 } } };
    const label = (he as unknown as { profile: Record<string, string> }).profile.weekShareAction;
    const theirs = render(wrap(<MyWeekCard athleteId="a1" owner={false} athleteName="Dana" />));
    expect(document.querySelector('[data-tour="weekStrip"]')).toBeTruthy();
    expect(theirs.queryByLabelText(label)).toBeNull();
    cleanup();
    expect(render(wrap(<MyWeekCard athleteId="a1" owner athleteName="Dana" />)).queryByLabelText(label)).toBeTruthy();
  });
});

describe('the week story', () => {
  const week = {
    athleteId: 'me', name: 'Dana', window: { weekStart: '2026-12-13', weekEnd: '2026-12-19' },
    numbers: { km: 62.4, runs: 5, seconds: 18_720, dayKm: [10, 0, 14, 8, 0, 20.4, 10], lastWeekKm: 55, planShare: null, sessionsDone: null, sessionsPlanned: null, records: [{ label: '10k', seconds: 2400, previous: 2500 }] },
    plannedKm: null, missed: [], biggestInWeeks: 0, weeksKm: [62.4],
    quality: { day: 2, label: '10 × 1 km', reps: [200, 204], target: [205], vs: -4 },
    long: { day: 5, km: 20.4, name: 'long', kms: [{ p: 280, lo: 275, hi: 290, mark: 'on' }], onPlan: 1, route: track.map((p) => [p.lat, p.lng]) },
    workouts: ['quality', 'long'], workout: 'quality', pack: null, club: null, academy: null, hidePack: false, theme: 'blue', layout: null,
    mine: { workout: null, theme: null, name: null },
    more: { now: { km: 62.4, seconds: 18_720, runs: 5, hr: 143, elev: 499, load: 900, sleep: 25_200, rhr: 40 }, last: null },
  } as unknown as WeekStoryData;

  it('a stored pace is ignored (31.12.2026): time, workout and records stay; the kilometres too', () => {
    const m = maskWeekStory(week, shareHiddenSet(['pace']));
    expect(m).toMatchObject({ workout: 'quality', workouts: ['quality', 'long'], numbers: { km: 62.4, seconds: 18_720, records: [{ label: '10k', seconds: 2400, previous: 2500 }] }, long: { km: 20.4, kms: week.long!.kms }, more: { now: { seconds: 18_720, hr: 143 } } });
    expect(m.quality).toBe(week.quality);
  });

  it('with nothing hidden only sleep, the resting pulse and the route\'s ends are out', () => {
    const m = maskWeekStory(week, shareHiddenSet([]));
    expect(m.more!.now).toEqual({ ...week.more!.now, sleep: null, rhr: null });
    expect(m.quality).toBe(week.quality);
    expect(m.numbers).toBe(week.numbers);
    expect(m.long!.route!.length).toBeLessThan(track.length - 3);
    expect(maskWeekStory(week, shareHiddenSet(['heart_rate'])).more!.now.hr).toBeNull();
  });

  it('a missing list hides calories and heart rate only: paces still play', async () => {
    const { WeekStory } = await import('@/components/week-story/WeekStory');
    render(wrap(<WeekStory story={week} onClose={() => {}} />));
    let text = '';
    let at = Date.now();
    const now = vi.spyOn(Date, 'now');
    for (let i = 0; i < 8; i++) {
      now.mockReturnValue((at += 1000));
      act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
      text += document.body.textContent;
    }
    now.mockRestore();
    expect(text).toContain('62.4');
    expect(text).toMatch(/\d:\d\d/);
  });
});

describe('a story played from a saved copy, when something was hidden since', () => {
  const week = {
    athleteId: 'me', name: 'Dana', window: { weekStart: '2026-12-13', weekEnd: '2026-12-19' },
    numbers: { km: 62.4, runs: 5, seconds: 18_720, dayKm: [10, 0, 14, 8, 0, 20.4, 10], lastWeekKm: 55, planShare: null, sessionsDone: null, sessionsPlanned: null, records: [] },
    plannedKm: null, missed: [], biggestInWeeks: 0, weeksKm: [62.4],
    quality: { day: 2, label: '10 × 1 km', reps: [200, 204], target: [205], vs: -4 }, long: null, workouts: ['quality'], workout: 'quality',
    pack: null, club: null, academy: null, hidePack: false, theme: 'blue', layout: null, mine: { workout: null, theme: null, name: null }, shareHidden: [],
  } as unknown as WeekStoryData;
  const shown = () => document.querySelector('.ys > .sl.show')!;
  /** Forward to the slide with this class. */
  const goTo = (cls: string) => {
    let at = Date.now();
    const now = vi.spyOn(Date, 'now');
    for (let i = 0; i < 14 && !shown().classList.contains(cls); i++) {
      now.mockReturnValue((at += 1000));
      act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
    }
    now.mockRestore();
    expect(shown().classList.contains(cls)).toBe(true);
  };
  const tapShare = () => act(async () => { fireEvent.click(document.querySelector('.ys-share')!); });
  const settled = () => waitFor(() => expect((document.querySelector('.ys-share') as HTMLButtonElement | null)?.disabled ?? false).toBe(false));
  const slow = () => {
    let give!: (v: unknown) => void;
    const p = new Promise((r) => { give = r; });
    api.answer = () => p;
    return give;
  };

  it('week: it plays at once, and sending waits for the list as it is now', async () => {
    const { WeekStory } = await import('@/components/week-story/WeekStory');
    const give = slow();
    render(wrap(<WeekStory story={week} onClose={() => {}} />));
    expect(api.asked).toEqual(['/api/week-story?mode=share&from=2026-12-06&to=2026-12-19&athleteId=me']);
    goTo('s-workout');
    expect(shown().textContent).toMatch(/\d:\d\d/);
    await tapShare();
    expect(sent.pictures).toEqual([]);
    await act(async () => { give({ hidden: ['pace'] }); });
    await settled();
    // A stored pace is ignored (31.12.2026): the workout stays, and the waiting send goes out with it.
    await waitFor(() => expect(sent.pictures).toHaveLength(1));
    expect(sent.pictures[0].text).toMatch(/\d:\d\d/);
    expect(document.querySelector('.s-workout')).not.toBeNull();
  });

  it('week: nothing hidden sends the workout; a read that failed no longer closes pace, so the workout stays', async () => {
    const { WeekStory } = await import('@/components/week-story/WeekStory');
    api.data = { '/api/week-story?mode=share': { hidden: [] } };
    const first = render(wrap(<WeekStory story={week} onClose={() => {}} />));
    goTo('s-workout');
    await tapShare();
    await waitFor(() => expect(sent.pictures).toHaveLength(1));
    expect(sent.pictures[0].text).toMatch(/3:2\d/);
    first.unmount();
    sent.pictures = []; api.error = new Error('500');
    render(wrap(<WeekStory story={week} onClose={() => {}} />));
    goTo('s-km');
    await tapShare();
    await waitFor(() => expect(sent.pictures).toHaveLength(1));
    expect(document.querySelector('.s-workout')).not.toBeNull();
  });

  const year = {
    athleteId: 'me', name: 'Dana', avatarUrl: null, birthday: '2026-12-20', gender: 'female', config: {}, shareHidden: [],
    stats: {
      from: '2025-12-20', to: '2026-12-19', totalDays: 365, km: 2450, runs: 20, hours: 210, elevM: 0, calories: 150_000,
      runDates: ['2026-01-01'], restDays: 364, activeWeeks: 1, totalWeeks: 53, streak: null, months: [], bestMonth: null,
      commonHour: 6, before7: 1, topWeekday: null, doubleDays: 0, over30: 0, avgKm: 10, outdoor: 20, treadmill: 0,
      longest: { km: 42.2, date: '2026-01-01', name: null }, bests: [{ key: 'fm', seconds: 11_400, date: '2026-01-01', activityId: 'f1' }],
      moment: { key: 'fm', activityId: 'f1', seconds: 11_400, km: 42.2, date: '2026-01-01', name: null, route: track },
    },
  } as unknown as BirthdayStory;

  it('birthday: one picture and all of them wait, and leave out what is hidden now (calories; a stored pace is ignored)', async () => {
    const { YearStory } = await import('@/components/birthday/YearStory');
    const give = slow();
    render(wrap(<YearStory story={year} onClose={() => {}} />));
    expect(api.asked).toEqual(['/api/birthday-year?athleteId=me']);
    goTo('s-moment');
    await tapShare();
    expect(sent.pictures).toEqual([]);
    await act(async () => { give({ story: { shareHidden: ['pace', 'calories'] } }); });
    await waitFor(() => expect(document.querySelector('.ys-share')).not.toBeNull());
    goTo('s-summary');
    await act(async () => { fireEvent.click([...shown().querySelectorAll('.acts button')].at(-1)!); });
    await waitFor(() => expect(sent.pictures.length).toBeGreaterThan(3));
    // Until the last of them, or it is drawn into the next test.
    await waitFor(() => expect(([...shown().querySelectorAll('.acts button')].at(-1) as HTMLButtonElement).disabled).toBe(false));
    expect(sent.pictures.map((p) => p.text).join(' ')).toContain('3:10:00');
    expect(sent.pictures.map((p) => p.text).join(' ')).not.toContain('150,000');
  });

  it('birthday: a read that failed, or an answer without a list, hides calories in what is sent', async () => {
    const { YearStory } = await import('@/components/birthday/YearStory');
    for (const answer of [() => Promise.reject(new Error('500')), () => Promise.resolve({ story: null })]) {
      api.answer = answer; sent.pictures = [];
      const { unmount } = render(wrap(<YearStory story={year} onClose={() => {}} />));
      goTo('s-summary');
      await act(async () => { fireEvent.click([...shown().querySelectorAll('.acts button')].at(-1)!); });
      await waitFor(() => expect(sent.pictures.some((p) => p.text.includes('2,450'))).toBe(true));
      await waitFor(() => expect(([...shown().querySelectorAll('.acts button')].at(-1) as HTMLButtonElement).disabled).toBe(false));
      expect(sent.pictures.map((p) => p.text).join(' ')).not.toMatch(/150,000/);
      unmount();
    }
  });
});

describe('the week story, viewing as the person', () => {
  it('is watched to its end with no share button', async () => {
    const { WeekStory } = await import('@/components/week-story/WeekStory');
    const story = {
      athleteId: 'me', name: 'Dana', window: { weekStart: '2026-12-13', weekEnd: '2026-12-19' },
      numbers: { km: 62.4, runs: 5, seconds: 18_720, dayKm: [10, 0, 14, 8, 0, 20.4, 10], lastWeekKm: 55, planShare: null, sessionsDone: null, sessionsPlanned: null, records: [] },
      plannedKm: null, missed: [], biggestInWeeks: 0, weeksKm: [62.4], quality: null, long: null, workouts: [], workout: null, pack: null, club: null, academy: null,
      hidePack: false, theme: 'blue', layout: null, mine: { workout: null, theme: null, name: null }, shareHidden: [],
    } as unknown as WeekStoryData;
    const watch = async () => {
      render(wrap(<WeekStory story={story} onClose={() => {}} />));
      let found = 0;
      let at = Date.now();
      const now = vi.spyOn(Date, 'now');
      for (let i = 0; i < 8; i++) {
        found += document.querySelectorAll('.ys-share, .acts .p, .acts .v').length;
        now.mockReturnValue((at += 1000));
        act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
      }
      now.mockRestore();
      cleanup();
      return found;
    };
    expect(await watch()).toBeGreaterThan(0);
    api.viewing = true;
    expect(await watch()).toBe(0);
  });
});

describe('the year story', () => {
  it('counts what was hidden on the run of the year and on the record runs', async () => {
    const asked: string[][] = [];
    const db = (rows: unknown, error: unknown = null) => ({
      from: (t: string) => (t === 'athletes'
        ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { default_hidden_fields: ['calories'] }, error: null }) }) }) }
        : { select: () => ({ in: async (_c: string, ids: string[]) => { asked.push(ids); return { data: rows, error }; } }) }),
    }) as never;
    const stats = { moment: { activityId: 'f1' }, bests: [{ activityId: 'f1' }, { activityId: 't1' }, { activityId: null }] };
    expect(await readYearShareHidden(db([{ activity_id: 't1', payload: { hiddenFields: ['pace'] } }]), 'me', stats)).toEqual(['calories']); // a stored pace on those runs is ignored
    expect(asked).toEqual([['f1', 't1']]);
    expect(await readYearShareHidden(db([]), 'me', stats)).toEqual(['calories']);
    expect(await readYearShareHidden(db(null, { code: '500' }), 'me', stats)).toEqual(['calories']); // the runs' fail-closed set no longer holds pace
    expect(await readYearShareHidden(db([]), 'me', undefined)).toEqual(['calories']);
    expect((await readYearShareHidden({} as never, 'me', stats)).sort()).toEqual(['calories', 'heart_rate']);
  });

  const year = (shareHidden?: string[]): BirthdayStory => ({
    athleteId: 'me', name: 'Dana', avatarUrl: null, birthday: '2026-12-20', gender: 'female', config: {}, shareHidden,
    stats: {
      from: '2025-12-20', to: '2026-12-19', totalDays: 365, km: 2450, runs: 20, hours: 210, elevM: 0, calories: 150_000,
      runDates: ['2026-01-01'], restDays: 364, activeWeeks: 1, totalWeeks: 53, streak: null, months: [], bestMonth: null,
      commonHour: 6, before7: 1, topWeekday: null, doubleDays: 0, over30: 0, avgKm: 10, outdoor: 20, treadmill: 0,
      longest: { km: 42.2, date: '2026-01-01', name: null },
      bests: [{ key: 'fm', seconds: 11_400, date: '2026-01-01', activityId: 'f1' }],
      moment: { key: 'fm', activityId: 'f1', seconds: 11_400, km: 42.2, date: '2026-01-01', name: null, route: track },
    } as unknown as BirthdayStory['stats'],
  });
  const show = () => document.querySelector('.ys > .sl.show')!;
  const next = () => act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
  const saveAll = async () => {
    for (let i = 0; i < 14; i++) next();
    const buttons = [...show().querySelectorAll('.acts button')];
    await act(async () => { fireEvent.click(buttons.at(-1)!); });
  };

  it('is the app\'s rule: with a stored pace ignored, every slide is shareable, the run of the year and the records too', () => {
    const pace = shareHiddenSet(['pace']);
    expect(['intro', 'km', 'days', 'streak', 'moment', 'prs', 'long', 'rhythm', 'climb', 'more', 'summary'].filter((k) => !yearSlideShareable(k, pace))).toEqual([]);
    expect(yearSlideShareable('moment', shareHiddenSet(['calories']))).toBe(true);
  });

  it('a stored pace is ignored: the run of the year and the records keep their share button and carry their times; calories stay out', async () => {
    const { YearStory } = await import('@/components/birthday/YearStory');
    api.data = { '/api/birthday-year': { story: { shareHidden: ['pace', 'calories'] } } };
    render(wrap(<YearStory story={year(['pace', 'calories'])} onClose={() => {}} />));
    const share: Record<string, boolean> = {};
    for (let i = 0; i < 14; i++) {
      share[[...show().classList].find((c) => c.startsWith('s-'))!] = !!document.querySelector('.ys-share');
      next();
    }
    expect(share).toMatchObject({ 's-km': true, 's-moment': true, 's-prs': true });
    expect(show().textContent).toContain('3:10:00');
    await saveAll();
    await waitFor(() => expect(sent.pictures.length).toBe(Object.keys(share).length));
    expect(sent.pictures.map((p) => p.text).join(' ')).toContain('3:10:00');
    expect(sent.pictures.map((p) => p.text).join(' ')).not.toContain('150,000');
    expect(show().textContent).toContain('210');
  });

  it('a teammate, who gets no list: all of it is watched; calories and heart rate are the only things closed on a picture', async () => {
    const { YearStory } = await import('@/components/birthday/YearStory');
    const theirs = { ...year(), athleteId: 'other' };
    api.data = { '/api/birthday-year': { story: theirs } };
    render(wrap(<YearStory story={theirs} onClose={() => {}} />));
    const share: Record<string, boolean> = {};
    let watched = '';
    for (let i = 0; i < 14; i++) {
      share[[...show().classList].find((c) => c.startsWith('s-'))!] = !!document.querySelector('.ys-share');
      watched += show().textContent;
      next();
    }
    expect(share).toMatchObject({ 's-km': true, 's-moment': true, 's-prs': true });
    expect(watched).toContain('3:10:00');
    await saveAll();
    await waitFor(() => expect(sent.pictures.length).toBe(Object.keys(share).length));
    expect(sent.pictures.map((p) => p.text).join(' ')).not.toMatch(/150,000/);
  });

  it('nothing hidden: every slide goes, the route without its start and finish', async () => {
    const { YearStory } = await import('@/components/birthday/YearStory');
    api.data = { '/api/birthday-year': { story: { shareHidden: [] } } };
    render(wrap(<YearStory story={year([])} onClose={() => {}} />));
    let whole: string | null = null;
    for (let i = 0; i < 14; i++) { whole = show().querySelector('.broute path')?.getAttribute('d') ?? whole; next(); }
    await saveAll();
    await waitFor(() => expect(sent.pictures.some((p) => p.path)).toBe(true));
    const picture = sent.pictures.find((p) => p.path)!;
    expect(whole!.split('L').length).toBe(track.length);
    expect(picture.path!.split('L').length).toBeLessThan(track.length - 3);
    expect(picture.text).toContain('3:10:00');
    await waitFor(() => expect(sent.pictures.filter((p) => p.text.includes('210'))).toHaveLength(2));
  });

  it('is not sent by somebody viewing as the person', async () => {
    api.viewing = true;
    const { YearStory } = await import('@/components/birthday/YearStory');
    render(wrap(<YearStory story={year([])} onClose={() => {}} />));
    expect(document.querySelector('.ys-share')).toBeNull();
    for (let i = 0; i < 14; i++) next();
    expect(show().querySelector('.acts')).toBeNull();
  });
});

describe('the run\'s card', () => {
  const item = { id: 'i1', type: 'activity', activity: { id: 'a', routePreview: track, routeFull: null } } as unknown as FeedItem;

  it('has no point within 200 m of either end, and none at all on a very short route', () => {
    const cut = sharePictureRoute(track)!;
    expect(haversineM(track[0], cut[0])).toBeGreaterThan(200);
    expect(haversineM(track.at(-1)!, cut.at(-1)!)).toBeGreaterThan(200);
    expect(sharePictureRoute(track.slice(0, 4))).toBeNull();
  });

  it('a value outside the map is not a point: the real start and end are the ones left out', () => {
    const out = [{ lat: 180, lng: 180 }, { lat: 90.1, lng: 34 }, { lat: 32, lng: -180.1 }, { lat: Number.NaN, lng: 34 }, { lat: 0, lng: 0 }];
    expect(realPoints([...out, ...track, ...out])).toEqual(track);
    expect(sharePictureRoute([...out, ...track, ...out])).toEqual(sharePictureRoute(track));
    expect(sharePictureRoute(out)).toBeNull();
    const edge = [{ lat: 90, lng: 180 }, { lat: -90, lng: -180 }, { lat: 0, lng: 34 }, { lat: 32, lng: 0 }];
    expect(realPoints(edge)).toEqual(edge);
    expect(realPoints(null)).toBeUndefined();
  });

  it('the sheet draws the trimmed track, short or full, and leaves the run itself as it was', async () => {
    const { ShareSheet } = await import('@/components/ShareSheet');
    const { unmount } = render(wrap(<ShareSheet subject={{ kind: 'workout', item }} onClose={() => {}} />));
    expect((editor.run.at(-1) as { item: FeedItem }).item.activity!.routePreview).toEqual(sharePictureRoute(track));
    unmount();
    full.item = { ...item, activity: { ...item.activity, routeFull: track } };
    render(wrap(<ShareSheet subject={{ kind: 'workout', item }} onClose={() => {}} />));
    expect((editor.run.at(-1) as { item: FeedItem }).item.activity!.routeFull).toEqual(sharePictureRoute(track));
    expect(item.activity!.routePreview).toHaveLength(21);
  });

  it('hidden pace takes the time off it, with a route and without', () => {
    const run = (routePreview: unknown, paceHidden: boolean) => ({ ...item, paceHidden, activity: { ...item.activity, routePreview, distance: 10_000, duration: 3000, averagePace: null } }) as unknown as FeedItem;
    const labels = (i: FeedItem) => secondaryStats(maskShareItem(i).activity!, WORKOUT_CARD_TEXT.en).map((s) => s.value);
    for (const route of [track, null]) {
      expect(maskShareItem(run(route, true)).activity).toMatchObject({ distance: 10_000, duration: 0 });
      expect(labels(run(route, true))).toEqual([]);
      expect(labels(run(route, false))).toHaveLength(1);
    }
  });

  it('"share all packs" draws the same masked run', async () => {
    const { PackShareFlow } = await import('@/components/share/PackShareFlow');
    packRun.item = { ...item, paceHidden: true, activity: { ...item.activity, routeFull: track, duration: 3000 } };
    const packs = [{ pack: 1, title: 'Pack 1', chosen: 'a', runners: [{ id: 'a', name: 'Dana', km: 10, paceSec: null }] }];
    const { unmount } = render(wrap(<PackShareFlow packs={packs} onClose={() => {}} />));
    await waitFor(() => expect(editor.run.length).toBeGreaterThan(0));
    const cut = sharePictureRoute(track);
    expect((editor.run.at(-1) as { item: FeedItem }).item.activity).toMatchObject({ activityName: 'Pack 1', duration: 0, routePreview: cut, routeFull: cut });
    unmount();
    api.viewing = true; editor.run = [];
    const closed = vi.fn();
    render(wrap(<PackShareFlow packs={packs} onClose={closed} />));
    await act(async () => {});
    expect(closed).toHaveBeenCalledTimes(1);
    expect(editor.run).toEqual([]);
  });

  it('is not opened by somebody viewing as the runner', async () => {
    api.viewing = true;
    const { ShareSheet } = await import('@/components/ShareSheet');
    const closed = vi.fn();
    render(wrap(<ShareSheet subject={{ kind: 'workout', item }} onClose={closed} />));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(editor.run).toEqual([]);
  });

  it('a run with no route is handed over as it is', () => {
    const plain = { ...item, activity: { ...item.activity, routePreview: null } } as FeedItem;
    expect(maskShareItem(plain)).toBe(plain);
  });
});
