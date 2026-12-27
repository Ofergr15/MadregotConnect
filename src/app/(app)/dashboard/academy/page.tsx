'use client';

import { WidePage } from '@/components/WidePage';
import { useState, useEffect, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { LoadError, SkeletonList } from '@/components/ui';
import { AcademyMyView } from '@/components/academy/AcademyMyView';
import { AcademyShell } from '@/components/academy/AcademyShell';
import { getSupabase } from '@/lib/supabase/client';
import { useApi } from '@/lib/api';
import { withTimeout } from '@/lib/with-timeout';
import { useLoadTimeout } from '@/lib/use-load-timeout';
import { useAthleteId } from '@/lib/use-athlete-id';
import { isSuperUser } from '@/lib/constants';
import { getViewMode, MAINTENANCE_MODE } from '@/lib/impersonation';
import { getActiveViewRole, getStoredView, rememberView } from '@/lib/role-views';
import { academyLens } from '@/lib/academy/lens';
import { getViewedPerson, isViewingPerson, type ViewedPerson } from '@/lib/view-as-person';
import { hasRole } from '@/lib/auth/roles';
import { readAcademyDeepLink, traineeTestRedirect } from '@/lib/academy/deep-links';
import { useTraineeV2 } from '@/lib/trainee/v2';
import { TraineeBoard } from '@/components/trainee/TraineeBoard';
import { useWarmScreen } from '@/components/ScreenPrefetch';

// The academy centre. Three audiences, three lenses off the same route:
//
//   admin          → manager: every tab, including Settings and Registrations
//   academy_coach  → coach: the same minus Settings
//   everyone else  → their own academy view (/api/academy/me); under the trainee
//                    experience v2 (lib/trainee/v2.ts) their board, "לוח": the week
//                    and the month (trainee/TraineeBoard.tsx)
//
// The last one is new. This route used to be coach-only in practice — migration
// 022 denies `academy_user` the academy nav tab on purpose — but tab permissions
// only filter which nav items render, they don't gate the route, so an academy
// athlete who reached the URL got the admin console. Now they get a screen built
// for them, and staff-only data never loads for them at all: the manager payload
// (/api/academy/members, which carries every member's email and approval state)
// is fetched only in the staff branch.
//
// The coach lens is now a real one rather than the manager's screen with fewer
// tabs. Training here is 1:1 — every trainee has one dedicated coach — so the
// payload arrives already scoped to the coach's own trainees, and only the
// manager gets the coach roster, the load-by-coach filter and the ability to
// change who coaches whom.

// Every `?tab=` value a link may carry. The staff screen is five areas now
// (lib/academy/areas.ts maps each of these onto an area and its sub-tab), but links
// already out in notifications and shared URLs name the old fourteen sections, so
// all of them stay valid — `academyFlowMap.test.ts` fails on any gap.
type Tab = 'overview' | 'threads' | 'funnel' | 'members' | 'registrations' | 'coaches' | 'plans' | 'book' | 'dispatch' | 'readiness' | 'compliance' | 'tests' | 'stats' | 'results' | 'payments' | 'settings' | 'roster';
const valid: Tab[] = ['overview', 'threads', 'funnel', 'members', 'registrations', 'coaches', 'plans', 'book', 'dispatch', 'readiness', 'compliance', 'tests', 'stats', 'results', 'payments', 'settings', 'roster'];

export default function AcademyPage() {

  // ── Who is looking? Same resolution order as Coach Tools. ──────────────────
  const viewMode = getViewMode();
  const previewRole = viewMode && viewMode !== MAINTENANCE_MODE ? viewMode : null;

  const [email, setEmail] = useState<string | null>(null);
  // Bumped by "נסה שוב": re-reads identity and re-asks the gate's requests.
  const [attempt, setAttempt] = useState(0);
  const [identityFailed, setIdentityFailed] = useState(false);
  const myAthleteId = useAthleteId();
  useEffect(() => {
    setIdentityFailed(false);
    if (previewRole) { setEmail(''); return; }
    const stored = localStorage.getItem('athlete_email') || localStorage.getItem('coach_email') || '';
    // Not the session's address while viewing as somebody: that one is the admin's.
    if (stored || isViewingPerson()) { setEmail(stored); return; }
    // getSession() waits on auth-js's lock and could hang forever, leaving
    // `email === null` and this page on its skeleton for good. A timeout is not
    // "nobody signed in" (that would hand an admin the runner lens) — it's an error.
    withTimeout(getSupabase().auth.getSession(), 8_000, 'getSession')
      .then(({ data }) => setEmail(data.session?.user?.email || ''))
      .catch(() => setIdentityFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // Tickets 162/161: this screen's own reads used to start only once /api/auth/me had
  // answered and the lens below was picked. The keys it asked last time (lib/screen-keys,
  // per identity) now go out at once, beside /api/auth/me, into the SWR cache only. That
  // is safe because nothing below reads them before `resolving` is false and the lens is
  // known (the skeleton or the error card is all that renders until then), the server
  // gates every one of them by the caller's own token, and a lens that changed since
  // last time just never reads the keys it no longer asks. Not in a preview (the token
  // is the admin's, the lens is not) and not while viewing as somebody.
  useWarmScreen('/dashboard/academy', !previewRole);

  const { data: meData, isLoading: roleLoading, error: meError, mutate: retryMe } = useApi<{ role?: string; roles?: string[]; isAcademy?: boolean; academyOnly?: boolean }>(
    !previewRole && email ? '/api/auth/me' : null,
  );
  // The account's own view switch (role-views.ts). Not a preview: identity and
  // /api/auth/me stay on. "Manager" is the academy's manager whatever the nav
  // borrows for it; "coach" on a manager's account narrows the payload to their
  // own trainees (the server honours that — it only ever narrows).
  const activeView = previewRole ? null : getStoredView();
  // Viewing the app as a particular person (lib/auth/view-as.ts): their role, as
  // the server resolves it, decides the lens — not the admin's own. The banner
  // that says so is the shell's (ViewAsBanner), on every screen, not this page's.
  const [viewed, setViewed] = useState<ViewedPerson | null>(null);
  useEffect(() => { setViewed(getViewedPerson()); }, []);
  const { data: viewer, error: viewerError, mutate: retryViewer } = useApi<{ role: string; roles: string[]; isStaff: boolean; isManager: boolean }>(
    viewed ? '/api/academy/viewer' : null,
  );
  const viewedRole = viewer
    ? (viewer.isManager ? 'admin' : viewer.roles.includes('academy_coach') ? 'academy_coach' : viewer.isStaff ? viewer.role : 'runner')
    : null;
  // The lens of the account's own session (lib/academy/lens.ts): the default view from
  // the whole roles list (a manager starts as the manager), a staff link opened in the
  // runner view moves to the staff view it needs, and a trainee link opened by a trainee
  // who is also staff gets the trainee lens. Preview and view-as keep their own rules.
  const searchParamsForLens = useSearchParams();
  const lens = useMemo(() => {
    if (viewed || previewRole || !meData) return null;
    const link = readAcademyDeepLink(searchParamsForLens);
    const tab = link.tab && valid.includes(link.tab as Tab) ? link.tab : null;
    return academyLens({
      storedView: activeView,
      primaryRole: meData.role ?? null,
      roles: meData.roles ?? (meData.role ? [meData.role] : []),
      isSuper: isSuperUser(email),
      isAcademy: !!meData.isAcademy,
      linkTab: tab,
      linkThread: link.thread && link.thread !== 'mine' ? link.thread : null,
      traineeLink: link.thread === 'mine' || link.test || link.entry,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewed, previewRole, meData, searchParamsForLens, email]);
  useEffect(() => {
    if (lens?.adopt && meData) rememberView(lens.adopt, meData.roles ?? [], meData.role ?? null);
  }, [lens?.adopt, meData]);
  const role = viewed ? viewedRole : (previewRole || lens?.role || getActiveViewRole() || (isSuperUser(email) ? 'admin' : meData?.role) || null);
  const isManager = viewed ? !!viewer?.isManager : lens ? lens.isManager : (activeView === 'manager' || (role === 'admin' && activeView !== 'coach'));
  // Plain `coach` is included because the route serves them, and since migration
  // 077 it serves them a *scoped* payload: any staff caller who isn't the manager
  // sees only the trainees dedicated to them. A club coach with no academy
  // trainees therefore gets an empty academy rather than everyone's, which is the
  // correct answer — the tab still isn't linked for them from Coach Tools.
  const isStaff = lens ? lens.isStaff : (isManager || role === 'academy_coach' || role === 'coach');
  // The coach lens is always narrowed to the coach's own trainees (BL5): a manager's
  // account in it was fed the whole academy whenever no view was stored.
  const scopeCoach = viewed ? false : lens ? lens.scopeCoach : activeView === 'coach';
  // `email === null` means we haven't even looked yet — distinct from "looked
  // and found nobody", which is a real anonymous visitor.
  const resolving = email === null || (!previewRole && !!email && roleLoading) || (!!viewed && !viewer);
  // A gate that can't resolve: identity timed out, /api/auth/me failed (without it a
  // manager would silently fall through to the trainee lens), the view-as lookup
  // failed (`!viewer` stayed true forever), or the whole thing ran past 15 s.
  const gateTimedOut = useLoadTimeout(resolving, 15_000, attempt);
  const gateFailed = identityFailed
    || (!previewRole && !!email && !meData && !!meError)
    || (!!viewed && !viewer && !!viewerError)
    || gateTimedOut;
  const retryGate = () => {
    setAttempt((n) => n + 1);
    void retryMe();
    void retryViewer();
  };

  // Read through `useSearchParams`, not `window.location` once on mount: a push
  // tapped while this screen is already open is a router navigation to the same
  // route, which keeps the component mounted — so only a hook re-reads the new
  // `?thread=` / `?tab=`. The scheme lives in lib/academy/deep-links.ts.
  const searchParams = useSearchParams();
  const deepLink = useMemo(() => readAcademyDeepLink(searchParams), [searchParams]);
  // An academy-only trainee (no club group) never gets the club week: always the v2 board.
  const traineeV2 = useTraineeV2() || !!meData?.academyOnly;
  const router = useRouter();
  // A test reminder or a "לבקש מכולם" request tapped under v2: the tests are on the progress
  // tab (7ג) now, and the entry card is on the home, not the board.
  const testRedirect = resolving ? null : traineeTestRedirect(deepLink, { traineeV2, isStaff });
  useEffect(() => { if (testRedirect) router.replace(testRedirect); }, [testRedirect, router]);
  const linkTab = deepLink.tab && valid.includes(deepLink.tab as Tab) ? deepLink.tab : null;
  const linkThread = deepLink.thread && deepLink.thread !== 'mine' ? deepLink.thread : null;

  if (gateFailed) {
    return (
      <WidePage className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <LoadError onRetry={retryGate} />
      </WidePage>
    );
  }

  if (resolving || testRedirect) {
    return (
      <WidePage className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <SkeletonList count={5} />
      </WidePage>
    );
  }

  // ── Athlete lens ──────────────────────────────────────────────────────────
  if (!isStaff && traineeV2) {
    return (
      <div className="max-w-3xl mx-auto sm:px-6 sm:py-8">
        <TraineeBoard
          athleteId={viewed ? viewed.id : myAthleteId}
          view={deepLink.view}
          openDate={deepLink.open}
          openThread={deepLink.thread === 'mine'}
        />
      </div>
    );
  }
  if (!isStaff) {
    return (
      // No page title here: the trainee home draws its own header row (coach,
      // "האקדמיה שלי", the week and its arrows), and it is meant to fit one phone
      // screen (2026-10-06), so on a phone the page adds no padding of its own —
      // the shell's <main> already pads it — exactly like the manager lens.
      <div className="max-w-3xl mx-auto sm:px-6 sm:py-8">
        {/* Passed raw, not `|| null`: `null` means "haven't read storage yet"
            and `''` means "read it, nobody's signed in" — collapsing the two
            would leave an anonymous visitor on a skeleton that never resolves. */}
        <AcademyMyView
          athleteId={viewed ? viewed.id : myAthleteId}
          openThread={deepLink.thread === 'mine'}
          raiseTest={deepLink.test}
          raiseEntry={deepLink.entry}
          openDate={deepLink.open}
        />
      </div>
    );
  }

  // ── Manager / coach lens ──────────────────────────────────────────────────
  return (
    // On a phone the shell's <main> already pads this page, so the page adds no
    // padding of its own there.
    <WidePage className="max-w-5xl mx-auto sm:px-6 lg:px-8 sm:py-8">
      <AcademyShell
        isManager={isManager}
        scopeCoach={scopeCoach}
        canEditRoles={role === 'admin'}
        canViewAs={!viewed && (isSuperUser(email) || hasRole(meData, 'admin'))}
        myAthleteId={myAthleteId}
        linkTab={linkTab}
        linkThread={linkThread}
      />
    </WidePage>
  );
}
