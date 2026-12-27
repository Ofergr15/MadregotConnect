import { MASKED_STATS, parseHiddenStats, type MaskedStat } from '@/lib/activities/hidden-stats';
import { trimRouteEnds, type LatLng } from '@/lib/privacy/route-ends';
import type { FeedItem } from '@/lib/feed/project';
import type { Last7Report } from '@/lib/reports/last-7-days';
import type { PackRun } from '@/lib/pack-stories/model';
import type { WeekStory } from '@/lib/week-story/server';

/**
 * THE ONE PLACE that says what a shared picture may carry. A picture leaves the club, so it is
 * read like anybody else's view of the runner: what they hid stays out, and a route has no start
 * and no finish. Every picture of a runner's numbers or route goes through here: the run card and
 * the week card (ShareSheet), a run card per pack (PackShareFlow), the week story, the year and
 * birthday stories, and the pack stories (api/pack-stories). A new one goes through here too.
 *
 *  - pace: no pace, and no time beside a distance either (km and time ARE the pace), no record
 *    times, no per-km or per-rep paces. The kilometres stay.
 *  - heart_rate: no average heart rate and no resting pulse.
 *  - calories: no calories.
 *
 * Which stats are hidden comes from the server (lib/share/mask-server.ts). Not known = hidden.
 */
export type ShareHidden = ReadonlySet<MaskedStat>;

/** The server's list as a set; anything that is not a list (not read, an older answer) hides everything. */
export function shareHiddenSet(raw: unknown): ShareHidden {
  return Array.isArray(raw) ? parseHiddenStats(raw) : new Set(MASKED_STATS);
}

/** The seven-day report as its card may print it. The numbers left out read as "this week has none". */
export function maskWeekReport<T extends Last7Report | null | undefined>(report: T, hidden: ShareHidden): T {
  if (!report || !hidden.size) return report;
  const pace = hidden.has('pace'), cal = hidden.has('calories'), hr = hidden.has('heart_rate');
  return {
    ...report,
    ...(pace ? { seconds: 0, paceSeconds: null } : {}),
    ...(cal ? { calories: 0 } : {}),
    ...(hr ? { restingHr: null } : {}),
    days: pace || cal
      ? report.days.map((d) => ({ ...d, ...(pace ? { seconds: 0 } : {}), ...(cal ? { calories: 0 } : {}) }))
      : report.days,
  } as T;
}

/**
 * The week story as it is played and shared: every slide of it is a picture to send. Sleep and the
 * resting pulse are never on it: its cards are the club's layout, and those two go on a picture only
 * when the runner taps them (the week card's editor, lib/reports/week-story.ts).
 *
 * `line`: the long run's line as the server cuts it now (lib/share/fresh-hidden.ts), null = none; absent = not asked, or not cut.
 */
export function maskWeekStory(story: WeekStory, hidden: ShareHidden, line?: LatLng[] | null): WeekStory {
  const pace = hidden.has('pace'), hr = hidden.has('heart_rate');
  type More = NonNullable<WeekStory['more']>['now'];
  const more = (m: More): More => ({ ...m, sleep: null, rhr: null, ...(hr ? { hr: null } : {}), ...(pace ? { seconds: 0 } : {}) });
  const long = story.long;
  const own = long?.route?.map(([lat, lng]) => ({ lat, lng }));
  const route = line !== undefined ? line : long?.routeCut ? own : sharePictureRoute(own);
  return {
    ...story,
    ...(story.more ? { more: { now: more(story.more.now), last: story.more.last && more(story.more.last) } } : {}),
    long: long && {
      ...long,
      ...(pace ? { kms: [], onPlan: 0 } : {}),
      route: route?.map((p) => [p.lat, p.lng] as [number, number]),
    },
    ...(pace ? {
      numbers: { ...story.numbers, seconds: 0, records: story.numbers.records.map((r) => ({ ...r, seconds: 0, previous: null })) },
      // Both workout slides are paces from top to bottom.
      quality: null, workouts: [], workout: null,
    } : {}),
  };
}

/** One runner's run on a pack's story. Hidden pace: the distance only, and it is left out of the pack's own pace. */
export function maskPackRun<R extends Pick<PackRun, 'dur' | 'pace' | 'laps' | 'hr'>>(run: R, hidden: ShareHidden): R {
  if (!hidden.size) return run;
  return {
    ...run,
    ...(hidden.has('pace') ? { dur: 0, pace: 0, laps: [] } : {}),
    ...(hidden.has('heart_rate') ? { hr: null } : {}),
  } as R;
}

/** The year story's slides that are a time over a distance (the app's `AnnualStory.paceSlides`). */
const PACE_SLIDES = ['moment', 'prs'];
/**
 * Whether a slide of the year story may be sent, as the app decides it. The poster is sent without
 * its race times and total hours, and the numbers slide without its hours or its calories (YearStory draws both from here).
 */
export function yearSlideShareable(key: string, hidden: ShareHidden): boolean {
  return !(hidden.has('pace') && PACE_SLIDES.includes(key));
}

/** A lost fix (0,0) is not a place on the way: counted as one, it would stand in for the real start. */
export function realPoints<P extends LatLng>(points: P[] | null | undefined): P[] | undefined {
  return points?.filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && (p.lat || p.lng));
}

/**
 * A route for a picture: without its first and last 200 m, or none when nothing is left of it. With the switch
 * `route_area_cut` on, the server sends the line already cut (`routeCut`, lib/share/picture-route.ts) and this is not used.
 */
export function sharePictureRoute<P extends LatLng>(points: P[] | null | undefined): P[] | null {
  return trimRouteEnds(realPoints(points));
}

/** The run for a picture without any line. Everything else on it stays. */
export function withoutLine(item: FeedItem): FeedItem {
  return item.activity ? { ...item, activity: { ...item.activity, routePreview: null, routeFull: null, hasRoute: false, routeCut: true } } : item;
}

/**
 * A run as its share card draws it. Only the picture's copy: the run's own screen keeps its time and
 * the whole track. The server has already blanked the paces of a run whose pace is hidden.
 */
export function maskShareItem(given: FeedItem): FeedItem {
  const item = given.paceHidden && given.activity
    ? { ...given, activity: { ...given.activity, duration: 0, movingDuration: null } }
    : given;
  const act = item.activity;
  // Cut on the server, by the runner's areas as well.
  if (act?.routeCut) return item;
  if (!act || (!act.routePreview && !act.routeFull)) return item;
  return { ...item, activity: { ...act, routePreview: sharePictureRoute(act.routePreview), routeFull: sharePictureRoute(act.routeFull) } };
}
