// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { maskShareItem, maskWeekStory, shareHiddenSet, sharePictureRoute } from '@/lib/share/mask';
import { readFreshHidden } from '@/lib/share/fresh-hidden';
import { loadFeatures, resetFeatureCache } from '@/lib/features/use-feature';
import type { BirthdayStory } from '@/lib/birthday-year/server';
import type { WeekStory as WeekStoryData } from '@/lib/week-story/server';
import type { FeedItem } from '@/lib/feed/project';

/** A shared picture draws the line the server cut for it (switch route_area_cut, `routeCut`), and no other. */

const api = vi.hoisted(() => ({ answer: (async () => ({})) as () => Promise<unknown>, asked: [] as string[] }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}), prefetchApi: (key: string) => { api.asked.push(key); return api.answer(); },
  useApi: () => ({ data: undefined, error: undefined, isLoading: false, mutate: async () => {} }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}), accessToken: async () => 't' }));
vi.mock('@/lib/stories/client', () => ({ useStoryAccess: () => ({ allowed: true, tester: false, preview: false }), showTesterBar: () => false }));
vi.mock('@/lib/use-evening-release', () => ({ useEveningRelease: () => true }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'me' }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {}, isViewingPerson: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/' }));
const editor = vi.hoisted(() => ({ run: [] as Array<{ item: unknown }> }));
vi.mock('@/components/share/WeekShareEditor', () => ({ WeekShareEditor: () => null }));
vi.mock('@/components/share/WorkoutShareEditor', () => ({ WorkoutShareEditor: (p: { item: unknown }) => { editor.run.push(p); return <p>run editor</p>; } }));
const sent = vi.hoisted(() => ({ pictures: [] as Array<{ text: string; path: string | null }> }));
vi.mock('@/components/birthday/capture', () => ({
  EXPORT_W: 1080, EXPORT_H: 1920,
  captureSlide: async (n: HTMLElement) => { sent.pictures.push({ text: n.textContent ?? '', path: n.querySelector('.broute path, .wk-route path')?.getAttribute('d') ?? null }); return new Blob(); },
  captureCard: async () => new Blob(), shareImages: async () => 'shared',
}));

const wrap = (node: React.ReactNode) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>;
type Say = () => Promise<unknown>;
const net = { features: null as unknown as Say, run: null as unknown as Say };
const says = (route_area_cut?: boolean): Say => async () => ({ ok: true, json: async () => ({ features: { web_feed_quiet: false, ...(route_area_cut === undefined ? {} : { route_area_cut }) } }) });
/** /api/features/me as the page read it before the picture was opened. The real hook reads it. */
const switchSays = async (say: Say) => { resetFeatureCache(); net.features = say; await loadFeatures(); };
/** Every way it can fail to say on or off. */
const UNREAD: Array<[string, Say]> = [
  ['no connection', async () => { throw new Error('offline'); }], ['an error answer', async () => ({ ok: false, status: 500 })],
  ['an answer that is not JSON', async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } })], ['an answer without the key', says()],
];
beforeEach(async () => {
  Object.assign(api, { answer: async () => ({}), asked: [] }); editor.run = []; sent.pictures = [];
  net.run = () => new Promise(() => {});
  vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/features/me' ? net.features() : net.run())));
  await switchSays(says(false));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// 21 points, 100 m apart; `cut` is what the server left of them.
const track = Array.from({ length: 21 }, (_, i) => ({ lat: 33 + (i * 100) / 111_195, lng: 33.5 }));
const cut = track.slice(8, 13);

describe('the run\'s card', () => {
  const item = { id: 'i', type: 'activity', author: {}, activity: { id: 'a', activityName: 'Run', distance: 10_000, duration: 3000, routePreview: track, hasRoute: true } } as unknown as FeedItem;
  const drawn = () => (editor.run.at(-1) as { item: FeedItem } | undefined)?.item.activity;
  const open = async (answer: () => Promise<unknown>) => {
    net.run = answer;
    const { ShareSheet } = await import('@/components/ShareSheet');
    render(wrap(<ShareSheet subject={{ kind: 'workout', item }} onClose={() => {}} />));
    await act(async () => {});
  };
  const ok = (activity: unknown) => async () => ({ ok: true, json: async () => ({ item: { activity } }) });

  it('a line cut on the server is not cut again', () => {
    const done = { ...item, activity: { ...item.activity, routePreview: cut, routeCut: true } } as FeedItem;
    expect(maskShareItem(done).activity!.routePreview).toBe(cut);
  });
  it('on: nothing is drawn until the line is in, then only that line', async () => {
    await switchSays(says(true));
    let give!: (v: unknown) => void;
    await open(() => new Promise((r) => { give = r; }));
    expect(editor.run).toEqual([]);
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(he.shareSheet.titleWorkout);
    await act(async () => { give(await ok({ routePreview: cut, routeFull: cut, routeCut: true })()); });
    expect(drawn()).toMatchObject({ routePreview: cut, routeFull: cut, distance: 10_000 });
  });
  it.each(UNREAD)('the switch was not read (%s): it waits, and the run\'s own answer decides', async (_n, say) => {
    await switchSays(say);
    let give!: (v: unknown) => void;
    await open(() => new Promise((r) => { give = r; }));
    expect(editor.run).toEqual([]);
    await act(async () => { give(await ok({ routePreview: cut, routeFull: cut, routeCut: true })()); });
    expect(drawn()).toMatchObject({ routePreview: cut, routeFull: cut });
    editor.run = []; cleanup();
    await open(ok({ routePreview: track, routeFull: null }));
    expect(drawn()!.routePreview).toEqual(sharePictureRoute(track));
  });
  it.each(UNREAD)('the switch was not read (%s) and the run\'s answer fails too: no line', async (_n, say) => {
    await switchSays(say);
    for (const run of [async () => ({ ok: false }), async () => { throw new Error('offline'); }]) {
      editor.run = [];
      await open(run);
      expect(drawn()).toMatchObject({ distance: 10_000, routePreview: null, routeFull: null, hasRoute: false });
      cleanup();
    }
  });
  it('the switch was not read and the run\'s answer is late: no line after ten seconds; a good answer still replaces it', async () => {
    await switchSays(UNREAD[0][1]);
    vi.useFakeTimers();
    try {
      let give!: (v: unknown) => void;
      await open(() => new Promise((r) => { give = r; }));
      await act(async () => { vi.advanceTimersByTime(9_900); });
      expect(editor.run).toEqual([]);
      await act(async () => { vi.advanceTimersByTime(200); });
      expect(drawn()).toMatchObject({ routePreview: null, routeFull: null });
      await act(async () => { give(await ok({ routePreview: cut, routeFull: cut, routeCut: true })()); });
      expect(drawn()).toMatchObject({ routePreview: cut });
    } finally { vi.useRealTimers(); }
  });
  it('still loading: it waits, and once it says off the card opens as before', async () => {
    resetFeatureCache();
    let give!: (v: unknown) => void;
    net.features = () => new Promise((r) => { give = r; });
    await open(() => new Promise(() => {}));
    expect(editor.run).toEqual([]);
    await act(async () => { give(await says(false)()); });
    expect(drawn()!.routePreview).toEqual(sharePictureRoute(track));
  });
  it('on, and the line did not come cut: no line', async () => {
    await switchSays(says(true));
    await open(ok({ routePreview: track, routeFull: [...track, ...track] }));
    expect(drawn()).toMatchObject({ distance: 10_000, routePreview: null, routeFull: null });
  });
  it('a card per pack: on and not cut has no line; cut has it; off or not read, as the answer says', async () => {
    const { PackShareFlow } = await import('@/components/share/PackShareFlow');
    const packs = [{ pack: 1, title: 'Pack 1', chosen: 'a', runners: [{ id: 'a', name: 'Dana', km: 10, paceSec: null }] }];
    const card = async (say: Say, activity: object) => {
      await switchSays(say);
      editor.run = []; cleanup();
      net.run = async () => new Response(JSON.stringify({ item: { ...item, activity: { ...item.activity, ...activity } } }));
      render(wrap(<PackShareFlow packs={packs} onClose={() => {}} />));
      await waitFor(() => expect(editor.run.length).toBeGreaterThan(0));
      return drawn()!.routePreview;
    };
    expect(await card(says(true), {})).toBeNull();
    for (const s of [says(true), says(false), UNREAD[0][1]]) expect(await card(s, { routePreview: cut, routeCut: true })).toEqual(cut);
    for (const s of [says(false), UNREAD[0][1]]) expect(await card(s, {})).toEqual(sharePictureRoute(track));
  });
  it('the answer decides, also in a tab that opened before the switch', async () => {
    await open(ok({ routePreview: null, routeCut: true }));
    expect(drawn()).toMatchObject({ activityName: 'Run', distance: 10_000, routePreview: null, routeFull: null, hasRoute: false });
  });
  it.each([['an error answer', async () => ({ ok: false })], ['no connection', async () => { throw new Error('offline'); }]])('on, %s: the card opens without a line', async (_n, answer) => {
    await switchSays(says(true));
    await open(answer);
    expect(drawn()).toMatchObject({ distance: 10_000, routePreview: null, routeFull: null });
  });
  it('off: at once, and then the whole track without its ends, as before', async () => {
    const full = [...track, { lat: track[20].lat + 0.0009, lng: 33.5 }];
    await open(ok({ routePreview: track, routeFull: full }));
    expect((editor.run[0] as { item: FeedItem }).item.activity!.routePreview).toEqual(sharePictureRoute(track));
    expect(drawn()!.routeFull).toEqual(sharePictureRoute(full));
    editor.run = []; cleanup();
    await open(async () => { throw new Error('offline'); });
    expect(drawn()!.routePreview).toEqual(sharePictureRoute(track));
  });
});

describe('the stories', () => {
  const pairs = (pts: typeof track) => pts.map((p) => [p.lat, p.lng] as [number, number]);
  const week = (long: object) => ({
    athleteId: 'me', name: 'Dana', window: { weekStart: '2026-12-13', weekEnd: '2026-12-19' },
    numbers: { km: 62.4, runs: 5, seconds: 18_720, dayKm: [10, 0, 14, 8, 0, 20.4, 10], lastWeekKm: 55, planShare: null, sessionsDone: null, sessionsPlanned: null, records: [] },
    plannedKm: null, missed: [], biggestInWeeks: 0, weeksKm: [62.4], quality: null, workouts: ['long'], workout: 'long',
    long: { day: 5, km: 20.4, name: 'long', kms: [{ p: 280, lo: 275, hi: 290, mark: 'on' }], onPlan: 1, ...long },
    pack: null, club: null, academy: null, hidePack: false, theme: 'blue', layout: null, mine: { workout: null, theme: null, name: null }, shareHidden: [],
  }) as unknown as WeekStoryData;
  const none = shareHiddenSet([]);
  const count = (d: string | null) => d?.split('L').length;

  it('week: the line of the moment first, then the story\'s own when it was cut, then the ends alone', () => {
    const route = pairs(cut);
    expect(maskWeekStory(week({ route, routeCut: { run: 'a' } }), none).long!.route).toEqual(route);
    expect(maskWeekStory(week({ route: pairs(track), routeCut: { run: 'a' } }), none, cut).long!.route).toEqual(route);
    expect(maskWeekStory(week({ route: pairs(track) }), none, null).long).toMatchObject({ km: 20.4, route: undefined });
    expect(maskWeekStory(week({ route: pairs(track) }), none).long!.route).toEqual(pairs(sharePictureRoute(track)!));
  });
  it('week: the run is named when the line is asked again, and only then', async () => {
    const { WeekStory } = await import('@/components/week-story/WeekStory');
    render(wrap(<WeekStory story={week({ route: pairs(cut), routeCut: { run: 'a' } })} onClose={() => {}} />));
    cleanup();
    render(wrap(<WeekStory story={week({ route: pairs(track) })} onClose={() => {}} />));
    expect(api.asked.map((u) => new URL(u, 'http://x').searchParams.get('run'))).toEqual(['a', null]);
  });
  /** Forward to the slide with this class, and a tap on its share button: the picture that went out. */
  const sendSlide = async (cls: string) => {
    const shown = () => document.querySelector('.ys > .sl.show')!;
    let t = Date.now();
    const now = vi.spyOn(Date, 'now');
    for (let i = 0; i < 14 && !shown().classList.contains(cls); i++) {
      now.mockReturnValue((t += 1000));
      act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
    }
    now.mockRestore();
    expect(shown().classList.contains(cls)).toBe(true);
    // The week's last slide has its own row of buttons.
    const button = document.querySelector('.ys-share') ?? shown().querySelector('.acts button')!;
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(sent.pictures).toHaveLength(1));
    return sent.pictures[0];
  };
  /** A week saved before the switch: its last slide, which has the long run's line, is sent. */
  const sendWeek = async (say: Say, answer: () => Promise<unknown>, long: object = { route: pairs(track) }) => {
    cleanup(); sent.pictures = [];
    await switchSays(say);
    api.answer = answer;
    const { WeekStory } = await import('@/components/week-story/WeekStory');
    render(wrap(<WeekStory story={week(long)} onClose={() => {}} />));
    return sendSlide('s-collage');
  };
  const fails = async () => { throw new Error('500'); };
  const uncut = async () => ({ hidden: [] });
  it.each(UNREAD)('week, the switch was not read (%s) and the ask fails: no line, and the rest is sent', async (_n, say) => {
    const p = await sendWeek(say, fails);
    expect(p.path).toBeNull();
    expect(p.text).toContain('20.4');
  });
  it('week, on: no line after a failed ask or an uncut answer; the fresh one when it is cut', async () => {
    expect((await sendWeek(says(true), fails)).path).toBeNull();
    expect((await sendWeek(says(true), uncut)).path).toBeNull();
    expect((await sendWeek(says(true), async () => ({ hidden: [], routeCut: true, route: pairs(cut) }))).path).not.toBeNull();
    expect((await sendWeek(says(false), fails, { route: pairs(cut), routeCut: { run: 'a' } })).path).toBeNull();
  });
  it('week, off: the ends alone, as before, also when the ask fails', async () => {
    const before = (await sendWeek(says(false), uncut)).path;
    expect(count(before)).toBe(sharePictureRoute(track)!.length);
    expect((await sendWeek(says(false), fails)).path).toBe(before);
    expect((await sendWeek(UNREAD[0][1], uncut)).path).toBe(before);
  });
  it('what the answer says about the line', async () => {
    const says = async (a: unknown) => { api.answer = async () => a; return readFreshHidden('/x'); };
    expect(await says({ hidden: [] })).not.toHaveProperty('line');
    expect((await says({ hidden: [], routeCut: true })).line).toBeNull();
    expect((await says({ hidden: [], routeCut: true, route: pairs(cut) })).line).toEqual(cut);
    expect((await says({ story: { shareHidden: [], stats: { moment: { routeCut: true, route: [] } } } })).line).toBeNull();
    expect(await says({ story: { shareHidden: [], stats: { moment: { route: track } } } })).not.toHaveProperty('line');
  });

  const year = (moment: object) => ({
    athleteId: 'me', name: 'Dana', avatarUrl: null, birthday: '2026-12-20', gender: 'female', config: {}, shareHidden: [],
    stats: {
      from: '2025-12-20', to: '2026-12-19', totalDays: 365, km: 2450, runs: 20, hours: 210, elevM: 0, calories: 150_000,
      runDates: ['2026-01-01'], restDays: 364, activeWeeks: 1, totalWeeks: 53, streak: null, months: [], bestMonth: null,
      commonHour: 6, before7: 1, topWeekday: null, doubleDays: 0, over30: 0, avgKm: 10, outdoor: 20, treadmill: 0,
      longest: { km: 42.2, date: '2026-01-01', name: null }, bests: [{ key: 'fm', seconds: 11_400, date: '2026-01-01', activityId: 'f1' }],
      moment: { key: 'fm', activityId: 'f1', seconds: 11_400, km: 42.2, date: '2026-01-01', name: null, ...moment },
    },
  }) as unknown as BirthdayStory;
  /** Opens the story on the run of the year, shares that slide, and gives the picture. */
  const share = async (moment: object, answer: unknown, say: Say = says(false)) => {
    await switchSays(say);
    api.answer = async () => answer;
    const { YearStory } = await import('@/components/birthday/YearStory');
    render(wrap(<YearStory story={year(moment)} onClose={() => {}} />));
    return sendSlide('s-moment');
  };

  it('year: a story from a saved copy is sent with the line as it is cut now', async () => {
    const p = await share({ route: track }, { story: year({ route: cut, routeCut: true }) });
    expect(count(p.path)).toBe(cut.length);
  });
  it('year: no line left: the slide goes out whole, without one', async () => {
    const p = await share({ route: [], routeCut: true }, { story: year({ route: [], routeCut: true }) });
    expect(p.path).toBeNull();
    expect(p.text).toContain('3:10:00');
  });
  it('year: the switch on and the fresh line not cut: the slide without a line; not read: as the answer says', async () => {
    expect((await share({ route: track }, { story: year({ route: track }) }, says(true))).path).toBeNull();
    cleanup(); sent.pictures = [];
    expect(count((await share({ route: track }, { story: year({ route: track }) }, UNREAD[0][1])).path)).toBe(sharePictureRoute(track)!.length);
  });
  it('a teammate\'s year from a saved copy: its line is drawn only when it was made for the switch as it is now', async () => {
    const { YearStory } = await import('@/components/birthday/YearStory');
    const line = async (say: Say, moment: object, athleteId = 'mate') => {
      await switchSays(say);
      cleanup();
      render(wrap(<YearStory story={{ ...year({ route: track, ...moment }), athleteId } as BirthdayStory} onClose={() => {}} />));
      await act(async () => {});
      return !!document.querySelector('.s-moment .broute');
    };
    expect(await line(says(false), {})).toBe(true);
    expect(await line(says(true), {})).toBe(false);
    // Not read now: by the last answer that was.
    expect(await line(UNREAD[0][1], {})).toBe(true);
    localStorage.setItem('athlete_id', 'me');
    const { clearSavedFeedPage, noteAreaCut } = await import('@/lib/feed/feed-cache');
    noteAreaCut(true);
    expect(await line(UNREAD[0][1], {})).toBe(false);
    clearSavedFeedPage();
    localStorage.removeItem('athlete_id');
    expect(await line(says(true), { areaCut: true })).toBe(true);
    expect(await line(says(true), { routeCut: true })).toBe(true);
    expect(await line(says(true), {}, 'me')).toBe(true);
  });
  it('year, off: the ends alone, as before', async () => {
    const p = await share({ route: track }, { story: year({ route: track }) });
    expect(count(p.path)).toBe(sharePictureRoute(track)!.length);
  });
});
