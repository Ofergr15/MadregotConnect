'use client';

import { phoneZone } from '@/lib/watch/phone-zone';
import { StravaConnectButton } from '@/components/profile/StravaConnectButton';
import { PasswordInput } from '@/components/ui/PasswordInput';
import Link from 'next/link';

import { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSWRConfig } from 'swr';
import { User, Users, CheckCircle2, Loader2, Save, Dumbbell, Watch, Activity, WifiOff, Copy, Check, Share2, BellRing, Award, Trophy, Medal, BarChart3, Route, UserCheck, Search, X, CalendarClock, AlertTriangle, Languages, Sparkles, LogOut, Trash2, GraduationCap, Smartphone } from 'lucide-react';
import { cn, israelToday, MONDAY_WEEK, type WeekStartDay } from '@/lib/utils';
import { apiHeaders, useApi } from '@/lib/api';
import { useTranslations, useFormatter, useLocale } from 'next-intl';
import type { ConnectionState } from '@/lib/providers/health';
import { DeleteFormNote } from '@/components/profile/DeleteFormNote';
import { StatisticsScreen } from '@/components/StatisticsScreen';
import { BadgesGrid } from '@/components/BadgesGrid';
import { ChallengesGrid } from '@/components/ChallengesGrid';
import { LeaderboardsScreen } from '@/components/LeaderboardsScreen';
import { MemberDiscovery } from '@/components/MemberDiscovery';
import { NotificationPrefs } from '@/components/NotificationPrefs';
import { PersonalInfo } from '@/components/PersonalInfo';
import { ShoeManager } from '@/components/ShoeManager';
import { MapPrefsRow } from '@/components/MapPrefsRow';
import { signOutEverywhere } from '@/lib/auth/sign-out';
import { askDelete, type AskDelete } from '@/lib/account/ask-delete';
import { DeleteAccountText } from '@/components/profile/DeleteAccountText';
import { AthleteProfileBody } from '@/components/profile/AthleteProfileBody';
import { FeedAvatar } from '@/components/FeedAvatar';
import { InsetSection, InsetRow } from '@/components/ui/InsetList';
import { ProfileOverview } from '@/components/profile/ProfileOverview';
import { SetupChecklist } from '@/components/onboarding/SetupChecklist';
import { ONBOARDING_KEY } from '@/lib/onboarding/use-onboarding';
import { avatarUploadFailure, downscale } from '@/lib/feed-client';
import { Sheet, SegmentedControl, BackNav, SaveFailed } from '@/components/ui';
import { PackTiles, dayMonth, laneOf } from '@/components/packs/PackSwitch';
import { groupChangeDate } from '@/lib/groups/pending-change';
import { shareTextForDay } from '@/lib/workout-share';
import { getDisplayWeekStart, formatPlanWeekRange } from '@/lib/plans/workout-parsing';
import { fetchActivities } from '@/lib/activities-client';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { APP_VERSION } from '@/lib/version';
import { useNavIdentity } from '@/lib/nav-items';
import { InstallGuide } from '@/components/install/InstallGuide';
import { isStandalone } from '@/lib/pwa';
import { ACADEMY_GUIDE_PATH } from '@/lib/academy/guide';
import { AdminAccount } from '@/components/admin/AdminAccount';
import type { GroupedWeeklyPlans } from '@/lib/ai/types';
import { AthleteLink } from '@/components/AthleteLink';
import { mfaTapBody, nextResumeSessionId, resumeNeedsRestart } from '@/lib/garmin/mfa-client';
import { garminErrorKey } from '@/lib/garmin/error-words';
import { useGarminBusyText } from '@/lib/garmin/use-busy-text';

interface FollowedAthlete {
  id: string;
  name: string;
  avatarUrl: string | null;
}

interface Group {
  id: string;
  name: string;
  level: 'fast' | 'medium' | 'slow';
  marathonGoal?: string;
}

// The five hardcoded WEEKS that used to live here are gone. They were a static
// list of June 2026 PDFs whose only surviving reader was the "This week's
// program" row's trailing value — so that row said "Week 5" forever, months
// after week 5 was over, and the number meant nothing to an athlete anyway.
// The row now shows the real date range of the week it opens; see programWeekLabel.

// iOS-Settings-style drill-down tabs. null = the Profile landing (avatar/name +
// row list); a value = a detail screen open. Mirrors the mechanism in
// dashboard/settings/page.tsx (SettingsTab / activeTab) so both "app-native
// settings-style" screens share one navigation pattern.
//
// `setup` is the odd one out: it's already built on the designer's light system,
// so it renders in its own block rather than inside the dark wrapper the other
// detail screens still need.
type ProfileTab = 'group' | 'datasource' | 'statistics' | 'badges' | 'challenges' | 'leaderboards' | 'discover' | 'share' | 'notifications' | 'personalInfo' | 'setup';

const PROFILE_TAB_KEYS: ProfileTab[] = ['group', 'datasource', 'statistics', 'badges', 'challenges', 'leaderboards', 'discover', 'share', 'notifications', 'personalInfo', 'setup'];

function tabFromParam(tab: string | null): ProfileTab | null {
  return PROFILE_TAB_KEYS.includes(tab as ProfileTab) ? (tab as ProfileTab) : null;
}

export default function ProfilePage() {
  return (
    <Suspense fallback={<Spinning />}>
      <ProfileGate />
    </Suspense>
  );
}

function Spinning() {
  return <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600 mx-auto mt-20"></div>;
}

/**
 * Whose profile this is. An admin account with NO athlete row isn't a runner — it's
 * only the account the system is administered from — so it gets AdminAccount here
 * (identity, privileges, view-as, version, sign out) instead of a km table and a
 * Garmin connection it will never have. Same route on purpose: one nav entry, one
 * active state, and every existing /dashboard/profile link still lands somewhere
 * true.
 *
 * An admin who DOES have an athlete row gets their training profile, because that
 * account is a member as well as an administrator — the club's admins are its
 * coaches and its owner, and they all run. This branch and the profile tab in
 * `resolveNavItems` answer the same question, so they read the same two inputs.
 *
 * The branch is OUTSIDE ProfileContent, not an early return inside it, because
 * that component opens with a dozen athlete fetches — for an admin they would all
 * run, 404 or return an empty set, and be thrown away.
 *
 * Which means a spinner until the role is known. `useNavIdentity` reads
 * /api/auth/me and /api/admin/tab-permissions through SWR, and both nav chromes
 * on this very page have already asked for them, so in practice it resolves from
 * cache; a cold load pays for it once. Rendering the athlete profile in the
 * meantime would be worse than the wait — the admin would watch their own empty
 * training screen appear and then be replaced.
 */
function ProfileGate() {
  const { effectiveRole, isAthlete, isOperator, accountKnown, ready } = useNavIdentity();
  // `isAthlete` is read from localStorage in the hook's own mount effect, so it is
  // false on the very first render — and `ready` can be true there already when SWR
  // answers both requests from cache. Waiting one tick costs nothing and is the
  // difference between "an admin who runs sees their profile" and "an admin who
  // runs sees the account screen flash first".
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!ready || !mounted) return <Spinning />;
  const isAdmin = effectiveRole === 'admin';
  // An admin view with an athlete row is either a member who administers (the
  // super-user: training profile) or the operator account (#71: account screen).
  // Only /api/auth/me tells them apart, so wait for it rather than flash one.
  if (isAdmin && isAthlete && !accountKnown) return <Spinning />;
  if (isAdmin && (!isAthlete || isOperator)) return <AdminAccount />;
  return <ProfileContent />;
}

