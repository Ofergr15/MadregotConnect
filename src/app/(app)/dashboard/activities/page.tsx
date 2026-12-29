'use client';

import { useEffect, useState, useMemo, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { RefreshCw, Activity, ChevronLeft, ChevronRight, Timer, Heart, Flame, Route, Mountain, TrendingUp, Plus } from 'lucide-react';
import { ActivityFeed } from '@/components/ActivityFeed';
// One shared row shape (this page had its own near-identical copy) — the feed
// card and the [activityId] detail page read the same fields off it.
import type { ActivityEntry } from '@/components/activity/types';
import { activityWeekStart, cn, formatWeekRange, israelDateAnchor, israelToday, MONDAY_WEEK, shiftWeekStart, SUNDAY_WEEK, weekStartDayOf, weekStartOn, type WeekStartDay } from '@/lib/utils';
import { useApi } from '@/lib/api';
import { useWeekPlan } from '@/lib/week-choice-client';
import { fetchActivities as fetchActivitiesScoped } from '@/lib/activities-client';
import { Spinner, BigStat, LoadError, PartialNote } from '@/components/ui';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { ManualActivitySheet } from '@/components/ManualActivitySheet';
import { appScrollTop } from '@/lib/app-scroll';
import { ProfileActivityFeed } from '@/components/profile/ProfileActivityFeed';
import { formatPace } from '@/lib/pace/format';

// Local-date ISO (YYYY-MM-DD). NOT toISOString(), which converts to UTC and
// shifts the day back in timezones ahead of UTC (Israel is +2/+3), throwing the
// week boundary and per-day bucketing off by one for early/late-hour users.
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Indexed by `Date.getDay()` (0=Sun), NOT by position in the strip. The bar
// labels are looked up from each day's own date, so they cannot drift from
// whichever weekday the week is anchored on. A positional Sunday-first list is
// what this was, and moving the anchor to Monday would have put every bar under
// the previous day's name and labelled today as yesterday — the exact bug
// `weekDayKeys` documents on the feed card, filed there by an athlete as
// "today's run didn't sync" while the run was visible a few pixels below.
const DAY_KEY_BY_WEEKDAY = ['daySun', 'dayMon', 'dayTue', 'dayWed', 'dayThu', 'dayFri', 'daySat'] as const;

/**
 * The week this screen shows, `offset` weeks back from now: the club's (Sunday to Saturday with the app's switch
 * `native_week_sun_sat`, owner's decision of 23.12.2026), like the feed, the boards and the profile. Without the switch
 * the ACTIVITY week (Monday), and what follows is why.
 *
 * It was the plan week (Sunday) until 2026-09-12, and that was the last screen
 * still on it after the two windows re-split on 2026-09-09 — which made this page
 * the only place in the app that counts kilometres over Sun–Sat. Every other km
 * surface (the feed's week card, the home dashboard, the leaderboard, standings,
 * volume history, profile stats, the weekly recap push) is Monday-anchored, so it
 * is also the only one that disagrees with what the athlete's own watch reports.
 *
 * Report 66cd0d25: the feed said 99.2 km and this page said 123.3 km for the same
 * week and the same rows, 24.1 km apart because one Sunday long run fell inside
 * one window and outside the other. Both figures were right. The reporter trusted
 * this screen, reasonably — it's the one that shows the day-by-day breakdown — so
 * the disagreement read as the feed being broken.
 *
 * This is a personal training log with no plan content on it: nothing here is
 * keyed to `weekly_plans.week_start_date`, so nothing here needs the Sunday week.
 * It almost certainly inherited Sunday from the three weeks (2026-08-21 to
 * 2026-09-09) when both helpers WERE Sunday, and simply never moved back.
 *
 * `israelDateAnchor` rather than a bare `new Date()` — see `planWeekStartOf`.
 */
function getCurrentActivityWeek(offset: number, startDay: WeekStartDay = MONDAY_WEEK): string {
  return shiftWeekStart(weekStartOn(israelDateAnchor(), startDay), offset);
}

/**
 * How long the two provider syncs get before the button gives up on them.
 *
 * Both routes declare `maxDuration = 300`, so the server side is allowed to take
 * five minutes; but nothing was allowed to end the spinner except those two
 * fetches settling, and a fetch is not guaranteed to settle at all. An iOS PWA
 * resumed from the background is the case that bites: the request the suspended
 * page had in flight is neither delivered nor rejected, so "מסנכרן..." stayed on
 * screen until the app was force-quit (report 331bc0c7). A single athlete's sync
 * is a handful of Garmin/Strava pages, so 90s is already generous — and the point
 * is that the button's release is now unconditional rather than that the number
 * is exactly right.
 */
const SYNC_TIMEOUT_MS = 90_000;

/**
 * What the last sync attempt did, so the button can report back.
 *
 * The other half of 331bc0c7 — "ולא משנה את הסטטוס" — was literal: the page's only
 * sync feedback was a `lastSyncTime` string handed to <ActivityFeed>, which
 * declared the prop and never destructured it. Nothing rendered it, so a
 * successful sync looked exactly like a sync that did nothing, and a failed one
 * looked the same again — the catch was a silent one. It also could not have
 * worked where it was: ActivityFeed returns the empty-state card for a week with
 * no activities, which is precisely the week you tap Sync on.
 */
type SyncStatus =
  | { kind: 'new'; count: number; at: string }
  | { kind: 'upToDate'; at: string }
  | { kind: 'failed' }
  | { kind: 'reconnect'; provider: 'garmin' | 'strava' }
  | { kind: 'timeout' };

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function ActivitiesPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const t = useTranslations('activities');
  const locale = useLocale();
  const [activities, setActivities] = useState<ActivityEntry[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  // The week `activities` was read for, and whether the last read failed: a week that was not read is not a week of zeros.
  const [readWeek, setReadWeek] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  const [weekOffset, setWeekOffsetState] = useState(() => {
    const w = searchParams.get('week');
    return w ? parseInt(w, 10) : 0;
  });
  const [isCoach, setIsCoach] = useState(false);
  const [athleteId, setAthleteId] = useState<string | null>(null);
  const [showManualEntry, setShowManualEntry] = useState(false);
  // Bumped after a sync or a manual run so the runner's feed reads again.
  const [feedRound, setFeedRound] = useState(0);
  // Which day's tooltip is shown by TAP (touch has no :hover) — independent of
  // the CSS-only `group-hover` still driving the desktop/mouse experience.
  const [tappedDay, setTappedDay] = useState<number | null>(null);

  // Pull-to-refresh (swipe down at the top of the page) — mirrors the sync
  // gesture users expect on a native activity feed, alongside the existing
  // manual Sync button. Passive touch tracking only (no preventDefault, which
  // React 17+ makes a no-op on touchmove) — armed only when already scrolled
  // to the top, so the native rubber-band and this indicator move together.
  const [pullDistance, setPullDistance] = useState(0);
  const pullStartYRef = useRef<number | null>(null);
  const PULL_THRESHOLD = 64;
  const PULL_MAX = 96;

  const setWeekOffset = (val: number | ((prev: number) => number)) => {
    setWeekOffsetState(prev => {
      const next = typeof val === 'function' ? val(prev) : val;
      const params = new URLSearchParams(window.location.search);
      if (next === 0) params.delete('week');
      else params.set('week', String(next));
      const qs = params.toString();
      router.replace(`/dashboard/activities${qs ? `?${qs}` : ''}`, { scroll: false });
      return next;
    });
  };

  // The member's own week, as they chose it on the profile (WeekStartSetting) —
  // the same choice the feed's highlight card, the profile and the summary already
  // follow. This screen stayed Monday–Sunday, so for a Sunday-week member its weekly
  // km disagreed with the card above the feed: report 66cd0d25's mismatch again,
  // for the members who had asked for the other week. A coach looking at the whole
  // club stays on Monday, like every other multi-athlete screen. Same SWR key as the
  // profile, so this is a cache read, not a new request.
  const { data: meData } = useApi<{ athlete?: { weekStartDay?: WeekStartDay } }>(
    !isCoach && athleteId ? `/api/athletes/me?id=${encodeURIComponent(athleteId)}` : null,
    { revalidateOnFocus: false },
  );
  const weekPlan = useWeekPlan();
  const startDay: WeekStartDay = weekPlan ? SUNDAY_WEEK : isCoach ? MONDAY_WEEK : weekStartDayOf(meData?.athlete?.weekStartDay);

  // Hoisted above the effects because the fetch is now scoped to this week, so
  // the week is an input to it rather than something only the render needs.
  const weekStartDate = getCurrentActivityWeek(weekOffset, startDay);
  const shownWeek = useRef(weekStartDate);
  shownWeek.current = weekStartDate;
  /** An answer for a week the coach has left is dropped. */
  const showWeek = async (week: string, res: Response) => {
    const rows = res.ok ? (await res.json())?.activities : null;
    if (week !== shownWeek.current) return;
    if (!Array.isArray(rows)) { setUnread(true); return; }
    setActivities(rows); setReadWeek(week); setUnread(false);
  };

  useEffect(() => {
    const coachEmail = localStorage.getItem('coach_email');
    const storedAthleteId = localStorage.getItem('athlete_id');
    setIsCoach(!!coachEmail);
    setAthleteId(storedAthleteId);

    // Legacy deep link from every "🏃 X finished a run" push sent before the
    // link was fixed: those rows point here with ?kudos=<activityId>. This page
    // can't show the run — filteredActivities below narrows to the viewer's OWN
    // activities for a non-coach — so hand it to the feed, which can. Thousands
    // of those rows are already in athletes' notification history.
    const legacyKudos = searchParams.get('kudos');
    if (legacyKudos) {
      router.replace(`/feed?activity=${encodeURIComponent(legacyKudos)}`);
      return;
    }

    // Deep link from ConnectDataSourcePopup's "log manually instead" option.
    if (searchParams.get('logManual') === '1') {
      setShowManualEntry(true);
      const params = new URLSearchParams(window.location.search);
      params.delete('logManual');
      const qs = params.toString();
      router.replace(`/dashboard/activities${qs ? `?${qs}` : ''}`, { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-fetch when the user pages to another week. Each week is one small request
  // now, so this is cheaper than the single 16 MB response it replaces even after
  // several taps of the arrows.
  useEffect(() => {
    if (weekPlan === null) return; // which week is not known yet: the page is still loading
    fetchActivities(weekStartDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStartDate, weekPlan === null]);

  // This screen shows exactly ONE week at a time, so it asks for exactly one
  // week. It used to ask for the newest 200 activities with `includeGps: true`
  // and filter down client-side, which was wrong twice over:
  //
  //  - Size. gps_points is a full per-run lat/lng trace. Measured on this page:
  //    16 MB in a single response — 200 rows × ~80 KB — to render the seven days
  //    the user can actually see. On a phone over cellular that is the difference
  //    between a screen and a stall. ActivityFeed does prefer an inlined route
  //    when one is there, but it already has the lazy per-card
  //    /api/activities/details path for rows synced before GPS was persisted, and
  //    a collapsed card doesn't draw a map at all — so the trace is only ever
  //    needed for the ONE card someone expands, which fetches details anyway.
  //  - Correctness. "The newest 200" is not "the week you're looking at". For a
  //    coach those 200 rows are club-wide and cover roughly two weeks at this
  //    club's volume, so paging back a month showed an empty week with no
  //    explanation. A window can't be truncated that way.
  //  - Shape (decision 28.11, task 102): `listOnly` — no `splits`/`laps` per row
  //    (~60% of this screen's bytes). The one expanded card gets its splits from
  //    /api/activities/details and holds a splits skeleton until then
  //    (ActivityDetailBody), so nothing jumps.
  const fetchActivities = async (weekStart: string) => {
    setLoading(true);
    try {
      // `until` is exclusive, so it's the first day AFTER the week being shown.
      const end = new Date(weekStart + 'T00:00:00');
      end.setDate(end.getDate() + 7);
      const res = await fetchActivitiesScoped({ since: weekStart, until: iso(end), listOnly: true, planKind: true });
      await showWeek(weekStart, res);
    } catch { if (weekStart === shownWeek.current) setUnread(true); }
    finally { if (weekStart === shownWeek.current) setLoading(false); }
  };

  const syncNow = async (signal: AbortSignal): Promise<SyncStatus> => {
    const id = athleteId || localStorage.getItem('athlete_id');
    if (!id) throw new Error('No athlete');
    // Fire both — each route no-ops gracefully ({synced:0}) if this athlete
    // isn't connected to that source, so this works regardless of whether
    // they're on Garmin, Strava, or both.
    const syncHeaders = await bearerHeaders();
    const settled = await Promise.allSettled(
      ['/api/strava/sync-activities', '/api/garmin/sync-activities'].map(url =>
        fetch(url, { method: 'POST', headers: syncHeaders, body: JSON.stringify({ athleteId: id }), signal }),
      ),
    );

    // Only envelope-level trouble counts as a failure here. Each route also
    // reports a per-athlete `results[].error`, but it uses that field for
    // non-failures too ("No runs. Types found: cycling") — keying off it would
    // tell someone who went for a bike ride that their sync broke. The one
    // per-athlete signal read is `authFailed`: a dead credential used to come back
    // as "up to date", and the member kept waiting for runs that could never arrive.
    let synced = 0;
    let failed = false;
    let reconnect: 'garmin' | 'strava' | null = null;
    const providers = ['strava', 'garmin'] as const;
    for (const [i, outcome] of settled.entries()) {
      if (outcome.status === 'rejected' || !outcome.value.ok) { failed = true; continue; }
      const body = await outcome.value.json().catch(() => null);
      if (!body || body.error) { failed = true; continue; }
      synced += typeof body.synced === 'number' ? body.synced : 0;
      const rows: Array<{ athleteId?: string; authFailed?: boolean }> = Array.isArray(body.results) ? body.results : [];
      if (rows.some(r => r.athleteId === id && r.authFailed)) reconnect ??= providers[i];
    }

    // Same window as the plain fetch — a sync that pulled in new runs still
    // only needs to refresh the week on screen.
    const end = new Date(weekStartDate + 'T00:00:00');
    end.setDate(end.getDate() + 7);
    const res = await fetchActivitiesScoped({ since: weekStartDate, until: iso(end), listOnly: true, planKind: true });
    await showWeek(weekStartDate, res);

    // New rows win over a failure on the other provider: if Strava returned two
    // runs and Garmin 500'd, something did arrive and saying "sync failed" would
    // be the more misleading of the two.
    const at = new Date().toLocaleTimeString(locale === 'he' ? 'he-IL' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    });
    if (synced > 0) return { kind: 'new', count: synced, at };
    if (reconnect) return { kind: 'reconnect', provider: reconnect };
    if (failed) return { kind: 'failed' };
    return { kind: 'upToDate', at };
  };

  const syncAndFetch = async () => {
    setSyncing(true);
    setSyncStatus(null);
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Raced rather than just passed as a `signal`, because aborting the fetches
      // is not enough to guarantee the button comes back: `bearerHeaders()` is
      // awaited BEFORE them and takes auth-js's session lock, which an iOS PWA
      // returning from the background can leave held. Whatever stalls, the race
      // settles and `finally` releases the spinner.
      const status = await Promise.race([
        syncNow(abort.signal),
        new Promise<SyncStatus>(resolve => {
          timer = setTimeout(() => {
            abort.abort();
            resolve({ kind: 'timeout' });
          }, SYNC_TIMEOUT_MS);
        }),
      ]);
      setSyncStatus(status);
      if (status.kind === 'new') setFeedRound((n) => n + 1);
    } catch {
      // An abort lands here too (via syncNow's rejected fetch) — same message
      // either way, since both mean "we don't know that anything was pulled".
      setSyncStatus({ kind: 'failed' });
    } finally {
      clearTimeout(timer);
      setSyncing(false);
    }
  };

  const handlePullStart = (e: React.TouchEvent) => {
    if (syncing || appScrollTop() > 0) return;
    pullStartYRef.current = e.touches[0].clientY;
  };
  const handlePullMove = (e: React.TouchEvent) => {
    if (pullStartYRef.current == null) return;
    if (appScrollTop() > 0) { pullStartYRef.current = null; setPullDistance(0); return; }
    const delta = e.touches[0].clientY - pullStartYRef.current;
    setPullDistance(delta > 0 ? Math.min(delta * 0.5, PULL_MAX) : 0);
  };
  const handlePullEnd = async () => {
    if (pullStartYRef.current == null) return;
    pullStartYRef.current = null;
    if (pullDistance >= PULL_THRESHOLD) {
      setPullDistance(PULL_THRESHOLD);
      await syncAndFetch();
    }
    setPullDistance(0);
  };

  // Filter activities by role
  const filteredActivities = useMemo(() => {
    if (!isCoach && athleteId) return activities.filter(a => a.athlete_id === athleteId);
    return activities;
  }, [activities, isCoach, athleteId]);

  // Compute weekly data based on current weekOffset (weekStartDate is hoisted
  // above the effects, since the fetch is scoped to it now).
  const weekLabel = formatWeekRange(weekStartDate, locale);

  const weekData = useMemo(() => {
    const start = new Date(weekStartDate + 'T00:00:00');

    // Membership by week key, not by comparing instants. `start_time` holds the
    // watch's LOCAL wall clock in a timestamptz (Convention A — see lib/utils),
    // so `new Date(a.start_time)` in an Israel browser reads it three hours later
    // than it happened: a run starting at 21:30 fell out of the week's last day
    // and off the header total, while the day strip below — which buckets on the
    // string, correctly — still drew its bar. Same helper the summary API uses.
    const weekActivities = filteredActivities.filter(
      a => activityWeekStart(a.start_time, startDay) === weekStartDate,
    );

    const daily = Array.from({ length: 7 }, (_, i) => {
      const date = new Date(start);
      date.setDate(start.getDate() + i);
      const dateStr = iso(date);
      const dayActs = weekActivities.filter(a => a.start_time.startsWith(dateStr));
      return {
        dayKey: DAY_KEY_BY_WEEKDAY[date.getDay()],
        date: dateStr,
        distance: dayActs.reduce((s, a) => s + a.distance / 1000, 0),
        runs: dayActs.length,
        duration: dayActs.reduce((s, a) => s + a.duration, 0),
        perActivity: dayActs.map(a => a.distance / 1000),
      };
    });

    const totalKm = weekActivities.reduce((s, a) => s + a.distance / 1000, 0);
    const totalRuns = weekActivities.length;
    const totalDuration = weekActivities.reduce((s, a) => s + a.duration, 0);
    const avgPace = totalKm > 0 ? Math.round(totalDuration / totalKm) : null;
    const totalCalories = weekActivities.reduce((s, a) => s + (a.calories || 0), 0);
    const avgHR = weekActivities.filter(a => a.average_hr).length > 0
      ? Math.round(weekActivities.reduce((s, a) => s + (a.average_hr || 0), 0) / weekActivities.filter(a => a.average_hr).length)
      : null;
    const totalElevation = weekActivities.reduce((s, a) => s + (a.elevation_gain || 0), 0);

    return { daily, totalKm, totalRuns, totalDuration, avgPace, totalCalories, avgHR, totalElevation, weekActivities };
  }, [filteredActivities, weekStartDate, startDay]);

  const maxDist = Math.max(...weekData.daily.map(d => d.distance), 1);

  // ═══ A RUNNER: "הריצות שלי" (Ofer, 2026-10-19) — the feed, with my runs only ═══
  // The same FeedCard the club feed draws (map, plan verdict, likes, comments), so a
  // run looks the same here as everywhere else. The week tiles and the per-day bars
  // stay for coaches, who read the whole club's week on this screen.
  if (!isCoach && athleteId) {
    return (
      <div
        className="min-h-[calc(100dvh-9.25rem)]"
        onTouchStart={handlePullStart}
        onTouchMove={handlePullMove}
        onTouchEnd={handlePullEnd}
      >
        <div
          className="flex items-center justify-center overflow-hidden transition-[height,opacity] duration-150"
          style={{ height: pullDistance, opacity: Math.min(pullDistance / PULL_THRESHOLD, 1) }}
        >
          <Spinner size={22} />
        </div>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h1 className="text-2xl font-black text-ink-900">{t('myRunsTitle')}</h1>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowManualEntry(true)}
              aria-label={t('logActivity')}
              className="flex h-11 w-11 items-center justify-center rounded-xl bg-card text-brand-600 shadow-sm active:scale-[0.95]"
            >
              <Plus className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={syncAndFetch}
              disabled={syncing}
              aria-label={syncing ? t('syncing') : t('sync')}
              className="flex h-11 w-11 items-center justify-center rounded-xl bg-card text-brand-600 shadow-sm active:scale-[0.95] disabled:opacity-60"
            >
              <RefreshCw className={cn('h-5 w-5', syncing && 'animate-spin')} />
            </button>
          </div>
        </div>
        {!syncing && syncStatus && (
          <p
            role="status"
            className={cn('-mt-1 mb-3 text-xs', syncStatus.kind === 'failed' || syncStatus.kind === 'timeout' || syncStatus.kind === 'reconnect' ? 'text-accent-red' : 'text-ink-400')}
          >
            {syncStatus.kind === 'new'
              ? t('syncedNew', { count: syncStatus.count, time: syncStatus.at })
              : syncStatus.kind === 'upToDate'
                ? t('syncUpToDate', { time: syncStatus.at })
                : syncStatus.kind === 'timeout'
                  ? t('syncTimedOut')
                  : syncStatus.kind === 'reconnect'
                    ? t('syncReconnect', { provider: syncStatus.provider })
                    : t('syncFailed')}
          </p>
        )}
        <ProfileActivityFeed key={feedRound} athleteId={athleteId} runsOnly />
        <ManualActivitySheet
          open={showManualEntry}
          onOpenChange={setShowManualEntry}
          athleteId={athleteId}
          onSaved={() => setFeedRound((n) => n + 1)}
        />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <Spinner size={40} />
      </div>
    );
  }

  return (
    // dvh and 9.25rem — see the same wrapper on the weekly planner. `100vh` is the
    // URL-bar-hidden height on iOS, and 6rem doesn't cover the 56px header plus
    // the shell's pt-5 plus the 72px tab bar this sits between.
    <div
      className="min-h-[calc(100dvh-9.25rem)] flex flex-col"
      onTouchStart={handlePullStart}
      onTouchMove={handlePullMove}
      onTouchEnd={handlePullEnd}
    >
      {/* Pull-to-refresh affordance — grows with the swipe, spins while the
          pulled-triggered syncAndFetch() runs. */}
      <div
        className="flex items-center justify-center overflow-hidden transition-[height,opacity] duration-150"
        style={{ height: pullDistance, opacity: Math.min(pullDistance / PULL_THRESHOLD, 1) }}
      >
        <Spinner size={22} />
      </div>

      {/* HEADER BAR — softened toward an iOS large-title nav bar rather than a
          dense web toolbar (subtle hairline, no hard full-weight border). */}
      <div className="border-b border-page/50 bg-page/50 px-4 sm:px-6 py-4">
        {/* flex-wrap: title + week-nav + Log Activity/Sync don't all fit on
            one row at real phone widths (~390px) — without wrap, the actions
            group renders off-screen entirely, not just visually cramped. */}
        <div className="flex flex-wrap items-center justify-between gap-y-2 max-w-7xl mx-auto">
          <div className="flex items-center gap-4">
            <Activity className="h-5 w-5 text-brand-600" />
            <h1 className="text-lg font-semibold text-ink-700">{t('title')}</h1>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3">
            {/* Icon-only, so the label is the whole accessible name — the audit
                found both of these chevrons with none at all. */}
            <button
              onClick={() => setWeekOffset(o => o - 1)}
              aria-label={t('previousWeek')}
              className="flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page active:scale-[0.92] transition-all"
            >
              <ChevronLeft className="h-5 w-5 rtl:rotate-180" />
            </button>

            <div className="text-center min-w-[140px] sm:min-w-[180px]">
              <p className="text-sm font-medium text-ink-700">{weekLabel}</p>
              <p className="text-xs text-ink-400">
                {weekOffset === 0 ? t('thisWeek') : weekOffset === -1 ? t('lastWeek') : ''}
              </p>
            </div>

            <button
              onClick={() => setWeekOffset(o => Math.min(o + 1, 0))}
              aria-label={t('nextWeek')}
              className={cn(
                "flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg transition-all",
                weekOffset >= 0 ? "text-ink-900 cursor-not-allowed" : "text-ink-400 hover:text-ink-900 hover:bg-page active:scale-[0.92]"
              )}
              disabled={weekOffset >= 0}
            >
              <ChevronRight className="h-5 w-5 rtl:rotate-180" />
            </button>

            {weekOffset !== 0 && (
              <button
                onClick={() => setWeekOffset(0)}
                className="text-xs text-brand-600 hover:text-brand-700 active:scale-95 transition-transform ms-1 min-h-[44px] px-1"
              >
                {t('current')}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {athleteId && (
              <button
                onClick={() => setShowManualEntry(true)}
                className="flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg text-sm font-semibold text-ink-500 border border-page hover:border-ink-300 hover:text-ink-900 active:scale-[0.97] transition-all"
              >
                <Plus className="h-4 w-4" />
                {t('logActivity')}
              </button>
            )}
            <button
              onClick={syncAndFetch}
              disabled={syncing}
              className="flex items-center gap-2 px-4 min-h-[44px] rounded-lg text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 active:scale-[0.97] transition-all disabled:opacity-50"
            >
              <RefreshCw className={cn("h-4 w-4", syncing && "animate-spin")} />
              {syncing ? t('syncing') : t('sync')}
            </button>
          </div>

          {/* What the last tap actually did. `w-full` inside the wrapping row puts
              it on its own line under the actions, and `text-end` lands it under
              the Sync button in both directions. Kept here rather than inside
              <ActivityFeed> because the feed renders its empty-state card instead
              of any of this for a week with no runs. */}
          {!syncing && syncStatus && (
            <p
              className={cn(
                'w-full text-2xs text-end',
                syncStatus.kind === 'failed' || syncStatus.kind === 'timeout' || syncStatus.kind === 'reconnect'
                  ? 'text-accent-red'
                  : 'text-ink-400',
              )}
              // Announced, because the whole complaint was that tapping the button
              // told you nothing — and a screen-reader user gets even less from a
              // spinner that stops.
              role="status"
            >
              {syncStatus.kind === 'new'
                ? t('syncedNew', { count: syncStatus.count, time: syncStatus.at })
                : syncStatus.kind === 'upToDate'
                  ? t('syncUpToDate', { time: syncStatus.at })
                  : syncStatus.kind === 'timeout'
                    ? t('syncTimedOut')
                    : syncStatus.kind === 'reconnect'
                      ? t('syncReconnect', { provider: syncStatus.provider })
                      : t('syncFailed')}
            </p>
          )}
        </div>
      </div>

      {/* CONTENT */}
      {unread && readWeek !== weekStartDate ? <LoadError onRetry={() => { void fetchActivities(weekStartDate); }} /> : (
      <div className="flex-1 px-6 py-6 max-w-7xl mx-auto w-full space-y-5">
        {unread && <PartialNote onRetry={() => { void fetchActivities(weekStartDate); }} />}

        {/* Hero Stats — one shared BigStat for the number+label pattern,
            matching StatisticsScreen instead of four hand-rolled copies. */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative overflow-hidden bg-gradient-to-br from-brand-600/15 to-brand-600/5 rounded-2xl p-5 border border-brand-600/20">
            <div className="absolute -top-4 -right-4 w-20 h-20 bg-brand-600/10 rounded-full blur-2xl" />
            <Route className="h-5 w-5 text-brand-600 mb-3" />
            <BigStat
              className="items-start text-start"
              valueClassName="text-2xl sm:text-4xl text-ink-700"
              value={weekData.totalKm > 0 ? weekData.totalKm.toFixed(1) : '—'}
              label={`${t('km')} · ${weekData.totalRuns} ${weekData.totalRuns !== 1 ? t('runs') : t('run')}`}
            />
          </div>
          <div className="relative overflow-hidden bg-card/50 rounded-card p-5 border border-page/30">
            <Timer className="h-5 w-5 text-band-2-ink mb-3" />
            <BigStat
              className="items-start text-start"
              valueClassName="text-2xl sm:text-4xl text-ink-700"
              value={weekData.totalDuration > 0 ? formatDuration(weekData.totalDuration) : '\u2014'}
              label={t('totalTime')}
            />
          </div>
          <div className="relative overflow-hidden bg-card/50 rounded-card p-5 border border-page/30">
            <TrendingUp className="h-5 w-5 text-accent-600 mb-3" />
            <BigStat
              className="items-start text-start"
              valueClassName="text-2xl sm:text-4xl text-ink-700"
              value={(
                <>
                  {weekData.avgPace ? formatPace(weekData.avgPace) : '\u2014'}
                  <span className="text-lg font-medium text-ink-400 ms-0.5">{t('perKm')}</span>
                </>
              )}
              label={t('avgPace')}
            />
          </div>
          <div className="relative overflow-hidden bg-card/50 rounded-card p-5 border border-page/30">
            <Heart className="h-5 w-5 text-accent-red mb-3" />
            <BigStat
              className="items-start text-start"
              valueClassName="text-2xl sm:text-4xl text-ink-700"
              value={(
                <>
                  {weekData.avgHR || '\u2014'}
                  {/* Smaller than the pace card's unit on purpose: "/km" is three
                      characters but bpm spells out as "\u05e4\u05e2\u05d9\u05de\u05d5\u05ea/\u05d3\u05e7\u05d4", and at text-lg
                      the number plus the unit came to 139px inside a 130px card on
                      a 320px phone \u2014 the card clips, so the unit read "\u05e4\u05e2\u05d9\u05de\u05d5". */}
                  <span className="text-xs sm:text-lg font-medium text-ink-400 ms-0.5">{t('bpm')}</span>
                </>
              )}
              label={t('avgHeartRate')}
            />
          </div>
        </div>

        {/* Daily Volume Chart */}
        <div className="bg-card/30 rounded-card border border-page/20 p-5">
          {/* Wrap rather than squeeze: with both calories and elevation present
              there is no room left for the heading on a 320px phone, and it was
              breaking "נפח יומי" onto two lines mid-title. */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-5">
            <h3 className="shrink-0 text-sm font-bold text-ink-700">{t('dailyVolume')}</h3>
            <div className="flex items-center gap-4 text-xs text-ink-400">
              {weekData.totalCalories > 0 && (
                <span className="flex items-center gap-1.5"><Flame className="h-3.5 w-3.5 text-band-3" />{weekData.totalCalories.toLocaleString()} {t('cal')}</span>
              )}
              {weekData.totalElevation > 0 && (
                <span className="flex items-center gap-1.5"><Mountain className="h-3.5 w-3.5 text-accent-600" />{Math.round(weekData.totalElevation)}m</span>
              )}
            </div>
          </div>
          <div className="flex items-end gap-1.5 sm:gap-3 h-36 sm:h-44">
            {weekData.daily.map((d, i) => {
              const isToday = d.date === israelToday();
              const hasMultiple = d.perActivity.length > 1;
              const barH = maxDist > 0 ? (d.distance / maxDist) * 100 : 0;
              const tapped = tappedDay === i;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => d.distance > 0 && setTappedDay(t => (t === i ? null : i))}
                  className="flex-1 flex flex-col items-center h-full group relative"
                >
                  {/* Tooltip — shown on hover (desktop) OR tap (touch, no :hover) */}
                  {d.distance > 0 && (
                    <div className={cn(
                      'absolute -top-10 left-1/2 -translate-x-1/2 bg-page border border-ink-300 text-ink-700 text-xs font-bold px-3 py-1.5 rounded-xl transition-opacity whitespace-nowrap z-10 shadow-xl',
                      tapped ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    )}>
                      {d.distance.toFixed(1)} {t('km')}{hasMultiple ? ` · ${d.perActivity.length} ${t('runs')}` : ''}
                    </div>
                  )}
                  {/* Bar */}
                  <div className="flex-1 w-full flex items-end justify-center">
                    {hasMultiple ? (
                      <div className="flex gap-0.5 items-end w-full max-w-[28px] sm:max-w-[40px]" style={{ height: `${Math.max(barH, 8)}%` }}>
                        {d.perActivity.map((km, j) => {
                          const segH = d.distance > 0 ? (km / d.distance) * 100 : 0;
                          return (
                            <div
                              key={j}
                              className={cn(
                                'flex-1 rounded-t-lg transition-all duration-200',
                                // The second segment's hover lightens the orange
                                // (band 3 has no lighter step of its own, so it
                                // lightens against the white card instead).
                                j === 0 ? 'bg-brand-600 group-hover:bg-[#5b54ff] group-hover:shadow-lg group-hover:shadow-brand-600/20' : 'bg-band-3 group-hover:bg-band-3/80',
                              )}
                              style={{ height: `${Math.max(segH, 25)}%` }}
                            />
                          );
                        })}
                      </div>
                    ) : (
                      <div
                        className={cn(
                          'w-full max-w-[24px] sm:max-w-[36px] rounded-t-xl transition-all duration-200',
                          d.distance > 0 ? 'bg-brand-600/80 group-hover:bg-brand-700 group-hover:shadow-lg group-hover:shadow-brand-600/20' : 'bg-page/30',
                          isToday && d.distance > 0 && 'ring-2 ring-brand-600/50 bg-brand-600'
                        )}
                        style={{ height: `${Math.max(barH, d.distance > 0 ? 10 : 3)}%` }}
                      />
                    )}
                  </div>
                  {/* Label */}
                  <div className="mt-3 text-center">
                    <p className={cn(
                      'text-xs font-bold',
                      isToday ? 'text-brand-600' : d.distance > 0 ? 'text-ink-700' : 'text-ink-400'
                    )}>
                      {t(d.dayKey)}
                    </p>
                    <p className={cn(
                      'text-2xs tabular-nums mt-0.5 font-medium',
                      d.distance > 0 ? 'text-ink-400' : 'text-ink-900'
                    )}>
                      {d.distance > 0 ? d.distance.toFixed(1) : '\u2014'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Activity Feed */}
        <ActivityFeed
          activities={weekData.weekActivities}
          syncing={syncing}
          myAthleteId={athleteId}
          isStaff={isCoach}
        />
      </div>
      )}

      {athleteId && (
        <ManualActivitySheet
          open={showManualEntry}
          onOpenChange={setShowManualEntry}
          athleteId={athleteId}
          onSaved={() => fetchActivities(weekStartDate)}
        />
      )}
    </div>
  );
}
