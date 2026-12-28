'use client';

import { Fragment, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { PenSquare, MessageSquare, AlertCircle, LogIn, Star, X } from 'lucide-react';
import { getSupabase } from '@/lib/supabase/client';
import { isViewingPerson } from '@/lib/view-as-person';
import { useTranslations, useFormatter } from 'next-intl';
import { cn, dayKeyRelation, dayKeyToDate, feedDayKey, resolveGroup } from '@/lib/utils';
import { useNavIdentity } from '@/lib/nav-items';
import { useApi } from '@/lib/api';
import { markAppReady } from '@/lib/app-ready';
import { useFeatureKnown } from '@/lib/features/use-feature';
import { noteAreaCut, readSavedFeedPage, releaseMaps, saveFeedPage, type FeedPage as SavedPage } from '@/lib/feed/feed-cache';
import { fetchFeed, deletePost, fetchFeedItem, fetchFeedItemByActivity, FEED_PAGE_SIZE, takePrimedFeedPage } from '@/lib/feed-client';
import { feedFocusFromParams } from '@/lib/feed/deep-link';
import { FAVORITES_SQUAD, MINE_SQUAD } from '@/lib/feed/squad-filter';
import { FeedCard } from '@/components/FeedCard';
import { FeedCommentSheet } from '@/components/FeedCommentSheet';
import { FeedComposer } from '@/components/FeedComposer';
import { FeedAvatar } from '@/components/FeedAvatar';
import { FeedHighlightCard } from '@/components/FeedHighlightCard';
import { PodiumCard } from '@/components/podium/PodiumCard';
import { GroupRunCard } from '@/components/GroupRunCard';
import { groupFeedItems } from '@/lib/feed/group-runs';
import { SquadStandings } from '@/components/SquadStandings';

/**
 * "מלחמת הדבוקות" in the feed — hidden for now at Ofer's request (2026-10-17), to come
 * back later. One flag rather than a deletion, so bringing it back is flipping this.
 */
import { SHOW_SQUAD_STANDINGS } from '@/lib/records/board';
import { UpcomingEvents } from '@/components/UpcomingEvents';
import { SetupNudgeCard } from '@/components/onboarding/SetupNudgeCard';
import { useSetupCohort } from '@/lib/setup/use-cohort';
import { PushDeadBanner } from '@/components/PushDeadBanner';
import { GarminReauthBanner } from '@/components/GarminReauthBanner';
import { WeekSummaryCard } from '@/components/feed/WeekSummaryCard';
import { QualitySessionRow } from '@/components/feed/QualitySessionRow';
import { NextSessionCard } from '@/components/feed/NextSessionCard';
import { WeekWatchCard } from '@/components/feed/WeekWatchCard';
import { QuietBoundary } from '@/components/QuietBoundary';
import { PackStrip } from '@/components/feed/PackStrip';
import { ComposeFab } from '@/components/feed/ComposeFab';
import { WhatsNewAutoSheet } from '@/components/whats-new/WhatsNewSheet';
import { OnboardingTestReset } from '@/components/onboarding/OnboardingTestReset';
import { EmptyState, Button, SkeletonList, Spinner } from '@/components/ui';
import { GoalRaceBanner } from '@/components/GoalRaceBanner';
import { CelebrationStories } from '@/components/feed/CelebrationStories';
import { PinnedFrame } from '@/components/feed/PinnedPosts';
import { RunTogetherStrip } from '@/components/run-together/FeedStrip';
import { StaffSessionPhotos } from '@/components/feed/StaffSessionPhotos';
import { PlanDeadlineCard } from '@/components/plan-deadline/PlanDeadlineCard';
import { useQualitySessionAccess } from '@/lib/quality-session/use-access';
import { ClubUpdatesCard } from '@/components/club-updates/ClubUpdatesCard';
import { toCelebration } from '@/lib/feed/celebration';
import { BirthdayYearCard, AnnualStoryCard } from '@/components/birthday/BirthdayYearCard';
import type { FeedItem } from '@/lib/feed/project';
import type { FeedComment } from '@/lib/feed/comments';
import { appScrollTop, scrollAppToTop } from '@/lib/app-scroll';
import { getFeedScope, isDefaultScope, resetFeedScope, setFeedScope, useFeedScope } from '@/lib/feed/scope-store';
import { cachedScope, loadScope, outdated, rememberScope, scopeKey } from '@/lib/feed/scope-cache';
import { appendFeedPage } from '@/lib/feed/pagination';

const PAGE_SIZE = FEED_PAGE_SIZE;

/**
 * The filter chips above the list. `types` is empty for "everything"; the rest
 * map onto GET /api/feed's whitelisted `types` param so the narrowing happens in
 * the query. Filtering an already-fetched page client-side would show nothing
 * whenever the newest 20 items are all runs — which on an active club is most
 * days.
 */
const FILTERS = [
  { key: 'all', labelKey: 'filterAll', types: [] },
  { key: 'runs', labelKey: 'filterRuns', types: ['activity'] },
  { key: 'social', labelKey: 'filterSocial', types: ['post', 'achievement', 'announcement', 'new_plan'] },
] as const satisfies ReadonlyArray<{ key: string; labelKey: string; types: readonly string[] }>;

type FilterKey = (typeof FILTERS)[number]['key'];




/**
 * A date rule between days, so a long scroll reads as "Today / Yesterday /
 * Tuesday 2 September" instead of one undifferentiated stack of cards. The label
 * goes through the locale formatter rather than the hardcoded en-US of
 * `formatActivityDate`, so a Hebrew reader gets Hebrew weekdays.
 */
function DayHeading({ dayKey }: { dayKey: string }) {
  const t = useTranslations('feed');
  const format = useFormatter();
  const relation = dayKeyRelation(dayKey);
  const label =
    relation === 'today'
      ? t('dayToday')
      : relation === 'yesterday'
        ? t('dayYesterday')
        // The key is a bare calendar day; read it back in UTC or a browser west
        // of Greenwich lands on the day before.
        : format.dateTime(dayKeyToDate(dayKey), {
            weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
          });

  return (
    <div className="flex items-center gap-3 pt-1">
      <span className="text-xs font-semibold text-ink-400">{label}</span>
      <span className="h-px flex-1 bg-ink-300/40" />
    </div>
  );
}

// Last successfully loaded first page, kept in module scope (survives
// client-side navigation away and back, unlike component state). Feed's own
// fetch requires a real Supabase JWT (see feed-client.ts), so it can't go
// through useApi's shared x-user-email-based cache like the other pages —
// this is the same "instant paint from last-seen data" win without fighting
// that auth model. Purely a seed for initial state: loadInitial() below still
// runs on every mount and fully replaces it with fresh data, so pagination
// (loadMore) and optimistic mutations are untouched.
let lastFeedPage: SavedPage | null = null;
/** It is the copy from the device, not a page loaded in this visit: only that one waits for the switch. */
let lastFromDevice = false;

// The in-memory page from a moment ago, else the copy saved on the device by the
// last visit (lib/feed/feed-cache) — what makes a returning open show the feed at
// once instead of a skeleton under the splash. Safe to read in a state initializer
// because the (app) layout never renders this page on the server.
// `areaCut`: the switch the saved copy has to agree with; null = not read yet.
function seedPage(areaCut: boolean | null) {
  if (lastFeedPage && outdated(lastFeedPage)) lastFeedPage = null;
  if (!lastFeedPage) {
    lastFeedPage = readSavedFeedPage(areaCut);
    lastFromDevice = true;
  }
  return lastFeedPage;
}

export default function FeedPage() {
  const t = useTranslations('feed');
  // The saved page is the unfiltered feed: a member who left the feed on "mine"
  // opens on a skeleton for "mine", not on the club's runs (2026-10-13).
  const openedFiltered = !isDefaultScope(getFeedScope());
  // The answer every switch of this page load comes from (lib/features/use-feature): no request of its own.
  const areaCut = useFeatureKnown('route_area_cut');
  const [items, setItems] = useState<FeedItem[]>(() => (openedFiltered ? [] : seedPage(areaCut)?.items ?? []));
  const [cursor, setCursor] = useState<string | null>(() => (openedFiltered ? null : seedPage(areaCut)?.cursor ?? null));
  const [loading, setLoading] = useState(() => openedFiltered || !seedPage(areaCut));
  const [loadingMore, setLoadingMore] = useState(false);
  // A failed "load more" stops the auto-load until the member taps retry. Without
  // it the observer re-armed the moment loadingMore went back to false, saw the
  // sentinel still on screen and fired again — offline, that is a request loop as
  // fast as each one can fail, behind a spinner that never says why.
  const [moreFailed, setMoreFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [commentItem, setCommentItem] = useState<FeedItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // What the feed shows lives in a shared store: the control is the club logo in
  // the Header (components/feed/FeedScopeButton), remembered on the device.
  const scope = useFeedScope();
  const filter: FilterKey = scope.kind;
  /** A group id, ACADEMY_SQUAD, MINE_SQUAD, FAVORITES_SQUAD, or null for the whole club. */
  const squad = scope.squad;
  const setFilter = (k: FilterKey) => setFeedScope({ kind: k });
  const setSquad = (s: string | null) => setFeedScope({ squad: s });
  const { data: groupsData } = useApi<{
    groups?: { id: string; name: string }[];
    academyCount?: number | null;
  }>('/api/groups');

  // Read from the device on the FIRST render (same as the seeded page above):
  // grouping and ordering depend on the viewer, so starting from null and filling
  // it in an effect re-grouped the whole list a beat after it painted.
  const stored = (k: string) => { try { return typeof window === 'undefined' ? null : localStorage.getItem(k); } catch { return null; } };
  const [myName, setMyName] = useState(() => stored('athlete_name') || '');
  const [myAthleteId, setMyAthleteId] = useState<string | null>(() => stored('athlete_id'));
  const [isStaff, setIsStaff] = useState(() => !!stored('coach_email'));
  // The two staff cards of a quality / long-run morning go to the same people (lib/quality-session/access.ts).
  const qsAccess = useQualitySessionAccess();
  // New items from a refresh that arrived while the reader was down the list:
  // held behind a pill instead of pushing the list under their thumb.
  const [pendingFresh, setPendingFresh] = useState<{ items: FeedItem[]; cursor: string | null; count: number } | null>(null);
  // "Load more" waits for the first fresh page, or it pages from a stale cursor
  // while that page is still in flight and the two answers overwrite each other.
  const freshLoadedRef = useRef(false);

  // ── Deep link from a push ────────────────────────────────────────────────
  // "🏃 X finished a run" notifications carry the activity id, and tapping one
  // has to land on THAT run rather than the top of the feed. The run may be
  // anywhere — page 4 of the feed, or older than anything loaded — so it is
  // fetched directly by activity id (the feed_item for it always exists;
  // trg_feed_item_for_activity, migration 047) and pinned above the feed
  // instead of hunting for it in `items`.
  //
  // `kudos` is the legacy spelling of the same param, still sitting in every
  // notification row written before this link existed. And a like, a comment and
  // a new post are about the ITEM rather than a run — those pushes carry
  // `?item=`, which this page used to ignore entirely. `feedFocusFromParams`
  // holds both readings; see lib/feed/deep-link.
  const router = useRouter();
  const setupCohort = useSetupCohort();
  const searchParams = useSearchParams();

  // The operator account has no member feed (#71) — but every sign-in path
  // lands on /feed, so this is the one place that sends it home instead.
  const { isOperator, isAcademyOnly } = useNavIdentity();
  // A story deep link (the Saturday push, the stories admin preview) stays: it opens a
  // story over the page, and sent home it was dropped and opened nothing (2026-10-23).
  const storyLink = searchParams.get('weekStory') === '1' || searchParams.get('annualStory') === '1';
  useEffect(() => {
    if (isOperator && !storyLink) router.replace('/dashboard');
  }, [isOperator, storyLink, router]);
  // The two cards above the feed open on data the previous release saved
  // (lib/swr-persist CROSS_RELEASE_KEYS), so they're there with the saved page
  // instead of pushing it down a second later. If that data no longer fits a card,
  // the card hides until its fresh answer lands: these are the same keys the cards
  // read, so this asks nothing extra, it only names the moment to retry.
  const { data: weeklyForCards } = useApi('/api/dashboard/weekly');
  const { data: highlightForCards } = useApi('/api/feed/highlight');
  const focus = feedFocusFromParams(searchParams);
  const focusBy = focus?.by ?? null;
  const focusId = focus?.id ?? null;
  const [focusItem, setFocusItem] = useState<FeedItem | null>(null);
  // The quality session's photos (#106): at the top for two days after they are
  // published, and out of the list meanwhile so the card is not there twice.
  const { data: photosTop } = useApi<{ id: string | null }>('/api/feed/session-photos');
  const [photosItem, setPhotosItem] = useState<FeedItem | null>(null);
  // "נעוץ בראש הפיד" (160): the club's pinned posts sit above the list and out of it.
  const { data: pinnedData } = useApi<{ items: Array<FeedItem & { pinnedUntil: string }> }>('/api/feed/pinned');
  const { data: meAcademy } = useApi<{ academyOnly?: boolean }>('/api/auth/me');
  // Array-checked: this answer can be an older release's (lib/swr-persist restores every
  // key across a deploy) or an error body, and `.map` on a non-array threw on first paint.
  const pinned = useMemo(() => (Array.isArray(pinnedData?.items) ? pinnedData.items.filter((p) => p && typeof p.id === 'string') : []), [pinnedData]);
  const pinnedKey = pinned.map((p) => p.id).join(',');
  useEffect(() => {
    const id = photosTop?.id;
    if (!id) { setPhotosItem(null); return; }
    let cancelled = false;
    fetchFeedItem(id).then(({ item }) => { if (!cancelled) setPhotosItem(item); }).catch(() => {});
    return () => { cancelled = true; };
  }, [photosTop?.id]);
  const [focusError, setFocusError] = useState<string | null>(null);

  useEffect(() => {
    if (!focusId) { setFocusItem(null); setFocusError(null); return; }
    let cancelled = false;
    setFocusError(null);
    const load = focusBy === 'activity' ? fetchFeedItemByActivity(focusId) : fetchFeedItem(focusId);
    load
      .then(({ item }) => { if (!cancelled) setFocusItem(item); })
      // A deleted run, or one whose feed item was never created, must not break
      // the whole page — the feed below still renders normally.
      .catch((err: unknown) => { if (!cancelled) setFocusError((err as Error).message || t('loadError')); })
      .finally(() => { if (cancelled) setFocusItem(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusBy, focusId]);

  const clearFocus = () => {
    setFocusItem(null);
    setFocusError(null);
    router.replace('/feed', { scroll: false });
  };

  const sentinelRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const applyPendingFresh = useCallback(() => {
    setPendingFresh(p => {
      if (p) { setItems(p.items); setCursor(p.cursor); }
      return null;
    });
    scrollAppToTop(true);
  }, []);
  const hasMore = cursor !== null;

  // Pull-to-refresh (swipe down at the top of the feed) — the default native
  // expectation for a social feed, alongside the existing infinite-scroll-down
  // pagination. Passive touch tracking only (no preventDefault, which React 17+
  // makes a no-op on touchmove) — the pull is only armed when already scrolled
  // to the top, so the native rubber-band and this indicator move together.
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const pullStartYRef = useRef<number | null>(null);
  const PULL_THRESHOLD = 64;
  const PULL_MAX = 96;

  const handlePullStart = (e: React.TouchEvent) => {
    if (refreshing || appScrollTop() > 0) return;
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
      setRefreshing(true);
      setPullDistance(PULL_THRESHOLD);
      await loadInitial();
      setRefreshing(false);
    }
    setPullDistance(0);
  };

  useEffect(() => {
    // Seed from localStorage for instant paint, then re-resolve from the live
    // session so a Dev identity switch can't leave a stale athlete_id around.
    const storedId = localStorage.getItem('athlete_id');
    const storedName = localStorage.getItem('athlete_name');
    if (storedId) setMyAthleteId(storedId);
    if (storedName) setMyName(storedName);
    if (localStorage.getItem('coach_email')) setIsStaff(true);

    getSupabase().auth.getSession().then(async ({ data }) => {
      // The session is the admin's while viewing the app as somebody
      // (lib/view-as-person.ts): re-resolving it here would put the admin's own
      // identity back over the one being viewed.
      if (isViewingPerson()) return;
      const session = data.session;
      const email = session?.user?.email;
      const name = session?.user?.user_metadata?.full_name ||
        email?.split('@')[0] ||
        storedName ||
        '';
      if (name) setMyName(name);
      if (!email) return;

      try {
        const res = await fetch('/api/auth/resolve-role', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token ?? ''}`,
          },
          body: JSON.stringify({ email, name }),
        });
        if (!res.ok) return;
        const data = await res.json();
        const staff =
          data.role === 'admin' ||
          data.role === 'coach' ||
          data.role === 'academy_coach' ||
          !!data.coach ||
          !!localStorage.getItem('coach_email');
        setIsStaff(staff);
        if (staff) localStorage.setItem('coach_email', email);
        if (data.athlete?.id) {
          setMyAthleteId(data.athlete.id);
          localStorage.setItem('athlete_id', data.athlete.id);
          if (data.athlete.name) {
            setMyName(data.athlete.name);
            localStorage.setItem('athlete_name', data.athlete.name);
          }
          localStorage.setItem('athlete_email', data.athlete.email || email);
        }
      } catch { /* keep localStorage fallback */ }
    });
  }, []);

  const activeTypes = FILTERS.find(f => f.key === filter)!.types;

  // Squad chips, in squad order. `resolveGroup` is the single source of truth for
  // "which of the three is this?" — keying off the stored name here would break
  // the moment a coach renames a squad, which the club's names ("SUB 2:30") show
  // is the normal case rather than the exception.
  const squadChips = useMemo(() => {
    const groups = groupsData?.groups || [];
    return groups
      .map(g => {
        const resolved = resolveGroup(g.name);
        return {
          id: g.id,
          index: resolved.index,
          hex: resolved.hex,
          // An unrecognised squad keeps its own name — better a real label than
          // "Squad 0" for something the club calls something else.
          label: resolved.index >= 0 ? t('filterSquadN', { n: resolved.index + 1 }) : g.name,
        };
      })
      .sort((a, b) => (a.index < 0 ? 1 : a.index) - (b.index < 0 ? 1 : b.index));
  }, [groupsData, t]);


  const loadSeq = useRef(0);
  /** The load that runs now has ended: with nothing on the screen there is no more to wait for. */
  const loadEndedRef = useRef(false);
  // Which filter the list on screen belongs to. Starts as the unfiltered feed,
  // because that is what the seeded page above is.
  const shownScopeRef = useRef(scopeKey('all', null));
  const loadInitial = useCallback(async () => {
    const seq = ++loadSeq.current;
    loadEndedRef.current = false;
    setMoreFailed(false);
    const key = scopeKey(filter, squad);
    const unfiltered = filter === 'all' && !squad;
    const cached = unfiltered
      ? (lastFeedPage && !outdated(lastFeedPage) ? { items: lastFeedPage.items, cursor: lastFeedPage.cursor } : null)
      : cachedScope(filter, squad);
    const scopeChanged = shownScopeRef.current !== key;
    if (scopeChanged) {
      // A different filter: show ITS last page at once, or a skeleton — never the
      // previous filter's runs under the new name (Ofer, 2026-10-13).
      shownScopeRef.current = key;
      setPendingFresh(null);
      if (cached) { setItems(cached.items); setCursor(cached.cursor); setLoading(false); }
      else { setItems([]); setCursor(null); setLoading(true); }
      freshLoadedRef.current = false;
    } else if (!cached && itemsRef.current.length === 0) {
      setLoading(true);
    }
    setError(null);
    try {
      // The shell may already have the unfiltered page in flight
      // (primeFeedFirstPage). If that early request failed, ask again.
      const primed = unfiltered ? takePrimedFeedPage() : null;
      const { items: page, cursor: nextCursor, routesCut } = primed
        ? await primed.then((r): SavedPage => ({ items: r.items, cursor: r.nextCursor, routesCut: r.routesCut })).catch(() => loadScope(filter, squad))
        : await loadScope(filter, squad);
      // A newer choice was made while this one was on the wire: its answer wins.
      if (seq !== loadSeq.current) return;
      // Same filter, reader scrolled into the list: what's new waits behind the
      // "↑ N new" pill (applyPendingFresh). Otherwise the swap is invisible.
      const shown = itemsRef.current;
      const newCount = shown.length ? page.findIndex(i => i.id === shown[0].id) : 0;
      if (!scopeChanged && shown.length > 0 && appScrollTop() > 160 && newCount !== 0) {
        setPendingFresh({ items: page, cursor: nextCursor, count: newCount > 0 ? newCount : page.length });
      } else {
        setItems(page);
        setCursor(nextCursor);
        setPendingFresh(null);
      }
      freshLoadedRef.current = true;
      rememberScope(filter, squad, page, nextCursor, routesCut);
      // Only the unfiltered club feed is kept on the device.
      if (unfiltered) {
        lastFeedPage = { items: page, cursor: nextCursor, routesCut };
        lastFromDevice = false;
        saveFeedPage(page, nextCursor, routesCut);
      }
    } catch (err: unknown) {
      if (seq === loadSeq.current) setError((err as Error).message || t('loadError'));
    } finally {
      if (seq === loadSeq.current) { loadEndedRef.current = true; setLoading(false); }
    }
  }, [t, filter, squad]);

  // The switch is known, and the page on the screen is still the saved one: its maps come back, or, when it was made
  // under the other state, it goes and the fresh page takes its place.
  useEffect(() => {
    if (areaCut === null) return;
    noteAreaCut(areaCut);
    if (freshLoadedRef.current || !lastFeedPage || !lastFromDevice) return;
    if (areaCut === !!lastFeedPage.routesCut) {
      lastFeedPage = { ...lastFeedPage, items: releaseMaps(lastFeedPage.items) };
      setItems(releaseMaps);
      return;
    }
    lastFeedPage = null;
    readSavedFeedPage(areaCut); // drops the copy on the device too
    if (shownScopeRef.current !== scopeKey('all', null)) return;
    setItems([]);
    setCursor(null);
    setLoading(!loadEndedRef.current);
  }, [areaCut]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !cursor || !freshLoadedRef.current) return;
    setLoadingMore(true);
    try {
      const { items: page, nextCursor } = await fetchFeed(cursor, PAGE_SIZE, activeTypes, squad);
      setItems(prev => appendFeedPage(prev, page));
      setCursor(nextCursor);
      setMoreFailed(false);
    } catch {
      setMoreFailed(true);
    }
    finally { setLoadingMore(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingMore, cursor, filter, squad]);

  // Ends the app-open splash (components/AppSplash) as soon as there is a feed
  // to look at — a saved page counts, and so does a finished load with nothing in
  // it or an error, because the splash hiding an answer helps nobody.
  useEffect(() => {
    if (items.length > 0 || !loading) markAppReady();
  }, [items.length, loading]);

  useEffect(() => { loadInitial(); }, [loadInitial]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting && hasMore && !loadingMore && !loading && !moreFailed) {
        loadMore();
      }
    }, { rootMargin: '200px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, loadingMore, loading, loadMore, moreFailed]);

  const handleDelete = useCallback(async (item: FeedItem) => {
    try {
      await deletePost(item.id);
      // Deleting the pinned run has to unpin it too, or the deep link keeps a
      // now-deleted card on screen.
      setFocusItem(prev => (prev?.id === item.id ? null : prev));
      setItems(prev => {
        const next = prev.filter(i => i.id !== item.id);
        if (lastFeedPage) lastFeedPage = { ...lastFeedPage, items: next };
        return next;
      });
    } catch (err: unknown) {
      setDeleteError((err as Error).message || t('deleteError'));
      setTimeout(() => setDeleteError(null), 4000);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The sheet hands back the tail of the thread as well as the count, so the
  // card's inline preview updates with it — write a comment, close the sheet, and
  // it's there on the card.
  const handleCommentClose = (itemId: string, newCount: number, latest: FeedComment[]) => {
    setItems(prev => {
      const next = prev.map(item => (
        item.id === itemId ? { ...item, commentCount: newCount, commentPreview: latest } : item
      ));
      if (lastFeedPage) lastFeedPage = { ...lastFeedPage, items: next };
      return next;
    });
    setFocusItem(prev => (
      prev?.id === itemId ? { ...prev, commentCount: newCount, commentPreview: latest } : prev
    ));
    setCommentItem(null);
  };

  const handlePost = (newItem: FeedItem) => {
    setItems(prev => {
      const next = [newItem, ...prev];
      if (lastFeedPage) lastFeedPage = { ...lastFeedPage, items: next };
      return next;
    });
  };

  // The list is the expensive part (every card, every route map). Built only
  // when what it shows changes, not on every pull-to-refresh touchmove or
  // sheet toggle, which used to re-render all of it per frame.
  const openComment = useCallback((i: FeedItem) => setCommentItem(i), []);
  const feedList = useMemo(() => {
            // Celebrations live in the row of circles at the top, never in the list.
            const pinnedIds = new Set(pinnedKey ? pinnedKey.split(',') : []);
            const visible = items.filter(item => item.id !== focusItem?.id && item.id !== photosItem?.id
              && !pinnedIds.has(item.id)
              && !(item.type === 'announcement' && toCelebration(item.payload)));
            const entries = groupFeedItems(visible, myAthleteId);
            let lastDay = '';
            return entries.map((entry, idx) => {
              // A group sits at its newest member's position, so that member is
              // what the day rule reads. (items[0] is the viewer's own run when
              // they were on it, which isn't necessarily the newest — hence the
              // reduce rather than a plain index.)
              const dayItem =
                entry.kind === 'group'
                  ? entry.group.items.reduce((a, b) => (a.occurredAt >= b.occurredAt ? a : b))
                  : entry.item;
              const day = feedDayKey(dayItem.occurredAt, dayItem.activity?.startTime);
              const opensDay = day !== lastDay;
              lastDay = day;
              const pos = idx;
              return (
                <Fragment key={entry.kind === 'group' ? entry.group.key : entry.item.id}>
                  {/* The club's other cards live IN the feed now, between posts
                      (feed redesign 2026-10-12): above it only the next session
                      stays, so the first screen shows runs. Both self-hide. */}
                  {SHOW_SQUAD_STANDINGS && pos === 3 && <div className="empty:hidden"><SquadStandings /></div>}
                  {pos === 6 && <div className="empty:hidden"><UpcomingEvents /></div>}
                  {opensDay && <DayHeading dayKey={day} />}
                  {entry.kind === 'group' ? (
                    <GroupRunCard
                      group={entry.group}
                      myAthleteId={myAthleteId}
                      isStaff={isStaff}
                      onComment={openComment}
                      onDelete={handleDelete}
                    />
                  ) : (
                    <FeedCard
                      item={entry.item}
                      commentCount={entry.item.commentCount}
                      myAthleteId={myAthleteId}
                      isStaff={isStaff}
                      onComment={openComment}
                      onDelete={handleDelete}
                    />
                  )}
                </Fragment>
              );
            });
  }, [items, focusItem?.id, photosItem?.id, pinnedKey, myAthleteId, isStaff, handleDelete, openComment]);

  return (
    <div
      className="max-w-xl mx-auto"
      onTouchStart={handlePullStart}
      onTouchMove={handlePullMove}
      onTouchEnd={handlePullEnd}
    >
      {/* The frames deliberately give the feed no title bar — the cards are the
          content and a heading would just eat a card's worth of screen. So this
          is `sr-only`: the app's most-visited screen had no h1 at all, which
          leaves a screen reader with nothing to announce on arrival and no
          landmark to skip to. Visual design unchanged. */}
      <h1 className="sr-only">{t('pageTitle')}</h1>

      {pendingFresh && (
        <button
          type="button"
          onClick={applyPendingFresh}
          className="fixed left-1/2 top-[calc(env(safe-area-inset-top)+76px)] z-30 -translate-x-1/2 inline-flex h-9 items-center gap-1.5 rounded-pill bg-ink-900 px-4 text-sm font-bold text-white shadow-lg active:opacity-90"
        >
          ↑ {t('newItems', { count: pendingFresh.count })}
        </button>
      )}

      {/* Pull-to-refresh affordance — grows with the swipe, shows a spinner
          while `refreshing` runs loadInitial(). */}
      <div
        className="flex items-center justify-center overflow-hidden transition-[height,opacity] duration-150"
        style={{ height: pullDistance, opacity: Math.min(pullDistance / PULL_THRESHOLD, 1) }}
      >
        <Spinner size={22} />
      </div>

      {/* ═══ THE ORDER OF THE TOP (Ofer, 10-24): the countdown to Valencia, always first;
          then today's session; then my week; then the reader's own status; and only then
          the feed — the circles, the pinned, the updates, the photos, what changes. ═══ */}
      {/* ═══ GOAL RACE ═══ the countdown to the club's goal race (Valencia), the very top. */}
      <div className="mb-4 empty:mb-0">
        <GoalRaceBanner />
      </div>

      {/* ═══ The post or run a push notification was about ═══
          Pinned at the top, under only the countdown's one line: the notification
          promised this specific item, so it has to be on the first screen and not
          something to scroll for. */}
      {focusId && (focusItem || focusError) && (
        <div className="mb-4">
          <div className="flex items-center justify-between px-1 mb-2">
            <span className="text-xs font-medium text-ink-400">{t('focusedTitle')}</span>
            <button
              onClick={clearFocus}
              className="flex items-center gap-1 text-xs text-ink-400 hover:text-ink-500 min-h-[32px] px-1"
            >
              {t('focusedShowAll')}
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {focusItem ? (
            <div className="rounded-2xl ring-2 ring-brand-600">
              <FeedCard
                item={focusItem}
                commentCount={focusItem.commentCount}
                myAthleteId={myAthleteId}
                isStaff={isStaff}
                onComment={i => setCommentItem(i)}
                onDelete={handleDelete}
              />
            </div>
          ) : (
            <div className="bg-card border border-page rounded-2xl px-4 py-3 text-center">
              <p className="text-sm text-ink-400">{t('focusedMissing')}</p>
            </div>
          )}
        </div>
      )}

      {/* ═══ WHAT'S NEW ═══
          A sheet, not a block: up to three shipped features, one row each, every
          row a door into the feature. Opens once per feature and only on a feed
          that has already painted — `ready` is that signal, and a modal over a
          skeleton is the mistake it exists to avoid. Never opens for somebody who
          joined after the feature shipped. See WhatsNewSheet and
          lib/whats-new/ledger.ts. */}
      {/* Not for the required setup's members: for somebody who just joined, all of it is
          new, and the sheet opened on top of the setup itself (sign-up E2E, 2026-10-27). */}
      {/* The club's release tour is about the club: its feed, packs and stories. An academy-only
          trainee lands here without any of that, so it is not theirs (academy E2E F8). */}
      <WhatsNewAutoSheet ready={!loading && !error && items.length > 0 && setupCohort === false && meAcademy?.academyOnly === false} />
      <OnboardingTestReset />

      {/* ═══ WHAT'S NEXT ═══
          One line: tomorrow's session (from 20:00 the evening before), its
          distance, and whether Garmin has it. Tap opens the full session. Gone
          once it's run. Read-only on the watch question by design — see
          NextSessionCard. */}
      {/* A one-day session (lib/day-session) is in the week the next-session card reads
          (lib/day-session/week-merge.ts), so it is that card, like every session. */}
      {/* Club-plan cards: an academy-only trainee (no club group) has no club week (QA 11-18). */}
      {!isAcademyOnly && <>
      <div className="mb-4 empty:mb-0">
        <QuietBoundary resetKey={weeklyForCards}>
          <NextSessionCard />
        </QuietBoundary>
      </div>

      {/* ═══ THIS WEEK ON THE WATCH ═══
          Only when something the club sent is missing from the runner's watch (red),
          or once after a send that all arrived (green). lib/watch/missing.ts. */}
      <div className="mb-4 empty:mb-0">
        <QuietBoundary resetKey={weeklyForCards}>
          <WeekWatchCard />
        </QuietBoundary>
      </div>
      </>}

      {/* ═══ THE HIGHLIGHT CARD ═══
          One number about the reader, above everything about everyone else: the
          challenge they're mid-way through, or their own consistency when no
          challenge is running. Renders nothing when there's nothing true to say,
          so it costs no vertical space on a cold or empty account. */}
      <div className="mb-4 empty:mb-0">
        <QuietBoundary resetKey={highlightForCards}>
          <FeedHighlightCard />
        </QuietBoundary>
      </div>

      {/* הזמנת פודיום (lib/podium): the core squad's order, while it's open. Nothing for anyone else. */}
      <div className="mb-4 empty:mb-0">
        <QuietBoundary resetKey={highlightForCards}>
          <PodiumCard />
        </QuietBoundary>
      </div>

      {/* ═══ LAST WEEK ═══
          Saturday 18:00 → Sunday 10:00 only, and only for the reader's own week.
          Above the setup nudge because it is the shortest-lived block on the
          page — it has sixteen hours to be seen, the nudge has three
          appearances. Dismissible, keyed to the Saturday. See WeekSummaryCard. */}
      <div className="mb-4 empty:mb-0">
        <WeekSummaryCard />
      </div>

      {/* ═══ FINISH SETTING UP ═══
          Above everything about everyone else, and below the focused item only
          (a push promised that one specifically). The score and the checklist
          have existed for a while on /dashboard/profile — the one screen a member
          who hasn't finished setting up never opens — so this is the same rows in
          the place they will actually be seen. Self-hiding, skippable, and capped
          at three appearances: see SetupNudgeCard and nudge-ledger.ts. */}
      {/* Notifications that stopped reaching this phone (#108) — self-hiding. */}
      <div className="mb-4 empty:mb-0">
        <QuietBoundary resetKey={weeklyForCards}>
          <PushDeadBanner />
        </QuietBoundary>
      </div>

      {/* Garmin refused the credential (Q-192): reconnect, or the runs stop arriving. Self-hiding, flag garmin_reauth_banner. */}
      <div className="mb-4 empty:mb-0">
        <QuietBoundary resetKey={weeklyForCards}>
          <GarminReauthBanner />
        </QuietBoundary>
      </div>

      <div className="mb-4 empty:mb-0">
        {/* The required setup's members did all of it there (lib/setup/use-cohort). */}
        {setupCohort === false && <SetupNudgeCard />}
      </div>

      {/* ═══ CELEBRATIONS ═══
          The day's birthdays and celebrations as a row of circles, the feed's first row —
          under the countdown, the session and my week (CelebrationStories). Nothing on a
          day with nothing to celebrate. */}
      <CelebrationStories onComment={i => setCommentItem(i)} />
      {/* ═══ PINNED ═══ the club's posts pinned to the top until their time (PinnedPosts). */}
      {pinned.filter((p) => p.id !== focusItem?.id).map((p) => (
        // A pinned post this release cannot read hides itself until the fresh answer
        // lands, instead of taking the whole feed to the crash screen (Sentry MADREGOT-WEB-E).
        <QuietBoundary key={p.id} resetKey={pinnedData}>
          <PinnedFrame until={p.pinnedUntil}>
            <FeedCard item={p} commentCount={p.commentCount} myAthleteId={myAthleteId} isStaff={isStaff}
              onComment={i => setCommentItem(i)} onDelete={handleDelete} />
          </PinnedFrame>
        </QuietBoundary>
      ))}
      {/* "לרוץ ביחד" — the open runs, only when there are some (2026-10-19). */}
      <RunTogetherStrip />

      {/* ═══ CLUB UPDATES ═══ the staff's live updates as one card while fresh; nothing when
          nothing was posted in the last day (components/club-updates). */}
      <ClubUpdatesCard />

      {/* ═══ THE QUALITY SESSION ═══
          07:00 → 11:00 on a quality day (read off the plan), the super user's
          alone while it is tried out: one row that opens the screen where a runner
          per pack is picked and shared. See QualitySessionRow. */}
      {/* Retried with the other above-feed answers: its own key is asked only for
          those with access, so the page doesn't read it here. */}
      <div className="mb-4 empty:mb-0">
        <QuietBoundary resetKey={weeklyForCards}>
          <QualitySessionRow />
        </QuietBoundary>
      </div>

      {/* ═══ THE COMING WEEK'S PLAN, FOR STAFF ═══ Friday and Saturday, until it is in (switch coach_plan_deadline). */}
      <PlanDeadlineCard enabled={isStaff} />

      {/* ═══ THE SESSION'S PHOTOS, FOR STAFF ═══ from 07:00 on a quality day: the folder,
          what the quarter-hourly check found, and the editor's publish (StaffSessionPhotos). */}
      <StaffSessionPhotos enabled={isStaff && qsAccess} />

      {/* ═══ THE SESSION'S PHOTOS ═══
          After a quality session, once someone has posted the album link (#106):
          the card itself, at the top, for two days. Then it is only in the list. */}
      {photosItem && photosItem.id !== focusItem?.id && (
        <div className="mb-4">
          <FeedCard
            item={photosItem}
            commentCount={photosItem.commentCount}
            myAthleteId={myAthleteId}
            isStaff={isStaff}
            onComment={i => setCommentItem(i)}
            onDelete={handleDelete}
          />
        </div>
      )}

      {/* ═══ BIRTHDAY ═══ the birthday person's year story, for the week after (lib/birthday-year). */}
      <div className="mb-4 empty:mb-0">
        <BirthdayYearCard />
      </div>
      <div className="mb-4 empty:mb-0">
        <AnnualStoryCard />
      </div>



      {/* Writing a post: a floating + on the phone (feed redesign 2026-10-12 —
          the row it replaces sat between the next-session card and the feed and
          cost a whole row of the first screen). The computer keeps the row. */}
      <ComposeFab label={t('composerPlaceholder')} onClick={() => setComposerOpen(true)} />
      <div
        className="hidden md:flex mb-4 bg-card rounded-2xl border border-page p-3 items-center gap-3 cursor-pointer hover:bg-page/40 transition-colors active:scale-[0.98]"
        onClick={() => setComposerOpen(true)}
      >
        <FeedAvatar
          name={myName}
          url={null}
          className="w-9 h-9 bg-brand-600/10"
          textClassName="text-brand-600"
        />
        <span className="flex-1 text-sm text-ink-400">{t('composerPlaceholder')}</span>
        <PenSquare className="h-4 w-4 text-ink-400" />
      </div>

      {/* What is filtered, said once, with the way back (the control itself is
          the club logo in the Header). */}
      {!isDefaultScope(scope) && (
        <div className="mb-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => resetFeedScope()}
            className="inline-flex h-8 items-center gap-2 rounded-pill bg-brand-600/10 ps-3 pe-1.5 text-13 font-bold text-brand-600"
          >
            {[
              squad ? (squadChips.find(c => c.id === squad)?.label ?? (squad === FAVORITES_SQUAD ? t('filterFavorites') : squad === MINE_SQUAD ? t('scopeMine') : t('filterAcademy'))) : t('scopeClub'),
              filter !== 'all' ? t(FILTERS.find(x => x.key === filter)!.labelKey) : null,
            ].filter(Boolean).join(' · ')}
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-card"><X className="h-3 w-3" /></span>
          </button>
        </div>
      )}

      {squad && squadChips.some(c => c.id === squad) && <PackStrip groupId={squad} />}

      {deleteError && (
        <div className="mb-3 bg-accent-red/20 border border-accent-red/30 rounded-2xl px-4 py-3 text-center">
          <p className="text-sm text-accent-red">{deleteError}</p>
        </div>
      )}

      {loading && <SkeletonList count={3} />}

      {/* NOT_SIGNED_IN specifically means the Supabase session itself expired
          (this feed API requires a real JWT, not just cached localStorage
          identity, so comments/posts can't be spoofed as someone else) —
          "Try again" would just fail the same way, so this case gets its own
          message and a real way out instead of the raw error code. */}
      {!loading && error === 'NOT_SIGNED_IN' && (
        <EmptyState
          icon={LogIn}
          title={t('sessionExpiredTitle')}
          description={t('sessionExpiredBody')}
          action={<Link href="/"><Button>{t('signInAgain')}</Button></Link>}
        />
      )}

      {/* The headline is ours, not the server's. This branch used to render
          `error` itself as the title, which meant an API sentence written for a
          developer — in English, in an RTL Hebrew app — was the biggest text on
          the screen ("No membership found for this account"). The raw string
          stays as the small line underneath, where it still helps a bug report
          without pretending to be a message to the user. */}
      {!loading && error && error !== 'NOT_SIGNED_IN' && (
        <EmptyState
          icon={AlertCircle}
          title={t('loadError')}
          description={error}
          action={<Button onClick={loadInitial}>{t('retry')}</Button>}
        />
      )}

      {!loading && !error && items.length === 0 && (
        <EmptyState
          // The favourites lane gets its own copy: "no posts yet" is true but
          // useless here, because the thing to do about it is not on this screen
          // — it is the star on a teammate's profile, and nothing else would
          // tell you that.
          icon={squad === FAVORITES_SQUAD ? Star : MessageSquare}
          title={squad === FAVORITES_SQUAD ? t('emptyFavoritesTitle') : t('emptyTitle')}
          description={squad === FAVORITES_SQUAD ? t('emptyFavoritesBody') : t('emptyBody')}
          // A filtered feed that comes back empty is otherwise a dead end. Both
          // axes are cleared together: with two of them, "show me everything"
          // taking two taps in the empty state is the same dead end one level up.
          action={filter !== 'all' || squad
            ? <Button onClick={() => { setFilter('all'); setSquad(null); }}>{t('filterAll')}</Button>
            : undefined}
        />
      )}

      {!loading && items.length > 0 && (
        <div className="space-y-3">
          {/* The pinned card above is the same feed item, so skip it here
              rather than showing the run twice. Day headings are inserted on the
              way through: a card gets one when it opens a new calendar day.

              Grouping runs here — over the whole accumulated list, not per page —
              is deliberate: a club run recorded by eight people can straddle a
              pagination boundary, and grouping server-side per page would emit a
              group of five and then a group of three for the same run. */}
          {feedList}
        </div>
      )}

      <div ref={sentinelRef} className="h-1" />

      {loadingMore && (
        <div className="flex justify-center py-6">
          <Spinner size={20} />
        </div>
      )}

      {moreFailed && !loadingMore && hasMore && (
        <div className="flex flex-col items-center gap-2 py-6">
          <p className="text-xs text-ink-400">{t('loadMoreError')}</p>
          <Button onClick={loadMore}>{t('retry')}</Button>
        </div>
      )}

      {!hasMore && items.length > 0 && (
        <p className="text-center text-xs text-ink-400 py-6">{t('allLoaded')} ✓</p>
      )}

      {commentItem && (
        <FeedCommentSheet
          item={commentItem}
          myAthleteId={myAthleteId}
          onClose={(count, latest) => handleCommentClose(commentItem.id, count, latest)}
        />
      )}

      {composerOpen && (
        <FeedComposer
          onClose={() => setComposerOpen(false)}
          onPost={handlePost}
          myAthleteId={myAthleteId}
        />
      )}
    </div>
  );
}