function ProfileContent() {
  // The provider's cache (lib/swr-persist), not swr's default one nobody reads.
  const { mutate: globalMutate } = useSWRConfig();
  const t = useTranslations('profile');
  // An academy-only trainee has no club pack: no blank "דבוקת קצב" row (academy-dash.html).
  const { isAcademyOnly, isAcademyMember } = useNavIdentity();
  // "אפשר להתקין אחר כך מהפרופיל" (the setup gate's last screen) is this row: the same install
  // guide as the first visit, any time, until the app runs from the home screen. `?install=1`
  // (the academy guide's button) opens it on arrival.
  const [installable, setInstallable] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  useEffect(() => {
    const standalone = isStandalone();
    setInstallable(!standalone);
    if (!standalone && new URLSearchParams(window.location.search).get('install') === '1') setShowInstall(true);
  }, []);
  const tp = useTranslations('packSwitch');
  const tg = useTranslations('academyGuide');
  const tCommon = useTranslations('common');
  const garminBusy = useGarminBusyText();
  const format = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  // null = landing (iOS-style list); a value = a detail screen open. Reads
  // ?tab= on mount and keeps the URL in sync on every change — without this,
  // refreshing while inside any detail screen (e.g. Notification Prefs)
  // silently dropped back to the landing list instead of staying put.
  const [activeTab, setActiveTabState] = useState<ProfileTab | null>(() =>
    tabFromParam(searchParams.get('tab')),
  );
  // ?focus=<field>: which field the detail screen opens on (the setup checklist's first missing one).
  const [focusField, setFocusField] = useState<string | null>(() => searchParams.get('focus'));
  const setActiveTab = useCallback((tab: ProfileTab | null, focus?: string | null) => {
    setActiveTabState(tab);
    setFocusField(focus ?? null);
    const q = tab ? `?tab=${tab}${focus ? `&focus=${encodeURIComponent(focus)}` : ''}` : '';
    router.replace(`/dashboard/profile${q}`);
  }, [router]);
  const [athleteId, setAthleteId] = useState('');
  const [athleteName, setAthleteName] = useState('');
  const [athleteEmail, setAthleteEmail] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  /** What was pressed last and not saved, said beside it. */
  const [failed, setFailed] = useState<'photo' | 'photoTooLarge' | 'photoFormat' | 'strava' | 'stravaStays' | 'source' | 'group' | 'unfollow' | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  // The deletion-request sheet (see requestDeletion).
  const [showDeleteSheet, setShowDeleteSheet] = useState(false);
  const [deleteState, setDeleteState] = useState<'idle' | 'sending' | AskDelete>('idle');
  const [currentGroupId, setCurrentGroupId] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  // Club-global and read-only here, so it's derived straight from the cache
  // rather than copied into state — see the useApi call below.
  const [saving, setSaving] = useState(false);
  // #96: the member changes their own group, from Saturday. The super user's
  // until rollout; everyone else keeps the lock once they have runs.
  // A member changes their own pack from the next Saturday (#96) — everyone since
  // 2026-10-16. Before, only the super user could; others were locked out once they
  // had a run, because a mid-week move would mismatch the plan already on their watch.
  const changesFromSaturday = true;
  const [pendingGroup, setPendingGroup] = useState<{ groupId: string; from: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [dataSource, setDataSource] = useState<'garmin' | 'strava' | null>(null);
  const [hasGarmin, setHasGarmin] = useState(false);
  const [hasStrava, setHasStrava] = useState(false);
  // Whether each stored credential still WORKS, which is a different question from
  // whether one exists — see lib/providers/health.ts. 'unknown' until the API
  // answers, and 'unknown' is deliberately rendered as plain "Connected": that is
  // what this screen said for two years, and a member whose sync is fine must not
  // read an alarm just because migration 101 hasn't stamped them yet.
  const [garminState, setGarminState] = useState<ConnectionState>('unknown');
  const [stravaState, setStravaState] = useState<ConnectionState>('unknown');
  const [garminSyncedAt, setGarminSyncedAt] = useState<string | null>(null);
  // How far the scheduled backwards walk has got through this athlete's Garmin
  // past. 'none' until the cron first reaches them, which is why the line below
  // renders nothing rather than "not started" — see lib/garmin/history-schedule.
  const [historyImport, setHistoryImport] = useState<{ state: 'none' | 'importing' | 'complete'; oldest: string | null }>({ state: 'none', oldest: null });
  const [stravaSyncedAt, setStravaSyncedAt] = useState<string | null>(null);
  const [stravaEnabled, setStravaEnabled] = useState(false);
  const [disconnectingStrava, setDisconnectingStrava] = useState(false);
  // Two-step rather than window.confirm: a native dialog in an installed PWA looks
  // like the browser breaking through the app, and this is reversible enough that a
  // second tap is the right amount of friction.
  const [confirmStravaDisconnect, setConfirmStravaDisconnect] = useState(false);
  const [connectingGarmin, setConnectingGarmin] = useState(false);
  const [garminLoading, setGarminLoading] = useState(false);
  const [garminEmail, setGarminEmail] = useState('');
  const [garminPassword, setGarminPassword] = useState('');
  const [garminError, setGarminError] = useState<string | null>(null);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaSessionId, setMfaSessionId] = useState('');
  // Q-191: set after a rate-limited exchange; the next tap sends this instead of the spent code.
  const [mfaResumeId, setMfaResumeId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [hasActivities, setHasActivities] = useState(false);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [syncModalStatus, setSyncModalStatus] = useState<'syncing' | 'done'>('syncing');
  const [syncModalCount, setSyncModalCount] = useState(0);
  // How many waiting sessions the reconnect sent to the watch (lib/watch/reconnect.ts).
  const [watchResent, setWatchResent] = useState(0);
  const [hasSynced, setHasSynced] = useState(false);
  const garminSectionRef = useRef<HTMLDivElement>(null);

  // --- Following (Strava-style follow graph — GET /api/athletes/[id]/connections) ---
  const [followingCount, setFollowingCount] = useState(0);
  const [followingList, setFollowingList] = useState<FollowedAthlete[]>([]);
  const [showFollowingSheet, setShowFollowingSheet] = useState(false);
  useEffect(() => { setFailed(null); }, [activeTab, showFollowingSheet]); // another screen: the old failure is not about it
  const [unfollowingId, setUnfollowingId] = useState<string | null>(null);

  // --- Copyable workout (current week's plan) ---
  const [planWorkouts, setPlanWorkouts] = useState<GroupedWeeklyPlans | null>(null);
  const [planWeekStart, setPlanWeekStart] = useState<string | null>(null);
  const [planIsCurrent, setPlanIsCurrent] = useState(true);
  const [shareDay, setShareDay] = useState<number>(() => new Date().getDay());
  const [copied, setCopied] = useState(false);

  // useApi, not a raw fetch: this is the screen an athlete opens most, and SWR
  // renders the previous answer instantly on a revisit instead of blanking the
  // Share Workout row while five requests go out again. The plan is club-global
  // and unkeyed, so every screen that asks shares one cache entry.
  const { data: planData } = useApi<{ plan?: { parsed_workouts?: GroupedWeeklyPlans; week_start_date?: string; is_current?: boolean } }>(
    '/api/public/current-plan',
  );
  // Same key the Header already uses on every screen, so this is normally a
  // cache read rather than a second copy of a 4KB groups+athletes join.
  const { data: groupsData } = useApi<{ groups?: Group[] }>('/api/groups');
  const groups = groupsData?.groups || [];
  useEffect(() => {
    const plan = planData?.plan;
    if (!plan?.parsed_workouts) return;
    const pw = plan.parsed_workouts;
    // Only the grouped shape (group1/2/3) can produce the ❶ (❷) ((❸)) copy.
    if (pw.group1 && pw.group2 && pw.group3) {
      setPlanWorkouts(pw as GroupedWeeklyPlans);
      setPlanWeekStart(plan.week_start_date || null);
      setPlanIsCurrent(!!plan.is_current);
    }
  }, [planData]);

  // ?tab= is a deep-link target, not just a bookmark: the first-run tour ends by
  // pushing ?tab=setup. The initial state above only reads the param on mount, so
  // arriving at a new tab while this screen is already mounted changed the URL
  // and nothing else. Guarded on equality so setActiveTab's own router.replace
  // can't bounce back through here.
  useEffect(() => {
    const next = tabFromParam(searchParams.get('tab'));
    setActiveTabState((current) => (current === next ? current : next));
    setFocusField(searchParams.get('focus'));
  }, [searchParams]);

  // Back from Strava after linking from here (/api/strava/callback, link mode):
  // ?strava=connected or ?strava=error&reason=… on the data-source tab.
  const [stravaLinkNotice, setStravaLinkNotice] = useState<'connected' | 'failed' | 'stays' | null>(null);
  useEffect(() => {
    const s = searchParams.get('strava');
    if (s === 'connected') setStravaLinkNotice('connected');
    else if (s === 'error') setStravaLinkNotice(searchParams.get('reason') === 'strava_stays_for_now' ? 'stays' : 'failed');
  }, [searchParams]);

  useEffect(() => {
    if (searchParams.get('connectGarmin') === '1') {
      // Deep-link (from onboarding / the Garmin reminder popup / the incoming
      // Google-sign-in link) — jump straight into the Data Source sub-screen so
      // the connect form is visible, then scroll it into view as before.
      setActiveTab('datasource');
      setConnectingGarmin(true);
      setTimeout(() => {
        garminSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 300);
    }
  }, [searchParams, setActiveTab]);

  useEffect(() => {
    const id = localStorage.getItem('athlete_id') || '';
    const name = localStorage.getItem('athlete_name') || '';
    const email = localStorage.getItem('athlete_email') || '';
    const groupId = localStorage.getItem('athlete_group_id') || '';
    setAthleteId(id);
    setAthleteName(name);
    setAthleteEmail(email);
    setCurrentGroupId(groupId);
    setSelectedGroupId(groupId);

    if (id) {
      // All this needs is "does this athlete have ANY activity", so one row is
      // enough. It used to ask for the default page of 200, each carrying its
      // per-km `splits` and per-lap `laps` JSONB — hundreds of KB over a phone
      // connection to set a boolean.
      //
      // `selfOnly` is what makes `limit: 1` correct: without it the server hands
      // staff the club-wide list, so for a coach who also runs the single newest
      // row would be somebody else's and this would read as "no activities".
      fetchActivities({ limit: 1, selfOnly: true, listOnly: true })
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          const acts = data?.activities || [];
          // Endpoint is already scoped to this athlete; keep the filter as a
          // belt-and-suspenders guard.
          if (acts.some((a: any) => a.athlete_id === id)) setHasActivities(true);
        })
        .catch(() => {});
    }
  }, []);

  // One call for everything this screen needs about the signed-in athlete. The
  // four connection fields used to come from a SECOND request to GET
  // /api/admin/athlete-source, which returns a row for every athlete in the club
  // so the client could `.find()` its own — a whole-roster download, on every
  // open of the screen an athlete visits most, to read four booleans about
  // themselves. /api/athletes/me is scoped to one row.
  //
  // The answers land in state rather than being read straight off `data` because
  // this screen also writes them locally: connecting Garmin sets hasGarmin,
  // uploading a photo sets avatarUrl, the Strava toggle sets stravaEnabled. SWR
  // seeds them and a revalidation refreshes them; the local writes still win
  // until then.
  const { data: meData, error: meError, mutate: mutateMe } = useApi<{
    athlete?: {
      avatarUrl?: string | null;
      data_source?: 'garmin' | 'strava' | null;
      hasGarmin?: boolean;
      hasStrava?: boolean;
      stravaEnabled?: boolean;
      garminState?: ConnectionState;
      stravaState?: ConnectionState;
      garminLastSyncAt?: string | null;
      stravaLastSyncAt?: string | null;
      historyImport?: { state: 'none' | 'importing' | 'complete'; oldest: string | null; imported: number };
      weekStartDay?: WeekStartDay;
      pendingGroup?: { groupId: string; from: string } | null;
    };
  }>(athleteId ? `/api/athletes/me?id=${encodeURIComponent(athleteId)}` : null);

  useEffect(() => {
    const me = meData?.athlete;
    if (!me) return;
    setAvatarUrl(me.avatarUrl || null);
    setDataSource(me.data_source || 'garmin');
    setHasGarmin(!!me.hasGarmin);
    setHasStrava(!!me.hasStrava);
    setStravaEnabled(!!me.stravaEnabled);
    setGarminState(me.garminState || 'unknown');
    setStravaState(me.stravaState || 'unknown');
    setGarminSyncedAt(me.garminLastSyncAt || null);
    setHistoryImport(me.historyImport || { state: 'none', oldest: null });
    setStravaSyncedAt(me.stravaLastSyncAt || null);
    setPendingGroup(me.pendingGroup || null);
  }, [meData]);

  // A failed request used to run `setHasGarmin(true); setDataSource('garmin')`,
  // which meant any 401, 404 or network blip painted a confident "Connected ·
  // Garmin Connect" — the one thing this screen must never invent, and the reason
  // it looked static. It now says it couldn't check, and asserts nothing.
  // The phone the pushes stopped reaching — the same check as the feed's PushDeadBanner.
  const { data: pushHealth } = useApi<{ dead: boolean }>(
    athleteId ? `/api/push/health?athleteId=${encodeURIComponent(athleteId)}` : null,
    { revalidateOnFocus: false },
  );
  const connectionUnknown = !!meError && !meData;

  // Is the linked Strava account plausibly this member's own? A green "connected"
  // pill only ever proved that a token works, and a token from an account created
  // at the connect prompt works perfectly — it just has nothing in it. See
  // /api/strava/account-check for the case that motivated this.
  //
  // Costs one Strava API call, so it is asked once per mount and not on every
  // window focus: the answer changes when the member reconnects, and that path
  // mutates it explicitly.
  const { data: stravaCheck, mutate: mutateStravaCheck } = useApi<{
    linked?: boolean;
    checkable?: boolean;
    hasActivities?: boolean;
    stravaAthleteId?: number | null;
    stravaName?: string | null;
    placeholderName?: boolean;
  }>(
    hasStrava && athleteId ? `/api/strava/account-check?athleteId=${encodeURIComponent(athleteId)}` : null,
    { revalidateOnFocus: false, revalidateIfStale: false },
  );
  // Only ever shown on a definite answer. `checkable: false` means the token could
  // not be refreshed or Strava errored — that is the reconnect pill's business, and
  // rendering "this account is empty" over it would be a guess dressed as a finding.
  const stravaLooksWrong = !!stravaCheck?.linked && stravaCheck.checkable === true && stravaCheck.hasActivities === false;

  // Following list — also state, because unfollowing edits it in place.
  const { data: connectionsData } = useApi<{ followingCount?: number; following?: FollowedAthlete[] }>(
    athleteId ? `/api/athletes/${encodeURIComponent(athleteId)}/connections` : null,
  );

  useEffect(() => {
    if (!connectionsData) return;
    setFollowingCount(connectionsData.followingCount || 0);
    setFollowingList(connectionsData.following || []);
  }, [connectionsData]);

  // Unlink Strava. Shared by the two places that offer it — the row itself when the
  // connection is healthy, and the "this account is empty" card — so there is one
  // description of what disconnecting does to local state.
  const disconnectStrava = useCallback(async () => {
    setDisconnectingStrava(true);
    setFailed(null);
    try {
      const res = await fetch('/api/strava/disconnect', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ athleteId }),
      });
      if (res.ok) {
        setHasStrava(false);
        setStravaSyncedAt(null);
        setStravaState('unknown');
        // Mirrors what the route does server-side, so the switch-source button and
        // the landing row don't keep naming a source that is gone.
        if (dataSource === 'strava' && hasGarmin) setDataSource('garmin');
        mutateStravaCheck();
        mutateMe();
      } else {
        const body = (await res.json().catch(() => null)) as { code?: string } | null;
        setFailed(body?.code === 'strava_stays_for_now' ? 'stravaStays' : 'strava');
      }
    } catch {
      setFailed('strava'); // still connected
    } finally {
      setDisconnectingStrava(false);
      setConfirmStravaDisconnect(false);
    }
  }, [athleteId, dataSource, hasGarmin, mutateStravaCheck, mutateMe]);

  const hasChanges = selectedGroupId !== currentGroupId && selectedGroupId !== pendingGroup?.groupId;
  const groupLocked = hasActivities && !changesFromSaturday;

  /** Asks for the change from Saturday, or with `null` takes the waiting one back. */
  const savePendingGroup = async (groupId: string | null) => {
    if (!athleteId) return;
    setSaving(true);
    setFailed(null);
    try {
      const res = await fetch('/api/athletes', {
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({ id: athleteId, pendingGroupId: groupId }),
      });
      if (res.ok) {
        const data = await res.json();
        setPendingGroup(data.pendingGroup || null);
        setSelectedGroupId(currentGroupId);
        mutateMe();
      } else setFailed('group');
    } catch {
      setFailed('group');
    } finally {
      setSaving(false);
    }
  };

  const saveGroup = async () => {
    if (!athleteId || !hasChanges) return;
    setSaving(true);
    setFailed(null);
    setSaved(false);

    try {
      const res = await fetch('/api/athletes', {
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({ id: athleteId, groupId: selectedGroupId }),
      });

      if (res.ok) {
        setCurrentGroupId(selectedGroupId);
        localStorage.setItem('athlete_group_id', selectedGroupId);
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      } else setFailed('group');
    } catch {
      setFailed('group');
    } finally {
      setSaving(false);
    }
  };

  // Unfollow from the Following sheet — optimistic (drop the row + decrement
  // the count locally), matching the toggle on the peer teammate profile page.
  const handleUnfollow = async (followeeId: string) => {
    if (!athleteId || unfollowingId) return;
    setUnfollowingId(followeeId);
    setFailed(null);
    try {
      const res = await fetch('/api/athletes/follow', {
        method: 'DELETE',
        // The route checks that the caller IS followerId, from the verified
        // session — so this needs the bearer token, not just a content type.
        headers: await apiHeaders(true),
        body: JSON.stringify({ followerId: athleteId, followeeId }),
      });
      if (res.ok) {
        setFollowingList(prev => prev.filter(a => a.id !== followeeId));
        setFollowingCount(prev => Math.max(0, prev - 1));
      } else setFailed('unfollow');
    } catch {
      setFailed('unfollow'); // nothing changed locally, so nothing to roll back
    } finally {
      setUnfollowingId(null);
    }
  };

  if (!athleteId) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <User className="h-12 w-12 text-ink-400 mx-auto mb-4" />
          <h2 className="text-lg font-semibold mb-2">{t('noProfileFound')}</h2>
          <p className="text-ink-400 text-sm">
            {t('joinViaInvite')}
          </p>
        </div>
      </div>
    );
  }

  const initials = athleteName
    .split(' ')
    .map(n => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  async function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !athleteId) return;
    setUploadingPhoto(true);
    setFailed(null);
    try {
      // Shrunk here first (as the feed composer does): a phone photo is often over the
      // server's 4 MB limit, and the server re-encodes it to 1024 px anyway.
      const { blob, w } = await downscale(file, 2048, 0.85);
      // A HEIC this browser can't open (desktop Chrome, Firefox): the server can't either, so say
      // so now rather than "too large" for a file that was never going to be read.
      if (w === null && (/^image\/hei[cf]$/i.test(file.type || '') || /\.(heic|heif)$/i.test(file.name || ''))) { setFailed('photoFormat'); return; }
      const form = new FormData();
      form.append('file', blob === file ? file : new File([blob], 'avatar.jpg', { type: blob.type || 'image/jpeg' }));
      form.append('athleteId', athleteId);
      // apiHeaders(false) on purpose: no Content-Type, so fetch sets the
      // multipart boundary itself. The route gates athleteId on the session.
      const res = await fetch('/api/athletes/avatar', {
        method: 'POST',
        headers: await apiHeaders(false),
        body: form,
      });
      // A refusal from the hosting platform (a body it won't pass on) is not JSON.
      const data = await res.json().catch(() => ({} as { avatarUrl?: string; code?: string }));
      if (res.ok && data.avatarUrl) {
        setAvatarUrl(data.avatarUrl);
        // The cached /api/athletes/me still carries the OLD avatar, and picking a
        // file can blur and refocus the page — which is exactly when SWR
        // revalidates. Without this, that stale response could land after the
        // upload and put the previous photo back until the next refresh.
        mutateMe();
        // Flips the setup checklist's "add a photo" task straight away — this is
        // the only setup task you can complete without leaving the screen, so
        // it's the only one that needs a nudge rather than the checklist's own
        // revalidate-on-open.
        globalMutate(ONBOARDING_KEY);
      } else setFailed(avatarUploadFailure(res.status, data.code));
    } catch { setFailed('photo'); } // the existing photo stays
    finally {
      setUploadingPhoto(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  }

  const currentGroup = groups.find(g => g.id === currentGroupId);
  // The date range of the week this row opens. Prefer the week the loaded plan is
  // actually for — an athlete whose latest published plan is last week's should
  // read that week, not today's — and fall back to `getDisplayWeekStart`, the same
  // "current week" the Program page lands on (Saturday-20:00 rollover included),
  // so before the plan loads the row still can't name a week the Program page
  // wouldn't open.
  const programWeekLabel = formatPlanWeekRange(planWeekStart || getDisplayWeekStart(new Date()));

  // Days (0=Sun..6=Sat) that actually have a workout in the loaded plan.
  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const workoutDays = planWorkouts
    ? DAY_SHORT.map((_, d) => d).filter(d => shareTextForDay(planWorkouts, d) !== null)
    : [];
  const shareText = planWorkouts ? shareTextForDay(planWorkouts, shareDay) : null;

  const copyShareText = async () => {
    if (!shareText) return;
    try {
      await navigator.clipboard.writeText(shareText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked — the text is selectable in the box as a fallback
    }
  };

  // Trailing value preview for the Data Source landing row (which source is
  // actually active right now, in one word).
  const dataSourceLabel = connectionUnknown
    ? t('connectionUnknown')
    : !hasGarmin && !hasStrava
      ? t('noConnection')
      : hasGarmin && hasStrava
        ? (dataSource === 'strava' ? t('strava') : t('garminConnect'))
        : hasGarmin ? t('garminConnect') : t('strava');

  // ── What the connection rows are allowed to claim ────────────────────────────
  // The sub-label used to be `hasGarmin ? 'Connected' : 'Not connected'`, i.e. a
  // statement about a database column that hadn't changed since the day the
  // athlete connected. These read migration 101's sync stamps instead, so the row
  // moves when the connection does.
  const syncedAgo = (iso: string | null) =>
    iso ? format.relativeTime(new Date(iso), new Date()) : null;

  const statusLine = (state: ConnectionState, syncedAt: string | null) => {
    if (connectionUnknown) return t('connectionUnknown');
    if (state === 'none') return t('notConnected');
    if (state === 'failed') return t('reconnectNeeded');
    const ago = syncedAgo(syncedAt);
    // 'unknown' — connected but never stamped — falls through to the plain word,
    // since inventing a sync time would be the same lie in a new shape.
    return ago ? t('lastSynced', { ago }) : t('connected');
  };

  /**
   * The one sentence the history import is allowed to say. Null while the walk
   * has not reached this athlete, and null on `complete` with no oldest date —
   * "back to <nothing>" is not a claim, and a Garmin account with no runs in it
   * has no history to have finished importing.
   */
  const historyLine = () => {
    if (!hasGarmin || historyImport.state === 'none') return null;
    if (historyImport.state === 'importing') return t('historyImporting');
    if (!historyImport.oldest) return null;
    return t('historyComplete', {
      date: format.dateTime(new Date(historyImport.oldest), { month: 'short', year: 'numeric' }),
    });
  };

  /** A credential the provider has actually refused: the only state to act on. */
  const needsReconnect = (state: ConnectionState) => !connectionUnknown && state === 'failed';
  // R22 G1 (feedback 197/155): Garmin is stamped by the cron runs or no runs, so /api/athletes/me
  // says 'stale' after 3 days without one: a sync that stopped, and a reconnect is the remedy.
  const garminNeedsReconnect = needsReconnect(garminState) || (!connectionUnknown && garminState === 'stale');
  // "Needs attention" on the landing (2026-10-17): a provider that refused the
  // credential, or no data source at all — the two states in which runs stop
  // arriving. Not while the connection state is still unknown.
  const connectionBroken = !connectionUnknown && (garminNeedsReconnect || needsReconnect(stravaState) || (!hasGarmin && !hasStrava));
  const pushDead = pushHealth?.dead === true;

  const handleSignOut = async () => {
    // As the header's sign-out: every claim, then a hard navigation so nothing of
    // this account stays in memory behind the landing page.
    await signOutEverywhere();
    window.location.href = '/';
  };

  // Deleting an account is a request to the club, not a button that deletes: a
  // runner's history is the coach's record too, and there is no undo (Ofer's
  // default, 2026-10-17). The same request the app files (lib/account/ask-delete).
  const requestDeletion = async () => {
    setDeleteState('sending');
    setDeleteState(await askDelete(await apiHeaders(true).catch(() => ({})), athleteId));
  };

  return (
    <div className="max-w-lg mx-auto space-y-5 pb-8">
      <Sheet open={showDeleteSheet} onOpenChange={(o) => { setShowDeleteSheet(o); if (!o) setDeleteState('idle'); }} title={t('deleteAccount')}>
        <div className="space-y-3 px-1 pb-2">
          <DeleteAccountText state={deleteState} onSend={requestDeletion} />
          {typeof deleteState !== 'string' && deleteState.state !== 'error' && <DeleteFormNote />}
        </div>
      </Sheet>

      <Sheet
        open={showSyncModal}
        onOpenChange={(o) => { if (!o && syncModalStatus === 'syncing') return; setShowSyncModal(o); }}
        title={syncModalStatus === 'syncing' ? t('syncingActivities') : t('garminConnected')}
      >
        <div className="text-center py-2">
          {syncModalStatus === 'syncing' ? (
            <>
              <div className="bg-brand-600/20 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                <Loader2 className="h-8 w-8 text-brand-600 animate-spin" />
              </div>
              <p className="text-sm text-ink-400">{t('fetchingActivities')}</p>
            </>
          ) : (
            <>
              <div className="bg-accent-600/20 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                <CheckCircle2 className="h-8 w-8 text-accent-600" />
              </div>
              <p className="text-sm text-ink-400">
                {syncModalCount > 0
                  ? t('syncedActivities', { count: syncModalCount })
                  : t('connectedSuccessfully')}
              </p>
              {watchResent > 0 && (
                <p className="mt-3 rounded-xl bg-accent-600/10 px-3 py-2.5 text-sm font-bold text-accent-900">⌚ {t('watchResent', { count: watchResent })}</p>
              )}
              <button
                onClick={() => setShowSyncModal(false)}
                className="mt-5 w-full min-h-[48px] rounded-xl font-bold text-base bg-brand-600 hover:bg-brand-700 text-white transition-colors active:scale-[0.98]"
              >
                {t('letsGo')}
              </button>
            </>
          )}
        </div>
      </Sheet>

      {/* ═══ Following sheet — the athletes this profile follows, tap-through
          to their teammate profile, with an unfollow action per row ═══ */}
      <Sheet
        open={showFollowingSheet}
        onOpenChange={setShowFollowingSheet}
        title={
          <span className="flex items-center gap-2">
            {t('following')}
            {followingCount > 0 && (
              <span className="text-sm font-medium text-ink-400 tabular-nums">{followingCount}</span>
            )}
          </span>
        }
        trailingAction={
          <button
            onClick={() => setShowFollowingSheet(false)}
            className="p-1.5 rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
            aria-label={tCommon('close')}
          >
            <X className="h-5 w-5" />
          </button>
        }
        className="max-h-[80dvh]"
        bodyClassName="px-4 py-2"
      >
        {failed === 'unfollow' && <SaveFailed action className="pb-1" />}
        {followingList.length === 0 ? (
          <p className="text-center text-sm text-ink-400 py-8">{t('noFollowingYet')}</p>
        ) : (
          followingList.map(a => (
            <div key={a.id} className="flex items-center gap-3 py-2">
              {/* onNavigate closes the sheet: a route change does not unmount it,
                  so without this you land on the profile with the following list
                  still sitting over it. */}
              <AthleteLink
                athleteId={a.id}
                name={a.name}
                onNavigate={() => setShowFollowingSheet(false)}
                className="flex items-center gap-3 flex-1 min-w-0"
              >
                <FeedAvatar name={a.name} url={a.avatarUrl} />
                <span className="text-sm text-ink-700 truncate" dir="auto">{a.name}</span>
              </AthleteLink>
              <button
                onClick={() => handleUnfollow(a.id)}
                disabled={unfollowingId === a.id}
                className="min-h-[44px] shrink-0 text-xs font-medium px-3 py-1.5 rounded-lg border border-ink-300 text-ink-500 hover:text-ink-900 hover:border-ink-300 transition-colors disabled:opacity-50"
              >
                {unfollowingId === a.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t('unfollow')}
              </button>
            </div>
          ))
        )}
      </Sheet>

      {/* ═══ LANDING — the designer's frame (ProfileOverview: greeting, weekly
          km, updates, race, next workout + RSVP, week strip) over the
          iOS-Settings inset list of rows that drill into detail screens. ═══ */}
      {/* Outside both blocks below: the setup checklist's "add a photo" row opens
          this same picker, so it has to exist while the landing is unmounted. */}
      <input ref={photoInputRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} />

      {activeTab === null && (
        <>
          {/* ═══ THE TOP — photo, name, pack, the four numbers, one action ═══
              (ProfileHero inside; the week moved into the stats tab below). */}
          <ProfileOverview
            part="header"
            athleteId={athleteId}
            athleteName={athleteName}
            avatarUrl={avatarUrl}
            initials={initials}
            uploadingPhoto={uploadingPhoto}
            onPhotoClick={() => photoInputRef.current?.click()}
            onOpenSetup={() => setActiveTab('setup')}
            onFollowingClick={() => setShowFollowingSheet(true)}
            onEditProfile={() => setActiveTab('personalInfo')}
          />
          {failed === 'photo' && <SaveFailed className="text-center" />}
          {failed === 'photoTooLarge' && <SaveFailed className="text-center" text={t('photoTooLarge')} />}
          {failed === 'photoFormat' && <SaveFailed className="text-center" text={t('photoFormat')} />}

          {/* ═══ NEEDS ATTENTION — only when something is actually broken ═══
              The critical state that used to sit one screen deep: a connection the
              provider refused (the data source tab's own red state), or a phone
              the pushes stopped reaching (the feed's PushDeadBanner check). One
              button each, straight to where it is fixed. */}
          {(pushDead || connectionBroken) && (
            <section className="overflow-hidden rounded-card bg-card">
              <p className="flex items-center gap-2 bg-accent-red/10 px-4 py-2 text-xs font-extrabold text-accent-red">
                <AlertTriangle className="h-4 w-4" aria-hidden /> {t('needsAttention')}
              </p>
              {connectionBroken && (
                <AttentionRow
                  icon={Watch}
                  title={!hasGarmin && !hasStrava ? t('attentionNoSource') : t('attentionReconnect')}
                  body={!hasGarmin && !hasStrava ? t('attentionNoSourceBody') : t('attentionReconnectBody')}
                  action={!hasGarmin && !hasStrava ? t('connect') : t('reconnect')}
                  onClick={() => setActiveTab('datasource')}
                />
              )}
              {pushDead && (
                <AttentionRow
                  icon={BellRing}
                  title={t('attentionPushTitle')}
                  body={t('attentionPushBody')}
                  action={t('attentionFix')}
                  onClick={() => setActiveTab('notifications')}
                />
              )}
            </section>
          )}

          {/* ═══ THE PROFILE PROPER — the SAME component a teammate sees ═══
              Activity first (the athlete's own feed), then stats, records with the
              badges under them, and — the owner's only — every setting. Your
              profile and the profile someone else sees of you stay one
              implementation, so the peer view cannot fall behind. */}
          <AthleteProfileBody
            athleteId={athleteId}
            variant="owner"
            // No viewerId: on your OWN profile there is no follow state to
            // resolve, and omitting it keeps the SWR key byte-identical to the
            // one this page already fetches above, so the counts are free.
            onFollowingClick={() => setShowFollowingSheet(true)}
            weekSlot={
              <ProfileOverview
                part="week"
                athleteId={athleteId}
                athleteName={athleteName}
                avatarUrl={avatarUrl}
                initials={initials}
                uploadingPhoto={uploadingPhoto}
                onPhotoClick={() => photoInputRef.current?.click()}
                onOpenSetup={() => setActiveTab('setup')}
              />
            }
            settingsSlot={
              /* ═══ SETTINGS — every one the app has, in one tab (2026-10-17) ═══
                 They used to be split between this page, a Settings screen a
                 member could not reach on a phone, and the header's avatar menu
                 (language, sign out). The detail screens are unchanged; this is
                 the one door to all of them. */
              <div className="space-y-1">
                <InsetSection header={t('account')}>
                  <InsetRow icon={User} iconBg="bg-violet-500" label={t('personalInfo')} sublabel={t('personalInfoHint')} onClick={() => setActiveTab('personalInfo')} />
                  <InsetRow icon={Languages} iconBg="bg-sky-500" label={t('language')} value={locale === 'en' ? 'English' : 'עברית'} onClick={() => setActiveTab('notifications')} />
                  <InsetRow icon={UserCheck} iconBg="bg-indigo-500" label={t('following')} value={String(followingCount)} onClick={() => setShowFollowingSheet(true)} />
                  <InsetRow icon={Search} iconBg="bg-band-2" label={t('discoverMembers')} onClick={() => setActiveTab('discover')} />
                </InsetSection>

                <InsetSection header={t('training')}>
              <InsetRow
                icon={Dumbbell}
                iconBg="bg-brand-600"
                label={t('thisWeeksProgram')}
                value={programWeekLabel}
                // The plan on file isn't for this week — say which, rather than
                // letting the row imply the athlete is looking at the current one.
                sublabel={!planIsCurrent && planWeekStart ? t('latestPublishedWeek') : undefined}
                href="/dashboard/program"
              />
                  {!isAcademyOnly && <InsetRow icon={Users} iconBg="bg-band-2" label={t('paceGroup')} value={currentGroup?.name} onClick={() => setActiveTab('group')} />}
                  {planWorkouts && workoutDays.length > 0 && (
                    <InsetRow icon={Share2} iconBg="bg-teal-500" label={t('shareWorkout')} onClick={() => setActiveTab('share')} />
                  )}
                </InsetSection>
                {/* The personal week start was removed in settings rev 3 (Q7): weekly km is always the watch week. */}
                <ShoeManager athleteId={athleteId} />

                <InsetSection header={t('connections')}>
                  <InsetRow
                    icon={Activity}
                    iconBg={connectionBroken ? 'bg-accent-red' : 'bg-accent-600'}
                    label={t('activityDataSource')}
                    value={dataSourceLabel}
                    danger={connectionBroken}
                    onClick={() => setActiveTab('datasource')}
                  />
                </InsetSection>

                <InsetSection header={t('notificationsSection')}>
                  <InsetRow icon={BellRing} iconBg="bg-accent-red" label={t('notificationPrefs')} sublabel={pushDead ? t('attentionPushTitle') : undefined} onClick={() => setActiveTab('notifications')} />
                </InsetSection>

                <InsetSection header={t('myNumbers')}>
                  <InsetRow icon={Trophy} iconBg="bg-band-3" label={t('challenges')} onClick={() => setActiveTab('challenges')} />
                  <InsetRow icon={Medal} iconBg="bg-band-3" label={t('leaderboards')} onClick={() => setActiveTab('leaderboards')} />
                  <InsetRow icon={Route} iconBg="bg-band-2" label={t('myActivities')} href="/dashboard/activities" />
                </InsetSection>

                <InsetSection header={t('appSection')}>
                  {installable && <InsetRow icon={Smartphone} iconBg="bg-brand-600" label={t('installApp')} onClick={() => setShowInstall(true)} />}
                  {isAcademyMember && <InsetRow icon={GraduationCap} iconBg="bg-brand-600" label={tg('entryRow')} sublabel={tg('entryRowSub')} href={ACADEMY_GUIDE_PATH} />}
                  <MapPrefsRow />
                  <InsetRow icon={Sparkles} iconBg="bg-brand-600" label={t('whatsNew')} value={APP_VERSION} href="/dashboard/whats-new" />
                </InsetSection>

                <InsetSection>
                  <InsetRow icon={LogOut} iconBg="bg-ink-400" label={tCommon('signOut')} danger onClick={handleSignOut} />
                  <InsetRow icon={Trash2} iconBg="bg-ink-400" label={t('deleteAccount')} danger onClick={() => setShowDeleteSheet(true)} />
                </InsetSection>
              </div>
            }
          />
        </>
      )}

      {/* ═══ DETAIL: Setup checklist — already on the light system, so it sits
          outside the dark wrapper below and needs no back-nav of its own here
          (SetupChecklist renders a light one). ═══ */}
      {showInstall && (
        <InstallGuide canPrompt={false} memberName={athleteName || null} onLater={() => setShowInstall(false)} />
      )}

      {activeTab === 'setup' && failed === 'photo' && <SaveFailed className="text-center" />}
      {activeTab === 'setup' && failed === 'photoTooLarge' && <SaveFailed className="text-center" text={t('photoTooLarge')} />}
      {activeTab === 'setup' && failed === 'photoFormat' && <SaveFailed className="text-center" text={t('photoFormat')} />}
      {activeTab === 'setup' && (
        <SetupChecklist
          onBack={() => setActiveTab(null)}
          onNavigate={(tab, focus) => setActiveTab(tab, focus)}
          onPickPhoto={() => photoInputRef.current?.click()}
        />
      )}

      {/* ═══ DETAIL SCREENS — still on the original dark palette; only the
          landing above has been rebuilt on the designer's light system. This
          panel paints the main area dark for them, bleeding past main's own
          px-4/pt-5 so there's no light gutter, because (app)/layout.tsx now
          lists /dashboard/profile as a light route and a `text-ink-700` heading
          would otherwise be invisible on #DFDFDF. The back-nav lives inside it
          for the same reason. Delete the wrapper once these screens have
          frames of their own. ═══ */}
      {activeTab !== null && activeTab !== 'setup' && (
        <div className="-mx-4 -mt-5 min-h-[100dvh] bg-page px-4 pt-5 space-y-5">
          <BackNav label={t('title')} onBack={() => setActiveTab(null)} />

      {/* ═══ DETAIL: Pace Group Selection ═══ */}
      {activeTab === 'group' && (
        <div className="rounded-card bg-card/80 border border-page/50 p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-brand-600/15 flex items-center justify-center">
                <Users className="h-4.5 w-4.5 text-brand-600" />
              </div>
              <h2 className="font-semibold text-ink-700">{t('paceGroup')}</h2>
            </div>
            {saved && (
              <div className="flex items-center gap-1.5 text-accent-900">
                <CheckCircle2 className="h-4 w-4" />
                <span className="text-xs font-medium">{t('saved')}</span>
              </div>
            )}
          </div>

          {/* iOS Settings-style single-select list — checkmark on the selected
              row, matching the InsetRow list one screen earlier instead of a
              differently-styled stack of card buttons. */}
          {/* The rule, with this week's dates: a move never lands mid-week. */}
          {changesFromSaturday && !groupLocked && !pendingGroup && (
            <div className="mb-3 flex items-start gap-2.5 rounded-xl bg-band-3/10 px-3.5 py-3">
              <CalendarClock className="mt-0.5 h-4.5 w-4.5 shrink-0 text-band-3-ink" />
              <p className="text-xs font-medium text-ink-700">
                {tp('selfRule', {
                  date: dayMonth(groupChangeDate(israelToday())),
                  n: laneOf(groups.find(g => g.id === currentGroupId)?.name) || '–',
                })}
              </p>
            </div>
          )}

          {/* The move waiting for Saturday, and the way to take it back. */}
          {changesFromSaturday && pendingGroup && (
            <div className="mb-3 flex items-center justify-between gap-3 rounded-xl bg-brand-600/10 px-3.5 py-2.5">
              <div>
                <p className="text-xs font-medium text-ink-700">
                  {t('groupChangePending', {
                    group: groups.find(g => g.id === pendingGroup.groupId)?.name ?? '',
                    date: pendingGroup.from.slice(8, 10) + '.' + pendingGroup.from.slice(5, 7),
                  })}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-400">
                  {t('groupChangePendingNote', { current: groups.find(g => g.id === currentGroupId)?.name ?? '' })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => savePendingGroup(null)}
                disabled={saving}
                className="shrink-0 text-xs font-semibold text-brand-600"
              >
                {t('groupChangeCancel')}
              </button>
            </div>
          )}

          {/* The same three tiles as the coach's pack sheet (components/packs/PackSwitch). */}
          <div className={cn((saving || groupLocked) && 'opacity-60 pointer-events-none')}>
            <PackTiles
              groups={groups}
              currentId={currentGroupId}
              pickedId={selectedGroupId === currentGroupId ? null : selectedGroupId}
              onPick={setSelectedGroupId}
              pendingId={changesFromSaturday ? pendingGroup?.groupId : null}
            />
          </div>

          {groupLocked && (
            <p className="text-xs text-ink-400 mt-3 text-center">{t('groupLocked')}</p>
          )}

          {changesFromSaturday && hasChanges && !groupLocked && (
            <p className="mt-2 text-center text-xs text-ink-400">⌚ {tp('selfWatch')}</p>
          )}

          {failed === 'group' && <SaveFailed className="mt-3 text-center" />}

          {hasChanges && !groupLocked && (
            <button
              // The button names the pack and the day, so it IS the confirmation —
              // no second sheet asking the same thing (mockup: switch-mockup.html).
              onClick={changesFromSaturday ? () => savePendingGroup(selectedGroupId) : saveGroup}
              disabled={saving}
              className="mt-4 w-full bg-brand-600 hover:bg-brand-700 text-white font-semibold px-4 py-3 rounded-xl transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('saving')}
                </>
              ) : (
                <>
                  <Save className="h-4 w-4" />
                  {changesFromSaturday
                    ? tp('selfButton', { n: laneOf(groups.find(g => g.id === selectedGroupId)?.name) || '–' })
                    : t('saveGroupChange')}
                </>
              )}
            </button>
          )}
        </div>
      )}


      {/* ═══ DETAIL: Data Source - Connect Strava/Garmin ═══ */}
      {activeTab === 'datasource' && (
        <div ref={garminSectionRef} className="rounded-card bg-card/80 border border-page/50 p-5">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-9 h-9 rounded-lg bg-brand-600/15 flex items-center justify-center">
              <Activity className="h-4.5 w-4.5 text-brand-600" />
            </div>
            <h2 className="font-semibold text-ink-700">{t('activityDataSource')}</h2>
          </div>

          <div className="space-y-3">
            {/* Garmin status */}
            <div className={cn(
              'rounded-xl border overflow-hidden',
              garminNeedsReconnect ? 'border-accent-red/30 bg-accent-red/5'
                : hasGarmin ? 'border-accent-600/30 bg-accent-600/5' : 'border-page/50 bg-page/30'
            )}>
              <div className="flex items-center justify-between px-4 py-3">
                <div className="flex items-center gap-3">
                  <Watch className={cn('h-5 w-5',
                    garminNeedsReconnect ? 'text-accent-red' : hasGarmin ? 'text-accent-600' : 'text-ink-400')} />
                  <div>
                    <p className={cn('text-sm font-medium', hasGarmin ? 'text-ink-700' : 'text-ink-400')}>{t('garminConnect')}</p>
                    <p className={cn('text-2xs', garminNeedsReconnect ? 'text-accent-red-ink' : 'text-ink-400')}>
                      {statusLine(garminState, garminSyncedAt)}
                    </p>
                    {historyLine() && (
                      <p className="text-2xs text-ink-400/80 mt-0.5">{historyLine()}</p>
                    )}
                  </div>
                </div>
                {/* A refused credential offers the connect form rather than a green
                    badge — re-entering the password is the whole remedy, and the
                    form below already exists two lines down. */}
                {hasGarmin && !garminNeedsReconnect ? (
                  <span className="text-3xs font-bold px-2 py-0.5 rounded-full bg-accent-600/15 text-accent-900">{t('connected')}</span>
                ) : (
                  <button
                    onClick={() => setConnectingGarmin(!connectingGarmin)}
                    className="min-h-[44px] text-xs font-medium px-3 py-1.5 rounded-lg bg-brand-600/10 text-brand-600 hover:bg-brand-600/20 transition-colors"
                  >
                    {garminNeedsReconnect ? t('reconnect') : t('connect')}
                  </button>
                )}
              </div>
              {connectingGarmin && (!hasGarmin || garminNeedsReconnect) && (
                <div className="px-4 pb-4 space-y-3 border-t border-page/30 pt-3">
                  <input
                    type="email"
                    id="garmin-email"
                    name="garmin-email"
                    autoComplete="off"
                    placeholder={t('garminEmail')}
                    value={garminEmail}
                    onChange={e => setGarminEmail(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-lg bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50"
                  />
                  {!mfaRequired && (
                    <PasswordInput
                      id="garmin-password"
                      name="garmin-password"
                      autoComplete="off"
                      placeholder={t('garminPassword')}
                      value={garminPassword}
                      onChange={e => setGarminPassword(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-lg bg-page/50 border border-page/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-brand-600/50"
                    />
                  )}
                  {mfaRequired && (
                    <div className="space-y-2">
                      <p className="text-xs text-band-3-ink">{t('verificationCodeSent')}</p>
                      <input
                        type="text"
                        placeholder={t('sixDigitCode')}
                        value={mfaCode}
                        onChange={e => setMfaCode(e.target.value)}
                        maxLength={6}
                        className="w-full px-3 py-2.5 rounded-lg bg-page/50 border border-band-3/50 text-sm text-ink-700 placeholder-ink-400 focus:outline-none focus:border-band-3 text-center text-lg tracking-widest"
                      />
                    </div>
                  )}
                  {garminError && (
                    <p className="text-xs text-accent-red">{garminError}</p>
                  )}
                  <button
                    onClick={async () => {
                      setGarminError(null);
                      setGarminLoading(true);
                      try {
                        let authRes;
                        const sentResume = mfaRequired && !!mfaResumeId;
                        if (mfaRequired && (mfaCode || mfaResumeId)) {
                          authRes = await fetch('/api/garmin/authenticate', {
                            method: 'POST',
                            headers: await apiHeaders(true),
                            body: JSON.stringify({ email: garminEmail, ...mfaTapBody(mfaCode, mfaSessionId, mfaResumeId), timeZone: phoneZone() }),
                          });
                        } else {
                          if (!garminEmail || !garminPassword) { setGarminLoading(false); return; }
                          authRes = await fetch('/api/garmin/authenticate', {
                            method: 'POST',
                            headers: await apiHeaders(true),
                            body: JSON.stringify({ email: garminEmail, password: garminPassword, timeZone: phoneZone() }),
                          });
                        }
                        const authData = await authRes.json();
                        // Rate-limited after the code was accepted: keep the resume id so the next tap resumes.
                        setMfaResumeId(nextResumeSessionId(authData));
                        if (resumeNeedsRestart(sentResume, authRes.ok, authData)) {
                          setMfaRequired(false);
                          setMfaCode('');
                          setGarminError(garminBusy(authData) || t(garminErrorKey(authRes.status, authData)));
                          setGarminLoading(false);
                          return;
                        }
                        if (authData.mfaRequired) {
                          setMfaRequired(true);
                          setMfaSessionId(authData.sessionId);
                          setGarminLoading(false);
                          return;
                        }
                        if (!authRes.ok) {
                          setGarminError(garminBusy(authData) || t(garminErrorKey(authRes.status, authData)));
                          setGarminLoading(false);
                          return;
                        }
                        // The route stored the credential on this member's row
                        // (session-gated, self only) and answers with a status —
                        // nothing to post back.
                        if (authData.connected) {
                          setWatchResent(authData.watchResent || 0);
                          setHasGarmin(true);
                          // Re-read rather than trusting the local flip: a reconnect
                          // has to clear a `failed` state that only the server knows
                          // about, and without this the row would keep asking to be
                          // reconnected until the next revalidation.
                          setGarminState('unknown');
                          mutateMe();
                          setConnectingGarmin(false);
                          setMfaRequired(false);
                          setMfaCode('');
                          setGarminEmail('');
                          setGarminPassword('');
                          setShowSyncModal(true);
                          setSyncModalStatus('syncing');
                          try {
                            const syncRes = await fetch('/api/garmin/sync-activities', {
                              method: 'POST',
                              headers: await bearerHeaders(),
                              body: JSON.stringify({ athleteId }),
                            });
                            if (syncRes.ok) {
                              const syncData = await syncRes.json();
                              setSyncModalCount(syncData.synced || 0);
                              if (syncData.synced > 0) setHasActivities(true);
                            }
                          } catch {}
                          setSyncModalStatus('done');
                          setHasSynced(true);
                        } else {
                          setGarminError(t('garminFailed'));
                        }
                      } catch {
                        setGarminError(t('garminFailed'));
                      } finally {
                        setGarminLoading(false);
                      }
                    }}
                    disabled={garminLoading || (mfaRequired ? !mfaCode && !mfaResumeId : (!garminEmail || !garminPassword))}
                    className="w-full bg-accent-700 hover:opacity-90 text-white font-semibold px-4 py-2.5 rounded-lg transition-colors disabled:opacity-50 flex items-center justify-center gap-2 text-sm"
                  >
                    {garminLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Watch className="h-4 w-4" />
                    )}
                    {garminLoading ? t('connecting') : mfaRequired ? t('verifyCode') : t('connectGarmin')}
                  </button>
                </div>
              )}
            </div>

            {/* Strava status - only show if admin enabled or already connected */}
            {(stravaEnabled || hasStrava) && (
              <div className={cn(
                'flex items-center justify-between px-4 py-3 rounded-xl border',
                needsReconnect(stravaState) ? 'border-accent-red/30 bg-accent-red/5'
                  : hasStrava ? 'border-band-3/30 bg-band-3/5' : 'border-page/50 bg-page/30'
              )}>
                <div className="flex items-center gap-3">
                  <Activity className={cn('h-5 w-5',
                    needsReconnect(stravaState) ? 'text-accent-red' : hasStrava ? 'text-band-3' : 'text-ink-400')} />
                  <div>
                    <p className={cn('text-sm font-medium', hasStrava ? 'text-ink-700' : 'text-ink-400')}>{t('strava')}</p>
                    <p className={cn('text-2xs', needsReconnect(stravaState) ? 'text-accent-red-ink' : 'text-ink-400')}>
                      {statusLine(stravaState, stravaSyncedAt)}
                    </p>
                  </div>
                </div>
                {/* Same as Garmin: a revoked authorization re-runs the OAuth button
                    below, which is the only thing that can fix it. */}
                {hasStrava && !needsReconnect(stravaState) ? (
                  // Connected — plus the way out. Before this there was none at all:
                  // a member who authorised the wrong Strava account could not undo
                  // it from anywhere in the app, and it took a hand-written UPDATE.
                  // Second tap required, and the label says the history survives.
                  <div className="flex items-center gap-2">
                    <span className="text-3xs font-bold px-2 py-0.5 rounded-full bg-band-3/15 text-band-3-ink">{t('connected')}</span>
                    {confirmStravaDisconnect ? (
                      <button
                        onClick={disconnectStrava}
                        disabled={disconnectingStrava}
                        className="text-3xs font-bold px-2 py-1 rounded-lg bg-accent-red/15 text-accent-red-ink hover:bg-accent-red/25 transition-colors disabled:opacity-50 inline-flex items-center gap-1"
                      >
                        {disconnectingStrava && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                        {t('stravaDisconnectConfirm')}
                      </button>
                    ) : (
                      <button
                        onClick={() => setConfirmStravaDisconnect(true)}
                        className="text-3xs font-medium text-ink-400 hover:text-ink-700 transition-colors underline decoration-dotted underline-offset-2"
                      >
                        {t('stravaDisconnect')}
                      </button>
                    )}
                  </div>
                ) : (
                  // Authenticated: the link branch of /api/strava is self-or-staff gated,
                  // because its `state` decides whose row the returning Strava tokens land on.
                  <StravaConnectButton
                    athleteId={athleteId}
                    label={needsReconnect(stravaState) ? t('reconnect') : t('connect')}
                    connectingLabel={t('connecting')}
                    onFailed={() => setStravaLinkNotice('failed')}
                    className="min-h-[44px] text-xs font-medium px-3 py-1.5 rounded-lg bg-[#fc5200]/10 text-[#fc5200] hover:bg-[#fc5200]/20 transition-colors disabled:opacity-50"
                  />
                )}
              </div>
            )}

            {/* The connect button above authorises whatever Strava account the
                browser happens to be signed in to — and offers SIGNUP to anyone who
                isn't signed in at all, which is how a member ends up linked to an
                empty account they created at the prompt. One line of copy is the
                cheapest place to stop it. */}
            {(stravaEnabled || hasStrava) && !hasStrava && (
              <p className="mt-2 text-2xs text-ink-400 leading-relaxed">{t('stravaConnectHint')}</p>
            )}

            {stravaLinkNotice && (
              <p role="status" className={`mt-2 text-xs font-semibold ${stravaLinkNotice === 'connected' ? 'text-[#15803d]' : 'text-accent-red-ink'}`}>
                {t(stravaLinkNotice === 'connected' ? 'stravaLinked' : stravaLinkNotice === 'stays' ? 'stravaStaysForNow' : 'stravaLinkFailed')}
              </p>
            )}

            {/* Linked, token works, and the account holds nothing. Named rather than
                hinted at: the member cannot tell two Strava accounts apart from a
                pill, but they recognise their own display name instantly. */}
            {stravaLooksWrong && (
              <div className="mt-3 rounded-xl border border-accent-red/30 bg-accent-red/5 px-4 py-3">
                <p className="text-sm font-semibold text-accent-red-ink">{t('stravaEmptyTitle')}</p>
                <p className="mt-1 text-2xs text-ink-500 leading-relaxed">
                  {t('stravaEmptyBody', {
                    account: stravaCheck?.stravaName || `Strava ${stravaCheck?.stravaAthleteId ?? ''}`.trim(),
                  })}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <StravaConnectButton
                    athleteId={athleteId}
                    switchAccount
                    label={t('stravaSwitchAccount')}
                    connectingLabel={t('connecting')}
                    onFailed={() => setStravaLinkNotice('failed')}
                    className="min-h-[44px] text-xs font-medium px-3 py-1.5 rounded-lg bg-[#fc5200]/10 text-[#fc5200] hover:bg-[#fc5200]/20 transition-colors disabled:opacity-50"
                  />
                  {confirmStravaDisconnect ? (
                    <button
                      onClick={disconnectStrava}
                      disabled={disconnectingStrava}
                      className="min-h-[44px] text-xs font-medium px-3 py-1.5 rounded-lg bg-accent-red/15 text-accent-red-ink hover:bg-accent-red/25 transition-colors disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      {disconnectingStrava && <Loader2 className="h-3 w-3 animate-spin" />}
                      {t('stravaDisconnectConfirm')}
                    </button>
                  ) : (
                    <button
                      onClick={() => setConfirmStravaDisconnect(true)}
                      className="min-h-[44px] text-xs font-medium px-3 py-1.5 rounded-lg border border-ink-300 text-ink-500 hover:text-ink-900 transition-colors"
                    >
                      {t('stravaDisconnect')}
                    </button>
                  )}
                </div>
                <p className="mt-2 text-2xs text-ink-400">{t('stravaDisconnectKeepsHistory')}</p>
              </div>
            )}
          </div>


          {(failed === 'strava' || failed === 'source') && <SaveFailed action={failed === 'strava'} className="mt-3 text-center" />}
          {failed === 'stravaStays' && <SaveFailed text={t('stravaStaysForNow')} className="mt-3 text-center" />}

          {/* Switch source (shown if both connected) */}
          {hasStrava && hasGarmin && (
            <button
              onClick={async () => {
                const newSource = dataSource === 'strava' ? 'garmin' : 'strava';
                setFailed(null);
                const res = await fetch('/api/admin/athlete-source', {
                  method: 'PATCH',
                  headers: await bearerHeaders(),
                  body: JSON.stringify({ athleteId, dataSource: newSource }),
                }).catch(() => null);
                if (!res?.ok) { setFailed('source'); return; } // the old source stays, on screen too
                setDataSource(newSource);
                // The cached /api/athletes/me still says the old source, and it is
                // what the landing row's preview reads — without this the two
                // disagree until the next revalidation.
                mutateMe();
              }}
              className="mt-4 w-full border border-ink-300 hover:border-ink-300 text-ink-500 hover:text-ink-900 font-medium px-4 py-3 rounded-xl transition-colors flex items-center justify-center gap-2"
            >
              <Activity className="h-4 w-4" />
              {dataSource === 'strava' ? t('switchToGarmin') : t('switchToStrava')}
            </button>
          )}

          {!connectionUnknown && !hasGarmin && !hasStrava && (
            <div className="mt-4 flex items-center gap-2 text-sm text-band-3-ink bg-band-3/10 border border-band-3/20 rounded-xl px-4 py-3">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>{t('noDataSource')}</span>
            </div>
          )}

          {/* Manual Sync button — always shown for Strava; for Garmin only
              while they have zero activities yet (Garmin already auto-syncs
              via the connect flow + cron, this is just the first kick).
              Fires whichever connected source(s) apply. */}
          {!hasSynced && (hasStrava || (hasGarmin && !hasActivities)) && (
            <div className="mt-4 pt-4 border-t border-page/30">
              <button
                onClick={async () => {
                  setSyncing(true);
                  setSyncResult(null);
                  try {
                    const calls = [];
                    const syncHeaders = await bearerHeaders();
                    if (hasStrava) {
                      calls.push(fetch('/api/strava/sync-activities', {
                        method: 'POST',
                        headers: syncHeaders,
                        body: JSON.stringify({ athleteId }),
                      }));
                    }
                    if (hasGarmin) {
                      calls.push(fetch('/api/garmin/sync-activities', {
                        method: 'POST',
                        headers: syncHeaders,
                        body: JSON.stringify({ athleteId }),
                      }));
                    }
                    const results = await Promise.allSettled(calls);
                    let totalSynced = 0;
                    let missed = false; // a source that did not answer is not "0 new runs"
                    for (const r of results) {
                      if (r.status === 'fulfilled' && r.value.ok) {
                        const d = await r.value.json();
                        totalSynced += d.synced || 0;
                      } else missed = true;
                    }
                    setSyncResult(missed ? t('syncFailed') : t('syncedNewActivities', { count: totalSynced }));
                  } catch {
                    setSyncResult(t('syncFailed'));
                  } finally {
                    setSyncing(false);
                    setTimeout(() => setSyncResult(null), 4000);
                  }
                }}
                disabled={syncing}
                className="w-full border border-ink-300 hover:border-brand-600/50 hover:bg-brand-600/5 text-ink-500 hover:text-ink-900 font-medium px-4 py-3 rounded-xl transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {syncing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('syncing')}
                  </>
                ) : (
                  <>
                    <Activity className="h-4 w-4" />
                    {hasStrava && hasActivities ? t('syncStravaActivities') : t('syncActivitiesNow')}
                  </>
                )}
              </button>
              {syncResult && (
                <p className={cn('text-xs mt-2 text-center', syncResult.includes(t('syncFailed')) ? 'text-accent-red' : 'text-accent-900')}>
                  {syncResult}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* ═══ DETAIL: Statistics — all-time numbers, PRs, volume, races, streaks ═══ */}
      {activeTab === 'statistics' && (
        <StatisticsScreen athleteId={athleteId} athleteName={athleteName} />
      )}

      {/* ═══ DETAIL: Badges & Achievements ═══ */}
      {activeTab === 'badges' && (
        <BadgesGrid athleteId={athleteId} />
      )}

      {/* ═══ DETAIL: Challenges (roadmap #13, Phase 4) ═══ */}
      {activeTab === 'challenges' && (
        <ChallengesGrid athleteId={athleteId} />
      )}

      {/* ═══ DETAIL: Leaderboards (roadmap #12) ═══ */}
      {activeTab === 'leaderboards' && (
        <LeaderboardsScreen athleteId={athleteId} groupId={currentGroupId || null} />
      )}

      {/* ═══ DETAIL: Member Discovery (roadmap #21, Phase 6) ═══ */}
      {activeTab === 'discover' && (
        <MemberDiscovery viewerId={athleteId} />
      )}

      {/* ═══ DETAIL: Share a workout — shareable text for WhatsApp / social ═══ */}
      {activeTab === 'share' && planWorkouts && workoutDays.length > 0 && (
        <div className="rounded-card bg-card/80 border border-page/50 p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-brand-600/15 flex items-center justify-center">
                <Share2 className="h-4.5 w-4.5 text-brand-600" />
              </div>
              <div>
                <h2 className="font-semibold text-ink-700">Share a workout</h2>
                {!planIsCurrent && planWeekStart && (
                  <p className="text-xs text-ink-400">Latest plan · week of {planWeekStart}</p>
                )}
              </div>
            </div>
          </div>

          {/* Day picker — only days that have a workout. Shared SegmentedControl
              (40px-min-height segments) instead of a row of ~28px pill buttons. */}
          <SegmentedControl
            value={String(shareDay)}
            onChange={(v) => setShareDay(Number(v))}
            options={workoutDays.map(d => ({ value: String(d), label: DAY_SHORT[d] }))}
            className="mb-3"
          />

          {shareText ? (
            <>
              <pre className="bg-page/60 border border-page/50 rounded-xl p-4 text-sm text-ink-700 whitespace-pre-wrap font-mono leading-relaxed max-h-72 overflow-y-auto">
{shareText}
              </pre>
              <button
                onClick={copyShareText}
                className="mt-3 w-full bg-brand-600 hover:bg-brand-700 text-white font-semibold px-4 py-3 rounded-xl transition-colors flex items-center justify-center gap-2"
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4" />
                    {tCommon('copied')}
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    {t('copyWorkout')}
                  </>
                )}
              </button>
              <p className="text-2xs text-ink-400 mt-2 text-center">
                Paces shown as ❶ (❷) ((❸)) for the three groups.
              </p>
            </>
          ) : (
            <p className="text-sm text-ink-400 text-center py-4">Rest day — no workout to share.</p>
          )}
        </div>
      )}

      {/* ═══ DETAIL: Notification preferences (per-user category toggles) ═══ */}
      {activeTab === 'notifications' && (
        <NotificationPrefs athleteId={athleteId} />
      )}

      {/* ═══ DETAIL: Personal info (name / birth date / gender / shoe+shirt
          size / phone) — was only reachable via Settings, which is gated to
          admin on mobile (role_mobile_tab_permissions), so every non-admin
          athlete had no way to reach it at all. Profile is always one of the
          4 primary tabs, so this is the actual reachable home for it. ═══ */}
      {activeTab === 'personalInfo' && (
        <PersonalInfo athleteId={athleteId} focusField={focusField} />
      )}
        </div>
      )}

      {/* The version line doubles as the way into "What's new" — the release history. */}
      <Link href="/dashboard/whats-new" className="mx-auto mt-6 mb-2 flex min-h-[44px] w-fit items-center px-3 text-center text-xs text-ink-400 active:text-brand-600">
        {t('versionLine', { version: APP_VERSION })} · <span className="ms-1 font-semibold text-brand-600">{t('whatsNewLink')}</span>
      </Link>
    </div>
  );
}

/** One broken thing, one button to where it is fixed (the landing's "needs attention"). */
function AttentionRow({ icon: Icon, title, body, action, onClick }: {
  icon: typeof Watch; title: string; body: string; action: string; onClick: () => void;
}) {
  return (
    <div className="flex items-center gap-3 border-t border-page/60 px-4 py-3 first:border-t-0">
      <span className="grid h-10 w-10 flex-none place-items-center rounded-xl bg-accent-red/10 text-accent-red">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-extrabold text-ink-900">{title}</span>
        <span className="block text-xs leading-snug text-ink-400">{body}</span>
      </span>
      <button type="button" onClick={onClick} className="min-h-[36px] flex-none rounded-full bg-accent-red px-4 text-xs font-extrabold text-white">
        {action}
      </button>
    </div>
  );
}
