'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { FeedScopeButton } from '@/components/feed/FeedScopeButton';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { User, LogOut, X, Bug, Bell, Eye, Search as SearchIcon } from 'lucide-react';
import { cn, GROUP_NEUTRAL_HEX, memberPackName, resolveGroup } from '@/lib/utils';
import { SizedImg } from '@/components/SizedImg';
import { apiHeaders, useApi } from '@/lib/api';
import { visibleUnread, readCleared, type HistoryItem } from '@/lib/notifications/history';
import { getSupabase } from '@/lib/supabase/client';
import { signOutEverywhere } from '@/lib/auth/sign-out';
import { resolveNavItems, type TabPermission } from '@/lib/nav-items';
import { useTraineeV2 } from '@/lib/trainee/v2';
import { getViewMode, stopViewAs, useIsSuperUser, MAINTENANCE_MODE, STAFF_ROLES } from '@/lib/impersonation';
import { activeNavRole } from '@/lib/role-views';
import { hasRole } from '@/lib/auth/roles';
import { useShoesShown, withoutShoeAlerts } from '@/lib/features/use-shoes-shown';
import { isViewingPerson, openViewAsChooser } from '@/lib/view-as-person';
import { RoleSwitcher, useRoleViews, ViewBadge, ViewMenuRow, ViewSwitchToast } from '@/components/RoleSwitcher';
import { RoleWelcome } from '@/components/RoleWelcome';
import { InsetSection, InsetRow, LoadError, PartialNote, Sheet, Spinner } from '@/components/ui';
import { LocaleSwitcher } from '@/components/LocaleSwitcher';
import { AthleteLink } from '@/components/AthleteLink';
import { ShelterButton, useShelterSwitch } from '@/components/shelter/ShelterButton';
import { SetupPill } from '@/components/onboarding/SetupPill';
import { useOnePlanner } from '@/components/web-admin/use-one-planner';

// The nav list, the role rules and the force-adds live in @/lib/nav-items — this
// file kept its own copy of all three, and the copy was missing the academy
// force-add, so an athlete whose role is plain `runner` but who IS in the
// academy got the tab on their phone and not on their laptop. One source of
// truth now; see resolveNavItems.
//
// (Photos, like the store and benefits, lives in the mobile "More" sheet only.)

export function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations('nav');
  const th = useTranslations('header');
  const tc = useTranslations('common');
  const [isAthlete, setIsAthlete] = useState(false);
  const [athleteId, setAthleteId] = useState<string | null>(null);
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [showGroupPicker, setShowGroupPicker] = useState(false);
  const [groupSaveFailed, setGroupSaveFailed] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  // Two independent answers to "is this the super user?", either of which is
  // enough: the local one (useIsSuperUser, available immediately) and the
  // `isSuper` that /api/auth/me derives from the verified session below. Neither
  // alone was reliable — see the hook's comment.
  const localSuper = useIsSuperUser();

  // Everything the shell needs on mount goes through useApi (SWR) rather than a
  // raw fetch, because the BottomTabBar needs the same two answers and both used
  // to ask independently — /api/admin/tab-permissions and /api/auth/me were
  // fetched TWICE on every single page view, and each of those requests pays a
  // full session verification server-side. SWR keys them, so the pair now
  // resolves once and both components read the same result.
  const { data: permsData, isLoading: permsLoading } = useApi<{ permissions?: TabPermission[] }>(
    '/api/admin/tab-permissions',
  );
  const permissions = permsData?.permissions || [];
  const permissionsLoaded = !permsLoading;

  const { data: meData } = useApi<{ role?: string; roles?: string[]; isAcademy?: boolean; academyOnly?: boolean; isSuper?: boolean; isCoreRunner?: boolean }>(
    userEmail ? '/api/auth/me' : null,
  );
  const userRole = meData?.role || null;
  const isSuper = localSuper || !!meData?.isSuper;
  // Academy membership is the `is_academy` flag, not a role, so it decides a nav
  // entry that no permission row can express. The bar has always read it; this
  // header didn't, which is the drift the shared resolver closes.
  const isAcademyMember = !!meData?.isAcademy;
  const isCoreRunner = !!meData?.isCoreRunner;
  // The trainee experience v2 names a trainee's academy tab "לוח" (lib/nav-items.ts).
  // An academy-only trainee has it regardless of the switch, as in useNavIdentity (the phone's bar).
  const traineeV2Switch = useTraineeV2();
  const traineeV2 = traineeV2Switch || !!meData?.academyOnly;

  // Also shared — NotificationCenter and the profile page ask for it too.
  const { data: groupsData } = useApi<{ groups?: Array<{ id: string; name: string }> } | Array<{ id: string; name: string }>>(
    athleteId ? '/api/groups' : null,
  );
  const availableGroups = Array.isArray(groupsData) ? groupsData : (groupsData?.groups || []);

  // The badge next to the logo. This used to be its own query — the browser read
  // `groups.name` straight out of PostgREST by id — while the list right above
  // already contained that row. So the pill cost a second round trip to say
  // something the group picker beside it had loaded anyway, and it was the only
  // reason the client needed table access at all.
  const myGroup = availableGroups.find(g => g.id === groupId);
  const resolvedGroup = myGroup ? resolveGroup(myGroup.name) : null;
  const groupName = myGroup ? memberPackName(myGroup.name) || null : null;
  const groupColor = resolvedGroup?.hex || GROUP_NEUTRAL_HEX;
  const groupInk = resolvedGroup?.inkHex || GROUP_NEUTRAL_HEX;

  // The bell needs a COUNT to render, not the history. It used to pull the whole
  // 50-row inbox — actor joins, aggregation and the batched row-action lookups —
  // on every page view, to derive one number and then show at most 6 rows behind
  // a tap. The number now comes from the endpoint that only counts, and the rows
  // load when the sheet actually opens.
  // The bell's number and the inbox's highlighted rows are ONE list (PWA F1, 2026-11-24): the
  // count used to come from /api/notifications/unread (raw rows + chat, bursts counted per row)
  // while the inbox highlighted aggregated rows, so "2" on the bell matched nothing you could
  // point at. Both now read the inbox and count `visibleUnread` — the same key the inbox page
  // uses, so opening it paints from this fetch. (The app-icon badge set by push still counts
  // notifications; it is the OS's number, not this one.)
  const inboxKey = athleteId ? `/api/notifications/inbox?athleteId=${encodeURIComponent(athleteId)}` : null;
  const { data: inboxData, error: inboxError, isLoading: inboxLoading, mutate: reloadInbox } = useApi<{ items?: HistoryItem[] }>(inboxKey);
  // Not read is not "nothing new".
  const inboxFailed = !!inboxError && !inboxData;
  const shoesShown = useShoesShown();
  const rawInbox = useMemo(() => inboxData?.items && withoutShoeAlerts(inboxData.items, shoesShown), [inboxData, shoesShown]);
  const unreadRows = useMemo(() => (rawInbox ? visibleUnread(rawInbox, readCleared(athleteId || '')) : []), [rawInbox, athleteId]);
  const unreadInbox = unreadRows.length;
  // Unread first, then the rest newest-first — the sheet shows WHICH ones are new on top.
  const inbox = useMemo(() => {
    const ids = new Set(unreadRows.map((r) => r.id));
    const all = rawInbox || [];
    return [...all.filter((r) => ids.has(r.id)), ...all.filter((r) => !ids.has(r.id))];
  }, [rawInbox, unreadRows]);
  const isNew = (id: string) => unreadRows.some((r) => r.id === id);

  // Staff (admin/coach/academy_coach) get the pending benchmark-approval queue
  // surfaced in the header bell.
  const isStaffRole = !!userRole && STAFF_ROLES.includes(userRole);
  const { data: benchData } = useApi<{ results?: Array<{ id: string; athlete_name: string; athlete_id: string | null; test_name: string; time_seconds: number }> }>(
    isStaffRole ? '/api/academy/benchmarks?status=pending' : null,
  );
  const pendingResults = benchData?.results || [];

  useEffect(() => {
    const storedAthleteId = localStorage.getItem('athlete_id');
    const name = localStorage.getItem('athlete_name');
    const email = localStorage.getItem('athlete_email');
    const coachEmail = localStorage.getItem('coach_email');

    if (storedAthleteId) {
      setIsAthlete(true);
      setAthleteId(storedAthleteId);
      setUserName(name || '');
      setUserEmail(email || '');
    } else if (coachEmail) {
      setUserName('Coach');
      setUserEmail(coachEmail);
    }

    const supabase = getSupabase();
    supabase.auth.getSession().then(({ data: { session } }) => {
      // The session is still the admin's while viewing the app as somebody
      // (lib/view-as-person.ts); the name above is the one being viewed.
      if (session?.user && isViewingPerson()) {
        if (session.user.email) setUserEmail(session.user.email);
      } else if (session?.user) {
        const fullName = session.user.user_metadata?.full_name;
        if (fullName) setUserName(fullName);
        if (session.user.email) setUserEmail(session.user.email);
      }
    });

    // Just the id — the name and colour are resolved from the group list above.
    if (storedAthleteId) setGroupId(localStorage.getItem('athlete_group_id'));

  }, []);

  // Super-user "view as" override: while a role scenario is active, render the
  // nav as if we had that role (the maintenance scenario is handled by the gate,
  // not here — it leaves the role untouched).
  const viewMode = typeof window !== 'undefined' ? getViewMode() : null;
  // "View as this person" (lib/view-as-person.ts): any admin may, and while it is
  // on the eye stays — /api/auth/me now answers as the person, who is no admin.
  const viewingPerson = typeof window !== 'undefined' && isViewingPerson();
  const canViewAs = isSuper || hasRole(meData, 'admin') || viewingPerson;
  // The header's bug-report button (below): staff, admins and the super user.
  const canReport = isSuper || isStaffRole || hasRole(meData, 'admin');
  const previewRole = viewMode && viewMode !== MAINTENANCE_MODE ? viewMode : null;
  // The super user (Ofer) always gets full admin-level nav, regardless of their
  // stored DB role (which may just be 'runner') — so admin-only tabs like
  // practice-attendance / workout-feedback are always reachable. A view-as role
  // scenario still overrides this so previews render correctly.
  const baseRole = isSuper ? 'admin' : userRole;
  // The account's own view switch (RoleSwitcher) sits under the preview: a
  // preview is somebody else's app, so it wins while it's on.
  const activeRole = !previewRole && typeof window !== 'undefined'
    ? activeNavRole(meData?.roles, userRole, isSuper)
    : null;
  const effectiveRole = previewRole || activeRole || baseRole;

  const navReady = permissionsLoaded && !!effectiveRole;

  // Whoever plans in the one week table gets its door by name, beside the logo: among some twenty icons without words it was not found.
  const planner = useOnePlanner();
  const navItems = navReady
    ? resolveNavItems({
        permissions,
        effectiveRole,
        previewRole,
        isAthlete,
        isAcademyMember,
        isCoreRunner,
        traineeV2,
        isOperator: userRole === 'admin' && !previewRole && (!activeRole || activeRole === 'admin'),
        // An empty header nav would leave a signed-in user with nowhere to go.
        fallback: true,
      })
    : [];
  const plannerItem = planner.on && planner.wide ? navItems.find((item) => item.tab === 'plan/new') : undefined;

  // Moving yourself between pace groups. The write used to go straight to
  // PostgREST from the browser under the anon key; it now goes through the route
  // that owns this change, which verifies the caller may act for this athlete
  // and re-syncs the club follows the new group implies — something the direct
  // update never did. localStorage is only rewritten once the server has agreed,
  // so a failed save can no longer leave the badge advertising a group the
  // athlete isn't actually in (the old version wrote it first and reloaded
  // regardless of the result).
  const changeGroup = async (newGroupId: string) => {
    const email = localStorage.getItem('athlete_email') || userEmail;
    setGroupSaveFailed(false);
    try {
      const res = await fetch('/api/athletes/update-group', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ email, groupId: newGroupId }),
      });
      if (!res.ok) {
        setGroupSaveFailed(true);
        return;
      }
    } catch {
      setGroupSaveFailed(true);
      return;
    }
    localStorage.setItem('athlete_group_id', newGroupId);
    setShowGroupPicker(false);
    // Full reload rather than setGroupId: the group decides which paces every
    // workout on every screen is rendered with, so the whole shell has to refetch.
    window.location.reload();
  };

  const handleLogout = async () => {
    // Includes any active "view as" scenario and the device cookie — see
    // signOutEverywhere for what each of the four claims is.
    await signOutEverywhere();
    // A hard navigation, not router.push: a soft one keeps every module's state
    // and SWR's whole cache, so the previous account's data was still sitting in
    // memory behind the landing page.
    window.location.href = '/';
  };

  const shelterOn = useShelterSwitch();
  const roleViews = useRoleViews(meData?.roles, userRole, isSuper);
  const showViewSwitch = !viewMode && roleViews.views.length > 1;
  const initials = userName
    ? userName.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)
    : userEmail ? userEmail[0].toUpperCase() : '?';

  return (
    // The frames give the header no bar of its own — it floats on the page grey
    // with no rule under it, and the round white icon buttons carry the chrome.
    // Opaque, no backdrop-filter — same WebKit bug the BottomTabBar comment
    // describes: a sticky/fixed element carrying a backdrop-filter gets painted
    // into the scrolled layer on iOS, so this header scrolled away instead of
    // sticking on the long Profile/Settings screens. The fill was already 95%
    // opaque, so nothing is lost.
    <header className="sticky top-0 z-40 safe-top bg-page">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="relative flex items-center justify-between h-14">
          {/* Logo + Review */}
          <div className="flex items-center gap-3 shrink-0">
            {/* `-m-1 p-1` grows the tap area to 44×44 without moving the mark a
                pixel: the padding pushes the hit box out and the equal negative
                margin pulls the layout box back. On the narrow screens where the
                wordmark is hidden this link IS the 36px logo, and it's the
                home button on all 32 signed-in pages. */}
            {pathname === '/feed' ? <FeedScopeButton myGroupId={groupId} /> : (
            <Link href="/feed" className="flex items-center gap-2.5 -m-1 p-1">
              {/* The club's logo of 31.12: a wordmark, so no name beside it. */}
              <span className="flex h-9 items-center"><img src="/images/madregot-club-logo.png" alt="Madregot" className="h-[22px] w-auto" /></span>
            </Link>
            )}
            {/* ── SPEAK UP, next to the logo, on every screen size. ──
                This is the club's only "something isn't working" channel, and it
                used to be `hidden md:flex` — invisible on the phone, which is the
                only device most of the club ever opens the app on. Reaching it
                there meant the tab bar's "More" sheet.

                Deliberately NOT gated by `role_tab_permissions` any more (it was
                gated on the `review` tab). A permission row must never be able to
                remove the way to report that the app is broken — the state where
                it's revoked is exactly the state where somebody needs it. The
                permission still decides whether it appears in the nav LISTS; this
                entry point is unconditional, the same way Store and Benefits are.
                It stays in the "More" sheet too, so muscle memory still works.

                STAFF ONLY in the header (journey audit, 2026-10-10): a brand-new
                member's first screen had a bug beside the logo, which reads as "this
                app is broken" before they have run once. Members keep the channel —
                the "More" sheet card is still unconditional — the header button is
                for staff, admins and the super user. */}
            {canReport && (() => {
              const isActive = pathname === '/dashboard/review';
              // The shelter button takes its place on the phone; the "More" sheet still has it.
              return (
                <>
                  {/* Phone: icon only — the right-hand cluster already owns three
                      44px buttons, and a labelled pill wouldn't fit at 390px. */}
                  <Link
                    href="/dashboard/review"
                    aria-label={t('review')}
                    className={cn(
                      shelterOn ? 'hidden' : 'md:hidden flex',
                      'items-center justify-center w-11 h-11 rounded-full active:scale-95 transition-transform',
                      isActive ? 'bg-band-3 text-ink-900' : 'bg-band-3/20 text-band-3-ink',
                    )}
                  >
                    <Bug className="h-5 w-5" />
                  </Link>
                  <Link
                    href="/dashboard/review"
                    className={cn(
                      'hidden md:flex items-center gap-2 px-4 h-9 rounded-xl font-bold text-sm transition-all',
                      isActive
                        ? 'bg-band-3 text-ink-900 shadow-md shadow-band-3/25'
                        : 'bg-band-3/15 text-band-3-ink border border-band-3/30 hover:bg-band-3/25'
                    )}
                  >
                    <Bug className="h-4 w-4" />
                    {/* Two named buttons don't fit a laptop beside the icons, so this one keeps its name for a screen reader. */}
                    <span className={plannerItem ? 'sr-only' : 'text-xs font-bold'}>{t('review')}</span>
                  </Link>
                </>
              );
            })()}
            {plannerItem && (
              <Link
                href={plannerItem.href}
                data-tour={`tab-${plannerItem.tab}`}
                className="flex items-center px-3.5 h-9 rounded-pill bg-ink-900 text-card font-bold text-sm whitespace-nowrap"
              >
                {t('planner')}
              </Link>
            )}
          </div>

          {/* Desktop: Icon-only navigation with tooltips */}
          <nav className="hidden md:flex items-center gap-1.5">
            {!navReady ? (
              <>
                {[...Array(4)].map((_, i) => (
                  <div key={i} className={cn('w-11 h-11 rounded-xl animate-pulse', 'bg-card')} />
                ))}
              </>
            ) : (
              navItems.filter(item => item.tab !== 'review' && item !== plannerItem).map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    // The first-run tour walks the tabs (FirstRunTour); on a computer
                    // these are the tabs. Same anchors as the phone's BottomTabBar.
                    data-tour={`tab-${item.tab}`}
                    className={cn(
                      'relative group flex items-center justify-center w-11 h-11 transition-all',
                      'rounded-pill',
                      isActive
                        ? 'bg-brand-600 text-white'
                        : 'text-ink-400 hover:text-brand-600 hover:bg-card',
                    )}
                  >
                    <Icon className="h-5 w-5" />
                    <span className={cn('absolute -bottom-9 start-1/2 -translate-x-1/2 rtl:translate-x-1/2 px-2.5 py-1 text-ink-700 text-xs font-medium rounded-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none whitespace-nowrap shadow-lg z-50', 'bg-ink-900')}>
                      {t(item.labelKey as any)}
                    </span>
                  </Link>
                );
              })
            )}
          </nav>

          {/* Desktop: User */}
          <div className="hidden md:flex items-center gap-2.5 shrink-0">
            <LocaleSwitcher />
            {!viewMode && (
              <RoleSwitcher roles={meData?.roles} role={userRole} isSuper={isSuper} />
            )}
            <span className={cn('text-sm font-medium hidden lg:inline', 'text-ink-500')}>{userName}</span>

            {groupName && (
              <div className="hidden lg:block">
                <button
                  onClick={() => { if (availableGroups.length > 0) { setShowGroupPicker(true); setShowNotifications(false); } }}
                  className="text-xs font-bold px-2.5 py-1 rounded-lg border cursor-pointer hover:opacity-80 transition-opacity"
                  style={{ color: groupInk, borderColor: `${groupColor}40`, backgroundColor: `${groupColor}15` }}
                >
                  {groupName}
                </button>
                <Sheet open={showGroupPicker} onOpenChange={setShowGroupPicker} title={th('selectGroup')}>
                  <div className="space-y-1 pb-2">
                    {availableGroups.map(g => {
                      const rg = resolveGroup(g.name);
                      const color = rg.hex;
                      const displayName = rg.displayName;
                      return (
                        <button
                          key={g.id}
                          onClick={() => changeGroup(g.id)}
                          className="w-full min-h-[44px] text-start px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-page/50 transition-colors flex items-center gap-2.5"
                        >
                          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
                          <span style={{ color: rg.inkHex }}>{displayName}</span>
                        </button>
                      );
                    })}
                    {groupSaveFailed && (
                      <p className="px-4 pt-2 text-xs text-accent-red">{th('groupSaveFailed')}</p>
                    )}
                  </div>
                </Sheet>
              </div>
            )}

            <ShelterButton className="h-9" />
            {/* Search (roadmap #17). Mobile has its own entry below — the round
                icon button next to the bell — plus a row in BottomTabBar's
                "More" sheet. */}
            <Link
              href="/dashboard/search"
              className={cn('p-2 rounded-lg transition-colors', 'text-ink-400 hover:text-brand-600 hover:bg-card')}
              title={t('search')}
              aria-label={t('search')}
            >
              <SearchIcon className="h-4.5 w-4.5" />
            </Link>

            {canViewAs && (
              <button
                onClick={() => (viewMode ? stopViewAs() : openViewAsChooser())}
                className={cn(
                  'relative group p-2 rounded-lg transition-colors',
                  viewMode ? 'text-accent-red hover:text-accent-red hover:bg-page'
                    : viewingPerson ? 'text-[#B45309] bg-[#FEF3C7] hover:bg-[#FEF3C7]'
                    : 'text-band-3 hover:text-band-3 hover:bg-page',
                )}
                title={viewMode ? th('exitViewAs') : th('viewAsUser')}
                aria-label={viewMode ? th('exitViewAs') : th('viewAsUser')}
              >
                {viewMode ? <LogOut className="h-4.5 w-4.5" /> : <Eye className="h-4.5 w-4.5" />}
                {viewMode && (
                  <span className="absolute -top-0.5 -end-0.5 h-2.5 w-2.5 rounded-full bg-accent-red ring-2 ring-page" />
                )}
                <span className="absolute -bottom-8 start-1/2 -translate-x-1/2 rtl:translate-x-1/2 px-2 py-1 bg-card border border-ink-300 text-ink-700 text-3xs font-medium rounded-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none whitespace-nowrap shadow-lg z-50">
                  {viewMode ? th('exitViewAs') : th('viewAsUser')}
                </span>
              </button>
            )}

            {/* The same pill on a laptop. The club lives on phones, but a member
                who only ever opens the app on a desktop would otherwise be the
                one person the reminder never reaches. */}
            {isAthlete && <SetupPill />}

            {(() => {
              const badge = pendingResults.length + unreadInbox;
              // The history is fetched when the sheet opens, so distinguish
              // "still arriving" from "genuinely nothing" — otherwise every open
              // flashes "nothing new" before the rows land.
              const loadingInbox = inboxLoading && inbox.length === 0;
              const empty = !loadingInbox && pendingResults.length === 0 && inbox.length === 0;
              return (
            <div>
              <button
                onClick={() => { setShowNotifications(!showNotifications); setShowGroupPicker(false); }}
                className={cn('relative p-2 rounded-lg transition-colors', 'text-ink-400 hover:text-brand-600 hover:bg-card')}
                aria-label={th('notifications')}
              >
                <Bell className="h-4.5 w-4.5" />
                {badge > 0 && (
                  <span className="absolute -top-0.5 -end-0.5 min-w-[16px] h-4 px-1 rounded-full bg-accent-red text-white text-2xs font-bold flex items-center justify-center">
                    {badge}
                  </span>
                )}
              </button>
              <Sheet open={showNotifications} onOpenChange={setShowNotifications} title={th('notifications')}>
                {loadingInbox ? (
                  <div className="flex justify-center py-6"><Spinner size={20} /></div>
                ) : empty && inboxFailed ? (
                  <LoadError onRetry={() => { void reloadInbox(); }} className="py-6" />
                ) : empty ? (
                  <p className="text-xs text-ink-400 text-center py-6">{th('nothingNew')}</p>
                ) : (
                  <div className="space-y-1 pb-2">
                    {inboxFailed && <PartialNote onRetry={() => { void reloadInbox(); }} />}
                    {/* Staff: pending benchmark approvals. */}
                    {pendingResults.length > 0 && (
                      <>
                        <div className="px-1 py-2 flex items-center gap-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-accent-red" />
                          <span className="text-xs font-bold text-ink-700">{th('resultsAwaiting', { count: pendingResults.length })}</span>
                        </div>
                        <div className="max-h-40 overflow-y-auto py-1">
                          {pendingResults.map(r => (
                            <div key={r.id} className="px-1 py-2 flex items-center gap-2 text-xs">
                              {/* onNavigate closes the bell panel — it is an absolutely
                                  positioned dropdown, so a route change leaves it hanging
                                  open over the page you arrived at. `athlete_id` is null
                                  for a result logged against an unclaimed trainee. */}
                              <AthleteLink
                                athleteId={r.athlete_id}
                                name={r.athlete_name}
                                className="flex-1 min-w-0 truncate text-ink-700"
                                onNavigate={() => setShowNotifications(false)}
                              >
                                <span dir="auto">{r.athlete_name}</span>
                              </AthleteLink>
                              <span className="text-ink-400">{r.test_name}</span>
                              <span className="font-bold text-ink-700 tabular-nums">
                                {Math.floor(r.time_seconds / 60)}:{(r.time_seconds % 60).toFixed(r.time_seconds % 1 ? 2 : 0).padStart(r.time_seconds % 1 ? 5 : 2, '0')}
                              </span>
                            </div>
                          ))}
                        </div>
                        <Link
                          href="/dashboard/academy?tab=results"
                          onClick={() => setShowNotifications(false)}
                          className="block min-h-[44px] flex items-center justify-center border-t border-page/60 text-xs font-semibold text-brand-600 hover:text-brand-700 text-center"
                        >
                          {th('reviewResults')}
                        </Link>
                      </>
                    )}

                    {/* Athlete: notification history preview. */}
                    {inbox.length > 0 && (
                      <>
                        <div className="max-h-64 overflow-y-auto py-1">
                          {inbox.slice(0, 6).map(n => (
                            <Link
                              key={n.id}
                              href={n.url || '/dashboard'}
                              onClick={() => setShowNotifications(false)}
                              className="flex items-start gap-2 px-1 py-2 rounded-lg hover:bg-page/40 transition-colors"
                            >
                              {n.actorAvatarUrl ? (
                                <SizedImg src={n.actorAvatarUrl} px={24} alt="" className="mt-0.5 w-6 h-6 rounded-full object-cover shrink-0" />
                              ) : isNew(n.id) && <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-brand-600 shrink-0" />}
                              <span className={`flex-1 min-w-0 ${isNew(n.id) || n.actorAvatarUrl ? '' : 'ps-3.5'}`}>
                                <span className={`block text-xs truncate ${isNew(n.id) ? 'font-bold text-ink-700' : 'font-semibold text-ink-700'}`} dir="auto">
                                  {isNew(n.id) && <span className="me-1 rounded bg-brand-600 px-1 text-[10px] font-bold text-white">{th('newBadge')}</span>}
                                  {n.title}
                                </span>
                                <span className="block text-[11px] text-ink-400 truncate" dir="auto">{n.body}</span>
                              </span>
                            </Link>
                          ))}
                        </div>
                        <Link
                          href="/dashboard/notifications"
                          onClick={() => setShowNotifications(false)}
                          className="block min-h-[44px] flex items-center justify-center border-t border-page/60 text-xs font-semibold text-brand-600 hover:text-brand-700 text-center"
                        >
                          {th('viewAll')}
                        </Link>
                      </>
                    )}
                  </div>
                )}
              </Sheet>
            </div>
              );
            })()}

            <div className={cn(
              'w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold',
              'bg-brand-600 text-white',
            )}>
              {initials}
            </div>
            <button
              onClick={handleLogout}
              className={cn('p-2.5 rounded-lg transition-colors', 'text-ink-400 hover:text-accent-red active:text-accent-red hover:bg-card')}
              title={tc('signOut')}
              aria-label={tc('signOut')}
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>

          {/* Mobile: bell (→ notifications inbox) + avatar (→ account menu).
              Navigation lives in the bottom tab bar; these are the only header
              actions on the phone. */}
          <div className={cn('md:hidden flex items-center', shelterOn ? 'gap-1' : 'gap-2')}>
            <ShelterButton className="max-[374px]:px-2" />
            {/* Before the bell, not after: the eye lands on the start of the row.
                A brand-colour ring now, not a red alarm. Self-hiding — see SetupPill. */}
            {isAthlete && <SetupPill />}
            {isAthlete && (
              <Link
                href="/dashboard/notifications"
                aria-label={th('notifications')}
                className={cn(
                  'relative flex items-center justify-center w-11 h-11 rounded-full active:scale-95 transition-transform',
                  'bg-card text-brand-600',
                )}
              >
                <Bell className="h-5 w-5" />
                {/* The count comes from the counting endpoint, not from `inbox`.
                    `inbox` is only fetched while the DESKTOP sheet is open
                    (`showNotifications`), and this bell is a Link to the
                    notifications page that never sets it — so on a phone, which is
                    how the club actually uses this app, the list was always empty
                    and this badge never appeared at all. `unreadInbox` is fetched
                    unconditionally and is the same number the app icon shows.
                    Deliberately WITHOUT pendingResults, unlike the desktop bell
                    above: that badge opens a sheet containing the benchmark queue,
                    this one opens /dashboard/notifications, which doesn't. */}
                {unreadInbox > 0 && (
                  <span className="absolute -top-0.5 -end-0.5 min-w-[16px] h-4 px-1 rounded-full bg-accent-red text-white text-2xs font-bold flex items-center justify-center">
                    {unreadInbox}
                  </span>
                )}
              </Link>
            )}
            {/* The eye, on the phone too — one tap to "view as", and while a person
                view is on it stays lit, so switching to somebody else is one tap. */}
            {canViewAs && !viewMode && (
              <button
                type="button"
                onClick={() => openViewAsChooser()}
                aria-label={th('viewAsUser')}
                data-testid="view-as-eye"
                className={cn(
                  'flex items-center justify-center w-11 h-11 rounded-full active:scale-95 transition-transform',
                  viewingPerson ? 'bg-[#FEF3C7] text-[#B45309]' : 'bg-card text-band-3',
                )}
              >
                <Eye className="h-5 w-5" />
              </button>
            )}
            <Link
              href="/dashboard/search"
              aria-label={t('search')}
              className={cn(
                // The feed's name is beside the logo: with the shelter button too there is no room. The "More" sheet has search.
                shelterOn && pathname === '/feed' ? 'hidden' : 'flex',
                'items-center justify-center w-11 h-11 rounded-full active:scale-95 transition-transform',
                'bg-card text-brand-600',
              )}
            >
              <SearchIcon className="h-5 w-5" />
            </Link>
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className={cn(
                'relative flex items-center justify-center w-11 h-11 rounded-full text-sm font-bold active:scale-95 transition-transform',
                'bg-brand-600 text-white',
              )}
              aria-label={mobileMenuOpen ? tc('close') : th('account')}
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : initials}
              {/* Which view this is, since the switch itself is inside the menu. */}
              {showViewSwitch && !mobileMenuOpen && <ViewBadge view={roleViews.current} />}
            </button>
          </div>
        </div>

        {/* Mobile account menu (no nav — the tab bar owns navigation)

            `inert` while closed. The menu collapses with `max-h-0 opacity-0`
            under `overflow-hidden`, which hides it from the eye and from nothing
            else: its three controls — פרופיל, the EN/עב switch and התנתקות —
            stayed in the tab order on EVERY screen in the (app) shell, so a
            keyboard or switch-control user tabbing off the header landed on three
            invisible stops, one of which signs them out. Neither `aria-hidden`
            nor `tabIndex={-1}` is enough on its own (the first leaves them
            focusable, the second leaves them clickable and announced); `inert`
            removes focus, clicks and the accessibility tree in one attribute, and
            it is the attribute that pairs with a transition because it can be
            toggled without unmounting the children mid-animation. */}
        <div
          inert={!mobileMenuOpen}
          className={cn(
            'md:hidden overflow-hidden transition-all duration-300 ease-in-out',
            mobileMenuOpen ? 'max-h-screen opacity-100' : 'max-h-0 opacity-0'
          )}
        >
          <div className="py-3 px-4">
            {/* Identity header */}
            <div className="flex items-center gap-3 mb-4 px-1">
              <div className={cn(
                'w-11 h-11 rounded-full flex items-center justify-center text-sm font-bold',
                'bg-brand-600 text-white',
              )}>
                {initials}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className={cn('text-base font-semibold truncate', 'text-ink-700')}>{userName}</span>
                  {groupName && (
                    <span className="text-2xs font-bold px-2 py-0.5 rounded-md border flex-shrink-0" style={{ color: groupInk, borderColor: `${groupColor}40`, backgroundColor: `${groupColor}15` }}>
                      {groupName}
                    </span>
                  )}
                </div>
                {/* Strava/Garmin/dev accounts get a synthetic placeholder address
                    (e.g. strava_123@strava.madregot.local) — never a real email
                    the athlete recognizes, so it's hidden rather than shown. */}
                {userEmail && !userEmail.endsWith('.madregot.local') && (
                  <div className={cn('text-xs truncate', 'text-ink-400')} dir="ltr">{userEmail}</div>
                )}
              </div>
            </div>

            {/* The phone's view switch. It used to be a chip pinned to the middle of
                the header row, where it covered the bell and the search button. Not
                while the super user previews somebody else, as on the desktop. */}
            {showViewSwitch && (
              <ViewMenuRow
                views={roleViews.views}
                current={roleViews.current}
                roles={meData?.roles}
                role={userRole}
                onPicked={() => setMobileMenuOpen(false)}
              />
            )}

            {/* Inset-grouped account actions */}
            <InsetSection>
              <InsetRow icon={User} iconBg={'bg-brand-600'} label={t('profile')} href="/dashboard/profile" onClick={() => setMobileMenuOpen(false)} />
              {canViewAs && (
                <InsetRow
                  icon={viewMode ? LogOut : Eye}
                  iconBg={viewMode ? 'bg-accent-red' : 'bg-band-3'}
                  label={th('viewAsUser')}
                  sublabel={viewMode ? th('viewAsActive') : undefined}
                  onClick={() => { setMobileMenuOpen(false); openViewAsChooser(); }}
                />
              )}
            </InsetSection>

            <div className="flex items-center justify-between px-1 mb-3">
              <span className={cn('text-2xs font-bold uppercase tracking-wider', 'text-ink-400')}>{tc('language') || 'Language'}</span>
              <LocaleSwitcher />
            </div>

            <InsetSection>
              <InsetRow icon={LogOut} iconBg="bg-accent-red" label={tc('signOut')} danger onClick={() => { setMobileMenuOpen(false); handleLogout(); }} />
            </InsetSection>
          </div>
        </div>
      </div>
      <ViewSwitchToast />
      <RoleWelcome name={userName} />
    </header>
  );
}
