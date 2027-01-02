'use client';

import { useCallback, useRef, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  CalendarDays, ChevronLeft, ChevronRight, Home, MessageSquare, Plus, Search, TrendingUp, UserPlus, Users, X,
} from 'lucide-react';
import { cn, israelToday } from '@/lib/utils';
import { plannerUrl } from '@/lib/web-admin/one-planner';
import { PlannerClosed } from '@/components/web-admin/PlannerClosed';
import { useOnePlanner } from '@/components/web-admin/use-one-planner';
import { isViewingPerson } from '@/lib/view-as-person';
import { useHideShellHeader } from '@/lib/shell-chrome';
import { useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import { QuietLineText } from './QuietLineText';
import { BackNav, LoadError, PartialNote, Sheet } from '@/components/ui';
import { WeeklyReview } from '@/components/academy/WeeklyReview';
import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';
import { AcademyResults } from '@/components/AcademyResults';
import { AcademySettingsPanel } from '@/components/AcademySettings';
import { AcademyRegistrations } from '@/components/AcademyRegistrations';
import {
  AREA_OF, AREA_TITLE, AREAS, defaultSectionOf, sectionAllowed, sectionForTab, subTabsOf,
  type AcademyArea, type AcademySection,
} from '@/lib/academy/areas';
import { buildWaiting, todayLine, weekSquares, type AcademyHomeResponse, type WaitingItem } from '@/lib/academy/home';
import {
  buildSuggestions, dismissSuggestion, freeSeats, isHidden, nextSuggestion, snoozeUntilTomorrow,
  SUGGESTION_STORE_KEY, type Suggestion, type SuggestionStore,
} from '@/lib/academy/suggestions';
import { DEFAULT_COACH_CAPACITY } from '@/lib/academy/settings';
import type { Inbox } from '@/lib/academy/thread';
import type { DispatchReport } from '@/lib/academy/dispatch';
import type { AcademyPeopleResponse } from '@/lib/academy/manage';
import { AcademyHome, type QuickKey, type SquareKey } from './AcademyHome';
import { AcademyMembers } from './AcademyMembers';
import { AcademyThreads } from './AcademyThreads';
import { WatchDispatch } from './WatchDispatch';
import { usePlanWeek, useRunningWeek, useWatchWeek } from './use-plan-week';
import { CandidateFunnel } from './CandidateFunnel';
import { WorkoutBook } from './WorkoutBook';
import { TestRegistry } from './TestRegistry';
import { AcademyPayments } from './AcademyPayments';
import { TestBoard } from './TestBoard';
import { MemberSheet } from './MemberSheet';
import { AddMemberSheet, ChangeCoachSheet, postBulk } from './ManageMembersSheets';
import { AcademyAdminButton, CoachesSheet } from './AcademyAdmin';
import {
  PeopleSearchSheet, QuickActionSheet, SHEET_HANDOFF_MS, SuggestionSheet, type QuickFlow, type SearchHit,
} from './AcademyQuickSheets';
import { CoachesBoard } from './CoachesBoard';
import { PaceSuggestionScreen } from './tools/PaceSuggestionScreen';
import { MissedWeekScreen } from './tools/MissedWeekScreen';
import { CopyWeekFlow } from './tools/CopyWeekFlow';
import { ReadinessBoard } from './readiness/ReadinessBoard';
import { TraineeReadiness } from './readiness/TraineeReadiness';
import { useReasonsText } from './readiness/shared';
import type { ReadinessListResponse } from '@/lib/academy/readiness-board';
import type { Progression } from '@/lib/academy/coach-tools';
import { iso } from './tools/shared';
import { WEEKDAY_KEYS } from './book/WeekBoard';
import { snoozeUntil, TEMPO_SQUARE_LABEL } from '@/lib/academy/coach-tools';
import type { CoachToolsResponse, MissedPayload, PaceSuggestionPayload } from '@/lib/academy/coach-tools-payload';
import { PlansWeekStatus } from './PlansWeekStatus';
import { CompletionScreen, useCompletion } from './completion/CompletionScreen';
import { TraineeDetailsForm } from './completion/TraineeDetailsForm';
import { hasDetail } from './completion/TestApprovalCard';
import { CompletionEntry } from './completion/CompletionEntry';
import { MigrationBoard } from './MigrationBoard';
import { MigrationEntry } from './MigrationEntry';
import { TrackPacks } from './TrackPacks';
import { AcademyImportFlow, ImportEntry } from './AcademyImportFlow';
import { memberCoachIds, memberCoachNames, membersOfAll } from '@/lib/academy/members';
import { scoped, setAcademyCoachScope } from '@/lib/academy/client-scope';
import {
  fmtRate, initialsOf, shiftWeek,
  type AcademyCoachSummary, type AcademyMember, type AcademyMembersResponse,
} from './types';
import { CoachTourOffer } from '@/components/tour/CoachTourOffer';
import { buildActionCards, type ActionKind } from '@/lib/academy/action-cards';
import { bandTasks } from '@/lib/academy/band-task';
import { academyThreadUrl, academySetupUrl } from '@/lib/academy/deep-links';

// The academy's staff lens: five areas under the title, each with its sub-tabs
// (lib/academy/areas.ts), the title row with the shared search on every area,
// the home, and the sheets every area can open. The manager and a plain academy
// coach see the same shell; the coach's payloads arrive already scoped to their
// own trainees, and the manager-only sub-tabs, the ⚙ and the "+" are not drawn.

const AREA_ICON: Record<AcademyArea, React.ComponentType<{ className?: string }>> = {
  home: Home, people: Users, plans: CalendarDays, track: TrendingUp, threads: MessageSquare,
};

/** Actionable "didn't reach the watch" states — a re-push fixes these, unlike `blind`. */
const RESEND_STATES = new Set(['send_failed', 'unconfirmed']);

/** "4–10.10", or "28.9–4.10" across a month. */
export function shortWeek(weekStart: string): string {
  const s = new Date(`${weekStart}T12:00:00Z`);
  const e = new Date(s); e.setUTCDate(e.getUTCDate() + 6);
  const sd = s.getUTCDate(), sm = s.getUTCMonth() + 1, ed = e.getUTCDate(), em = e.getUTCMonth() + 1;
  return sm === em ? `${sd}–${ed}.${em}` : `${sd}.${sm}–${ed}.${em}`;
}

function readStore(): SuggestionStore {
  if (typeof window === 'undefined') return {};
  try { return JSON.parse(localStorage.getItem(SUGGESTION_STORE_KEY) || '{}'); } catch { return {}; }
}

export function AcademyShell({
  isManager, scopeCoach, canEditRoles, canViewAs, myAthleteId, linkTab, linkThread,
}: {
  isManager: boolean;
  /** A manager's account in its "coach" view: every payload narrowed to their own trainees. */
  scopeCoach: boolean;
  canEditRoles: boolean;
  canViewAs: boolean;
  myAthleteId: string | null;
  /** `?tab=` from the URL (already checked against the page's allow-list). */
  linkTab: string | null;
  /** `?thread=<traineeId>` for staff. */
  linkThread: string | null;
}) {
  const [section, setSection] = useState<AcademySection>('overview');
  // `planWeek`: next week from Saturday 20:00 in Israel, as on the trainee's own home. `plans.week`: the one the plans are open on.
  const plans = usePlanWeek(section === 'plans');
  const { planWeek, setWeek: setPlansWeek } = plans;
  // C1 on a phone is one screen under one title row (mockup): the app header folds away
  // there, as on the trainee's own screens. Not while an admin views the app as somebody.
  const [viewingAs] = useState(isViewingPerson);
  useHideShellHeader(section === 'readiness' && !viewingAs);
  const watches = useWatchWeek(section === 'dispatch');
  const { week: dispatchWeek, setWeek: setDispatchWeek } = watches;

  // Sheets and jumps.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  // Why the last removal or one-tap suggestion was not saved, and whose it was: it must not show on another card.
  const [removeFailed, setRemoveFailed] = useState<{ id: string; text: string } | null>(null);
  const [suggestionFailed, setSuggestionFailed] = useState<{ title: string; text: string } | null>(null);
  const [threadAthlete, setThreadAthlete] = useState<string | null>(null);
  const [planAthlete, setPlanAthlete] = useState<string | null>(null);
  const [coachMove, setCoachMove] = useState<AcademyMember | null>(null);
  const [coachesOpen, setCoachesOpen] = useState(false);
  const [focusCoach, setFocusCoach] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [quick, setQuick] = useState<QuickFlow | null>(null);
  const [quickCoach, setQuickCoach] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [registrationsOpen, setRegistrationsOpen] = useState(false);
  const [more, setMore] = useState<Suggestion | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [traineeFilter, setTraineeFilter] = useState<SquareKey | null>(null);
  const [funnelKey, setFunnelKey] = useState(0);
  const [store, setStore] = useState<SuggestionStore>({});
  useEffect(() => { setStore(readStore()); }, []);
  // The coach tools' screens (mockup academy-coach-tools.html). Held as the payload that
  // opened them, so a screen stays up after its row leaves the list.
  const [paceOpen, setPaceOpen] = useState<PaceSuggestionPayload | null>(null);
  const [missedOpen, setMissedOpen] = useState<MissedPayload | null>(null);
  const [copyOpen, setCopyOpen] = useState<{ athleteId: string; weekStart: string; preselect?: string[]; only?: string[]; mode?: Progression } | null>(null);
  // The coach's readiness (trainee-experience-v2 C1/C2): one trainee's sheet over the board.
  const [readinessOpen, setReadinessOpen] = useState<{ athleteId: string; name: string } | null>(null);
  // Existing trainees (mockup academy-existing-trainees): the "השלמת פרטים" screen, and the
  // one-trainee form opened by "לתקן" on a home approval card.
  const [completionOpen, setCompletionOpen] = useState(false);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [correctFor, setCorrectFor] = useState<string | null>(null);
  // The week that runs now, also on a page left open past Sunday 00:00. A sheet or a send stands on the week it was opened on.
  const inUse = plans.busy || assigning || saving !== null || addOpen || coachesOpen || registrationsOpen || completionOpen || migrationOpen || importOpen
    || [selectedId, coachMove, quick, more, paceOpen, missedOpen, copyOpen, readinessOpen, correctFor].some((x) => x !== null);
  const { now, week: thisWeek } = useRunningWeek(inUse);
  const tt = useTranslations('academyTools');
  const tr = useTranslations('readiness');
  const tm = useTranslations('manageMembersSheets');
  const t = useTranslations('academyShell');
  const reasonsText = useReasonsText();
  const router = useRouter();

  const area: AcademyArea | null = AREA_OF[section];
  const scopeQ = scopeCoach ? 'scope=coach' : '';
  // Every academy read below this shell narrows with it (lib/academy/client-scope.ts).
  setAcademyCoachScope(scopeCoach);

  // ── Data ──────────────────────────────────────────────────────────────────
  const { data: membersRead, isLoading: membersLoading, error: membersError, mutate: refreshMembers } = useApi<AcademyMembersResponse>(
    `/api/academy/members?weekStart=${thisWeek}${scopeQ ? `&${scopeQ}` : ''}`,
  );
  const members = useMemo(() => membersRead && membersOfAll(membersRead), [membersRead]);
  const { data: prevRead } = useApi<AcademyMembersResponse>(
    section === 'overview' ? `/api/academy/members?weekStart=${shiftWeek(thisWeek, -1)}${scopeQ ? `&${scopeQ}` : ''}` : null,
  );
  // Just after the week turned the roster on screen is still the last one's: it is titled, and compared, by its own week.
  const rosterWeek = members?.weekStart ?? thisWeek;
  const prev = prevRead?.weekStart && prevRead.weekStart !== shiftWeek(rosterWeek, -1) ? undefined : prevRead;
  const { data: home, error: homeError, mutate: refreshHome } = useApi<AcademyHomeResponse>(`/api/academy/home${scopeQ ? `?${scopeQ}` : ''}`);
  const { data: inbox, error: inboxError, mutate: refreshInbox } = useApi<Inbox>(scoped('/api/academy/threads/inbox', scopeCoach));
  const { data: dispatch, error: dispatchError, mutate: refreshDispatch } = useApi<DispatchReport>(section === 'overview' ? scoped(`/api/academy/dispatch?weekStart=${thisWeek}`, scopeCoach) : null, { keepPreviousData: false });
  const { data: tools, error: toolsError, mutate: refreshTools } = useApi<CoachToolsResponse>(
    section === 'overview' || section === 'readiness' ? `/api/academy/coach-tools${scopeQ ? `?${scopeQ}` : ''}` : null,
  );
  // The home's story card: the same answer the readiness board reads (SWR shares it).
  const { data: readiness, error: readinessError, mutate: refreshReadiness } = useApi<ReadinessListResponse>(
    section === 'overview' ? `/api/academy/readiness${scopeQ ? `?${scopeQ}` : ''}` : null,
  );
  // The roster is here and something beside it is not: said on the home, where it would read as "nothing waiting".
  const homeUnread = section === 'overview' && !!members && ((!home && !!homeError) || (!tools && !!toolsError) || (!readiness && !!readinessError)
    || (!inbox && !!inboxError) || (!dispatch && !!dispatchError) || (rosterWeek !== thisWeek && !!membersError));
  const heldIds = useMemo(() => new Set((tools?.paused ?? []).map((p) => p.athleteId)), [tools]);
  const manager = isManager && members?.scope !== 'coach' && !scopeCoach;
  const { data: people, mutate: refreshPeople } = useApi<AcademyPeopleResponse>(manager && addOpen ? '/api/academy/members/people' : null);

  const { data: completion, mutate: refreshCompletion } = useCompletion(scopeQ, section === 'members' || !!correctFor);
  const approvalCards = useMemo(() => (home?.approvals ?? []).filter(hasDetail), [home]);
  const pickBands = useMemo(() => (members?.bands ?? []).map((b) => ({ id: b.id, bandNumber: b.bandNumber })), [members]);
  const pickCoaches = useMemo(() => (members?.coaches ?? [])
    .filter((c): c is typeof c & { coachId: string } => !!c.coachId)
    .map((c) => ({ coachId: c.coachId, coachName: c.coachName ?? '' })), [members]);
  const correcting = correctFor ? completion?.rows.find((r) => r.athleteId === correctFor) ?? null : null;

  const roster = useMemo(() => members?.members ?? [], [members]);
  const coaches = useMemo(() => members?.coaches ?? [], [members]);
  const capacity = home?.coachCapacity ?? DEFAULT_COACH_CAPACITY;
  const selected = useMemo(() => roster.find((m) => m.athleteId === selectedId) ?? null, [roster, selectedId]);

  const reload = useCallback(async () => { await Promise.all([refreshMembers(), refreshHome()]); }, [refreshMembers, refreshHome]);

  // A new week began on an open page: what the server counts by week is read once more.
  const readWeek = useRef(thisWeek);
  useEffect(() => {
    if (readWeek.current === thisWeek) return;
    readWeek.current = thisWeek;
    void refreshHome(); void refreshTools(); void refreshReadiness();
  }, [thisWeek, refreshHome, refreshTools, refreshReadiness]);

  // ── Deep links ────────────────────────────────────────────────────────────
  useEffect(() => {
    const tab = linkTab || (linkThread ? 'threads' : null);
    const next = sectionForTab(tab, isManager);
    if (next) setSection(next);
    if (tab === 'registrations' && isManager) setRegistrationsOpen(true);
    if (linkThread) setThreadAthlete(linkThread);
  }, [linkTab, linkThread, isManager]);

  // ── History (coach-area audit 10-21, #1–#3) ───────────────────────────────
  // Every academy screen is a browser-history entry: the section, the open trainee
  // sheet, the thread, the plan. The phone's back (iOS swipe) then walks back through
  // the academy instead of leaving it for the feed, and coming back from the week page
  // lands on the screen it was opened from. Next's own state is kept in each entry.
  type NavState = { mcAcademy: true; section: AcademySection; thread: string | null; plan: string | null; member: string | null };
  const navFirst = useRef(true);
  /** How many academy screens deep this visit is — "back" inside the academy uses history while > 0. */
  const navDepth = useRef(0);
  /** Where a screen was opened from, for its "‹ חזרה ל…" chip (audit #4, #5, #9): a trainee's first name, or null for home. */
  const [cameFrom, setCameFrom] = useState<{ name: string | null } | null>(null);
  /** The trainee sheet was opened from the migration board: closing it goes back there (#6). */
  const reopenMigration = useRef(false);
  const navExpected = useRef<NavState | null>(null);
  const sameNav = (a: Partial<NavState> | null | undefined, b: NavState) =>
    !!a && a.section === b.section && (a.thread ?? null) === b.thread && (a.plan ?? null) === b.plan && (a.member ?? null) === b.member;
  useEffect(() => {
    const st: NavState = { mcAcademy: true, section, thread: threadAthlete, plan: planAthlete, member: selectedId };
    const url = new URL(window.location.href);
    // A deep link is applied once; leaving ?tab= behind made every remount jump back to it (#10).
    url.searchParams.delete('tab'); url.searchParams.delete('thread');
    if (navFirst.current) {
      navFirst.current = false;
      const back = window.history.state as Partial<NavState> | null;
      // Returning to this page (back from the week page): restore where the coach was.
      if (back?.mcAcademy && !linkTab && !linkThread && !sameNav(back, st)) {
        navExpected.current = { mcAcademy: true, section: back.section!, thread: back.thread ?? null, plan: back.plan ?? null, member: back.member ?? null };
        setSection(back.section!); setThreadAthlete(back.thread ?? null); setPlanAthlete(back.plan ?? null); setSelectedId(back.member ?? null);
        return;
      }
      window.history.replaceState({ ...(window.history.state ?? {}), ...st }, '', url.toString());
      return;
    }
    if (navExpected.current) {
      const hit = sameNav(navExpected.current, st);
      if (hit) { navExpected.current = null; return; }
    }
    if (sameNav(window.history.state as Partial<NavState> | null, st)) return;
    window.history.pushState({ ...(window.history.state ?? {}), ...st }, '', url.toString());
    navDepth.current += 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, threadAthlete, planAthlete, selectedId]);
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const b = e.state as Partial<NavState> | null;
      if (!b?.mcAcademy) return;
      navExpected.current = { mcAcademy: true, section: b.section!, thread: b.thread ?? null, plan: b.plan ?? null, member: b.member ?? null };
      navDepth.current = Math.max(0, navDepth.current - 1);
      setCameFrom(null);
      setSection(b.section!); setThreadAthlete(b.thread ?? null); setPlanAthlete(b.plan ?? null); setSelectedId(b.member ?? null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  /** Back inside the academy: the previous academy screen when there is one, else home. */
  const back = useCallback(() => {
    if (navDepth.current > 0) window.history.back();
    else { setCameFrom(null); setThreadAthlete(null); setPlanAthlete(null); setSection('overview'); }
  }, []);

  const go = useCallback((s: AcademySection) => {
    setThreadAthlete(null); setPlanAthlete(null); setCameFrom(null);
    if (s !== 'members') setTraineeFilter(null);
    setSection(sectionAllowed(s, manager) ? s : 'overview');
  }, [manager]);

  const openFunnelCard = useCallback((candidateId: string) => {
    // CandidateFunnel opens `?candidate=` once on mount, as the applicant mail's link does;
    // the key remounts it when the funnel is already showing.
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'funnel');
      url.searchParams.set('candidate', candidateId);
      window.history.replaceState(null, '', url.toString());
    } catch { /* the board still opens */ }
    setSelectedId(null);
    setFunnelKey((k) => k + 1);
    setSection('funnel');
  }, []);
  const openThread = useCallback((id: string) => { setSelectedId(null); setThreadAthlete(id); setSection('threads'); }, []);
  /** `week`: the one the button stands under. Without it, the week that is planned now. */
  const one = useOnePlanner();
  const openPlan = useCallback((id: string, week?: string) => {
    // One planner for everybody: a trainee's week opens in it, on a screen that has room for it. On a narrow one the page says where.
    if (one.on && one.wide) { router.push(plannerUrl({ athleteId: id }, week ?? planWeek)); return; }
    setSelectedId(null); setPlanAthlete(id); setPlansWeek(week); setSection('plans');
  }, [setPlansWeek, one.on, one.wide, router, planWeek]);
  const openCoach = useCallback((id: string | null) => { setFocusCoach(id); setCoachesOpen(true); }, []);

  const removeFromAcademy = async (athleteId: string) => {
    setSaving(athleteId);
    setRemoveFailed(null);
    try {
      const r = await postBulk(tm, { athleteIds: [athleteId], action: 'remove' });
      if (!r.ok) setRemoveFailed({ id: athleteId, text: r.error || tm('saveFailed') });
      await reload();
    } finally { setSaving(null); }
  };

  // ── Waiting, suggestions, badges ──────────────────────────────────────────
  const awaiting = useMemo(() => (inbox?.rows ?? []).filter((r) => r.reason === 'awaiting_reply'), [inbox]);
  const resendRows = useMemo(() => (dispatch?.needsAttention ?? []).filter((r) => RESEND_STATES.has(r.state)), [dispatch]);
  // The coach tools' rows, worded here (messages/*.json) with every number isolated. Hidden
  // on this device when snoozed or decided — the server hides them too once 141 records it.
  const toolRows = useMemo(() => {
    if (!tools) return [];
    const nowMs = Date.now();
    const firstName = (n: string) => n.split(' ')[0] || n;
    const rows: Parameters<typeof buildWaiting>[0]['tools'] = [];
    for (const p of tools.pace) {
      if (isHidden(store, p.key, nowMs)) continue;
      const lead = p.kinds[0];
      const kinds = p.kinds.map((k) => tt(`kindIn.${k.kind}`)).join(tt('waiting.and'));
      rows.push({
        key: p.key, kind: 'pace', ageHours: null, action: tt('waiting.paceAction'),
        title: tt(lead.direction === 'faster' ? 'waiting.paceFaster' : 'waiting.paceSlower', { name: firstName(p.name), kinds }),
        sub: tt('waiting.paceSub', {
          moved: iso(lead.moved), of: iso(lead.sessions.length), sec: iso(Math.abs(lead.deltaSec)),
          dir: tt(lead.direction === 'faster' ? 'waiting.faster' : 'waiting.slower'),
        }),
        target: { section: 'overview', tool: { kind: 'pace', athleteId: p.athleteId } },
      });
    }
    for (const m of tools.missed) {
      if (isHidden(store, m.key, nowMs)) continue;
      const what = (s: MissedPayload['sessions'][number]) =>
        s.isLong ? 'long' : s.label === TEMPO_SQUARE_LABEL ? 'tempo' : /×/.test(s.label) ? 'reps' : 'run';
      const list = m.sessions.filter((s) => s.color === 'red')
        .map((s) => tt('waiting.missedOf', { what: tt(`what.${what(s)}`), day: tt(`dayOn.${WEEKDAY_KEYS[s.dayOfWeek]}`) }))
        .join(tt('waiting.and'));
      rows.push({
        key: m.key, kind: 'missed', ageHours: null, action: tt('waiting.missedAction'),
        title: m.rule === 'long'
          ? tt('waiting.missedLong', { name: firstName(m.name) })
          : tt(m.weekStart === tools.thisWeek ? 'waiting.missedThis' : 'waiting.missedLast', { name: firstName(m.name), missed: iso(m.missed), planned: iso(m.planned) }),
        sub: list,
        target: { section: 'overview', tool: { kind: 'missed', athleteId: m.athleteId } },
      });
    }
    // A pace-up suggestion the readiness gate holds: nothing to approve, a trainee to look at.
    // The alert's trainee is on the story card above already.
    for (const p of tools.paused ?? []) {
      if (p.athleteId === readiness?.alert?.athleteId) continue;
      rows.push({
        key: `paused:${p.athleteId}`, kind: 'paused', ageHours: null, action: tr('paused.action'),
        title: tr('paused.title', { name: firstName(p.name) }),
        sub: reasonsText(p.reasons, null),
        target: { section: 'readiness', tool: { kind: 'paused', athleteId: p.athleteId } },
      });
    }
    const e = tools.emptyNext;
    if (e && e.sourceId && !isHidden(store, e.key, nowMs)) {
      rows.push({
        key: e.key, kind: 'copy', ageHours: null, action: tt('waiting.copyAction'),
        title: e.trainees.length === 1 ? tt('waiting.copyOne', { name: firstName(e.trainees[0].name) }) : tt('waiting.copyMany', { count: iso(e.trainees.length) }),
        sub: tt('waiting.copySub'),
        target: { section: 'overview', tool: { kind: 'copy', athleteId: e.sourceId } },
      });
    }
    return rows;
  }, [tools, store, tt, tr, reasonsText, readiness]);

  const waiting: WaitingItem[] = useMemo(() => buildWaiting({
    now: now.toISOString(),
    threads: awaiting.map((r) => ({ athleteId: r.athleteId, name: r.name, waitingHours: r.waitingHours })),
    dispatch: resendRows.map((r) => ({ athleteId: r.athleteId, name: r.name, sentAt: r.sentAt })),
    forms: manager ? home?.funnel?.forms : [],
    stuck: manager ? home?.funnel?.stuck : [],
    approvals: home?.approvals,
    registrations: manager ? members?.pending.registrations : 0,
    results: members?.pending.results,
    tools: toolRows,
    trainees: roster.filter((m) => m.approved).map((m) => ({
      athleteId: m.athleteId, name: m.name, hasPersonalPlan: m.hasPersonalPlan, hasTest: m.hasTest, lastSeenAt: m.lastSeenAt,
    })),
    pain: (readiness?.rows ?? []).flatMap((r) => r.highlight?.kind === 'pain' ? [{ athleteId: r.athleteId, name: r.name, when: r.highlight.when, days: r.highlight.days }] : []),
  }), [now, awaiting, resendRows, manager, home, members, toolRows, roster, readiness]);

  const suggestions = useMemo(() => buildSuggestions({
    members: roster, coaches, capacity, isManager: manager,
    dispatch: resendRows.map((r) => ({ athleteId: r.athleteId, name: r.name })),
    today: israelToday(now),
  }), [roster, coaches, capacity, manager, resendRows, now]);
  const suggestion = nextSuggestion(suggestions, store, Date.now());
  const saveStore = (next: SuggestionStore) => {
    setStore(next);
    try { localStorage.setItem(SUGGESTION_STORE_KEY, JSON.stringify(next)); } catch { /* memory only */ }
  };

  const unpaired = roster.filter((m) => m.approved && memberCoachIds(m).length === 0).length;
  const badges: Record<AcademyArea, number> = {
    home: 0,
    people: manager ? unpaired + (home?.funnel?.forms.length ?? 0) + (members?.pending.registrations ?? 0) : 0,
    plans: 0,
    track: (home?.approvals.length ?? 0) + (members?.pending.results ?? 0),
    threads: inbox?.counts.awaiting_reply ?? 0,
  };

  const runSuggestion = async (s: Suggestion) => {
    if (s.kind === 'pair' && s.coachId) {
      setAssigning(true);
      setSuggestionFailed(null);
      // 'addCoach', not 'coach': if somebody got a coach meanwhile, they keep them.
      const r = await postBulk(tm, { athleteIds: s.people.map((p) => p.id), action: 'addCoach', coachIds: [s.coachId], notify: true });
      setAssigning(false);
      if (r.ok) await reload();
      else setSuggestionFailed({ title: s.title, text: r.error || tm('saveFailed') });
      return;
    }
    if (s.kind === 'write') { openThread(s.people[0].id); return; }
    go('dispatch');
  };

  const onWaiting = (w: WaitingItem) => {
    const tool = w.target.tool;
    if (tool && tools) {
      if (tool.kind === 'pace') { setPaceOpen(tools.pace.find((p) => p.athleteId === tool.athleteId) ?? null); return; }
      if (tool.kind === 'missed') { setMissedOpen(tools.missed.find((m) => m.athleteId === tool.athleteId) ?? null); return; }
      if (tool.kind === 'copy' && tool.athleteId) {
        setCopyOpen({ athleteId: tool.athleteId, weekStart: tools.thisWeek, preselect: tools.emptyNext?.trainees.map((x) => x.id) });
        return;
      }
      if (tool.kind === 'paused' && tool.athleteId) {
        const name = tools.paused?.find((p) => p.athleteId === tool.athleteId)?.name ?? '';
        go('readiness');
        setReadinessOpen({ athleteId: tool.athleteId, name });
        return;
      }
    }
    if (w.target.candidateId) { openFunnelCard(w.target.candidateId); return; }
    if (w.target.threadId) { openThread(w.target.threadId); return; }
    if (w.target.athleteId) { setSelectedId(w.target.athleteId); return; }
    go(w.target.section);
    if (w.target.registrations) setRegistrationsOpen(true);
  };

  // The home's "what to do now" cards (lib/academy/action-cards.ts), from the same reads the
  // waiting list uses. "Approved and not inside" has no academy source, so no remind card here.
  const formsWaiting = manager ? (home?.funnel?.forms.length ?? 0) : 0;
  const regsWaiting = manager ? (members?.pending.registrations ?? 0) : 0;
  // "לשבץ דבוקה": derived from the roster, so a saved band closes it with no extra state.
  const bandTodo = useMemo(() => bandTasks(roster, (members?.bands?.length ?? 0) > 0), [roster, members]);
  const actionCards = useMemo(() => buildActionCards({
    pain: waiting.filter((w) => w.kind === 'pain').length,
    reply: awaiting.length,
    approve: formsWaiting + regsWaiting,
    tests: home?.approvals?.length ?? 0,
    band: bandTodo.needsBand.length,
    bandNoCoach: manager ? bandTodo.noCoach.length : 0,
    unassigned: manager ? unpaired : 0,
    inFunnel: manager ? home?.funnel?.live ?? 0 : 0,
  }), [waiting, awaiting, formsWaiting, regsWaiting, home, manager, unpaired, bandTodo]);
  const onAction = (k: ActionKind) => {
    if (k === 'pain') go('readiness');
    else if (k === 'reply') go('threads');
    else if (k === 'approve') { go('funnel'); if (!formsWaiting && regsWaiting) setRegistrationsOpen(true); }
    else if (k === 'tests') go('tests');
    else if (k === 'band' && bandTodo.needsBand[0]) {
      // The same door as the push: the trainee's card with the "טופס התאמה" open.
      window.location.assign(academySetupUrl(bandTodo.needsBand[0].athleteId));
    }
    else if (k === 'assign' || k === 'bandNoCoach') go('coaches');
  };

  const onQuick = (k: QuickKey) => {
    if (k === 'add') setAddOpen(true);
    else if (k === 'move') setQuick('move');
    else openCoach(null);
  };

  const onSearch = (hit: SearchHit) => {
    if (hit.kind === 'candidate') { openFunnelCard(hit.id); return; }
    if (hit.kind === 'coach') { openCoach(hit.id); return; }
    if (area === 'threads') { openThread(hit.id); return; }
    if (area === 'plans') { openPlan(hit.id); return; }
    setSelectedId(hit.id);
  };

  // ── Title row ─────────────────────────────────────────────────────────────
  const funnelLive = home?.funnel?.live ?? 0;
  const coachCount = coaches.filter((c) => c.coachId).length;
  const approvedCount = roster.filter((m) => m.approved).length;
  const today = todayLine(home?.today);
  const week = t.rich('week', { range: shortWeek(section === 'dispatch' ? dispatchWeek : section === 'plans' ? plans.week : rosterWeek), bdi });
  const subtitle: React.ReactNode =
    area === 'home' ? <>{week}{today && <> · <span className="font-extrabold text-[#5B21D6]">{today}</span></>}</>
    : area === 'people' ? (manager
      ? t.rich('peopleManager', { trainees: approvedCount, candidates: funnelLive, coaches: coachCount, bdi })
      : t.rich('peopleCoach', { trainees: approvedCount, bdi }))
    : area === 'threads' ? t.rich('threadsWaiting', { n: awaiting.length, bdi })
    : area ? week
    : t('manage');
  const title = area ? t(AREA_TITLE[area]) : section === 'payments' ? t('payments') : t('settings');
  const searchHint = area === 'threads' ? t('searchHintThreads') : area === 'plans' ? t('searchHintPlans') : undefined;

  const subTabs = area ? subTabsOf(area, manager) : [];
  const subCount: Partial<Record<AcademySection, number>> = { members: approvedCount, funnel: funnelLive, coaches: coachCount };

  // C1 (trainee-experience-v2) lists every trainee above the fold: on the readiness board the
  // title row folds away, and on a phone the areas bar and the sub-tabs with it — the board's
  // own "המתאמנים שלי · N" row is the top bar, with the way back home and the search. On a
  // wider screen the tabs stay and the search moves to the end of the tab row.
  const compact = section === 'readiness';
  const searchButton = <RoundButton label={t('search')} onClick={() => setSearchOpen(true)}><Search className="h-5 w-5" /></RoundButton>;

  return (
    <div dir="rtl">
      <CoachTourOffer enabled={section === 'overview' && !manager && !viewingAs} />
      <div className={cn('mb-2.5 flex items-center gap-2', compact && 'hidden')}>
        {!area && (
          <button type="button" onClick={() => go('overview')} aria-label={t('backHome')}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-card text-ink-500"><ChevronRight className="h-5 w-5" /></button>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-[25px] font-black leading-[1.05] tracking-tight text-ink-700">{title}</h1>
          <small className="mt-0.5 block truncate text-xs font-semibold text-ink-400">{subtitle}</small>
        </div>
        {section === 'dispatch' && (
          <span className="flex shrink-0 items-center gap-1">
            <RoundButton label={t('prevWeek')} onClick={() => setDispatchWeek(shiftWeek(dispatchWeek, -1))}><ChevronRight className="h-5 w-5" /></RoundButton>
            <RoundButton label={t('nextWeek')} onClick={() => setDispatchWeek(shiftWeek(dispatchWeek, 1))} disabled={dispatchWeek >= planWeek}><ChevronLeft className="h-5 w-5" /></RoundButton>
          </span>
        )}
        {searchButton}
        {area === 'people' && manager && (
          <RoundButton label={t('quickAction')} onClick={() => setQuick('menu')} primary><Plus className="h-5 w-5" /></RoundButton>
        )}
        {area === 'home' && manager && (
          <AcademyAdminButton
            onOpenCoaches={() => openCoach(null)}
            onOpenSettings={() => go('settings')}
            onOpenPayments={() => go('payments')}
            canEditRoles={canEditRoles}
            members={roster}
            onGoTab={(tab) => go(tab)}
          />
        )}
      </div>

      <div className={cn(compact && 'hidden md:block')}>
        <AreasBar value={area} badges={badges} onChange={(a) => go(defaultSectionOf(a))} />
      </div>

      {subTabs.length > 1 && (
        <div className={cn('mt-2.5 flex items-center gap-2', compact && 'hidden md:flex')}>
          <div className="flex flex-1 rounded-[13px] bg-ink-300/30 p-[3px]" role="tablist">
            {subTabs.map((tab) => {
              const on = tab === section;
              const n = subCount[tab];
              return (
                <button key={tab} type="button" role="tab" aria-selected={on} onClick={() => go(tab)}
                  className={cn('min-h-[44px] flex-1 rounded-[10px] text-[13px] font-extrabold', on ? 'bg-card text-ink-700 shadow-sm' : 'text-ink-400')}>
                  {t(`sub_${tab}`)}{n !== undefined && <em className="ms-1 not-italic opacity-55 tabular-nums">{n}</em>}
                </button>
              );
            })}
          </div>
          {compact && searchButton}
        </div>
      )}

      <div className={cn('mt-2.5', compact && 'mt-0 md:mt-2.5')}>
        {(homeUnread || (!!members?.missing?.length && (section === 'overview' || section === 'members')) || ((!!tools?.missing?.length || !!home?.missing?.length || !!readiness?.gateUnread) && section === 'overview'))
          && <PartialNote onRetry={() => { void refreshMembers(); void refreshTools(); void refreshHome(); if (homeUnread || readiness?.gateUnread) void refreshReadiness(); if (homeUnread) { void refreshInbox(); void refreshDispatch(); } }} />}
        {/* Opened from a trainee or from Home: one tap back there (coach-area audit #4, #5, #9). */}
        {cameFrom && section !== 'overview' && (
          <BackNav label={cameFrom.name === null ? t('backHomeChip') : t('backTo', { name: cameFrom.name })} onBack={back} swipe={false} className="mb-2" />
        )}
        {/* The roster is what every area draws from; without it the home rendered an
            empty academy (the "empty main" a manager saw). Say it failed instead. */}
        {!members && membersError ? (
          <LoadError onRetry={() => { void refreshMembers(); void refreshHome(); }} />
        ) : section === 'overview' ? (
          <AcademyHome
            onBandsChanged={reload}
            data={members}
            isLoading={membersLoading}
            prev={prev}
            home={home}
            waiting={waiting}
            suggestion={suggestion}
            suggestionBusy={assigning}
            suggestionFailed={suggestion && suggestionFailed?.title === suggestion.title ? suggestionFailed.text : null}
            capacity={capacity}
            isManager={manager}
            onSquare={(k) => { setTraineeFilter(k); setCameFrom({ name: null }); setSection('members'); }}
            onSuggestion={(s) => void runSuggestion(s)}
            onSuggestionMore={setMore}
            onQuick={onQuick}
            onWaiting={onWaiting}
            actionCards={actionCards}
            onAction={onAction}
            strips={tools?.strips}
            onStrip={(id) => router.push(`/dashboard/academy/week?athleteId=${encodeURIComponent(id)}`)}
            readinessAlert={readiness?.alert}
            readinessHeld={!!readiness?.alert && heldIds.has(readiness.alert.athleteId)}
            onReadiness={() => go('readiness')}
            approvalCards={approvalCards}
            onApprovalDecided={() => { void reload(); void refreshCompletion(); }}
            onApprovalCorrect={(a) => setCorrectFor(a.athleteId)}
            onTrainee={setSelectedId}
            threadsCount={inbox?.rows.length ?? 0}
            threadsUnread={(inbox?.rows ?? []).reduce((n, r) => n + (r.unreadCount || 0), 0)}
            onThreads={() => go('threads')}
          />
        ) : section === 'readiness' ? (
          <ReadinessBoard
            scope={scopeQ}
            heldIds={heldIds}
            onOpen={(r) => setReadinessOpen({ athleteId: r.athleteId, name: r.name })}
            // "לבנות שבוע קל": this week copied to next, light, for that trainee alone.
            onLightWeek={(id) => setCopyOpen({ athleteId: id, weekStart: thisWeek, only: [id], mode: 'light' })}
            onWrite={openThread}
            topBar={{ onBack: back, search: searchButton, backLabel: t('back') }}
          />
        ) : section === 'members' ? (
          traineeFilter ? (
            <FilteredTrainees members={roster} filter={traineeFilter} onClear={() => { if (cameFrom) back(); else setTraineeFilter(null); }} onSelect={(m) => setSelectedId(m.athleteId)} onWrite={openThread} />
          ) : (
            <>
            {manager && <ImportEntry onOpen={() => setImportOpen(true)} />}
            {manager && <MigrationEntry onOpen={() => setMigrationOpen(true)} />}
            {manager && <TrackPacks onSelect={setSelectedId} />}
            {completion && completion.summary.total > 0 && (
              <CompletionEntry
                ready={completion.summary.ready}
                total={completion.summary.total}
                missing={completion.summary.missing}
                onOpen={() => setCompletionOpen(true)}
              />
            )}
            <AcademyMembers
              data={members}
              isLoading={membersLoading}
              onSelectMember={(m) => setSelectedId(m.athleteId)}
              isManager={manager}
              onChanged={reload}
              onOpenFunnel={openFunnelCard}
              myAthleteId={myAthleteId}
              embedded
            />
            </>
          )
        ) : section === 'funnel' ? (
          <>
            {!!members?.pending.registrations && (
              <button type="button" onClick={() => setRegistrationsOpen(true)}
                className="mb-2.5 flex min-h-[52px] w-full items-center gap-3 rounded-card bg-card px-3.5 text-start">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent-600/15 text-accent-900"><UserPlus className="h-[18px] w-[18px]" /></span>
                <span className="min-w-0 flex-1 text-sm font-bold text-ink-700">
                  {t.rich('registrations', { n: members.pending.registrations, bdi })}
                </span>
                <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
              </button>
            )}
            <CandidateFunnel key={funnelKey} showRegistrations={false} onOpenTrainee={(id) => setTimeout(() => setSelectedId(id), SHEET_HANDOFF_MS)} />
          </>
        ) : section === 'coaches' ? (
          <CoachesBoard members={roster} onSelectMember={(m) => setSelectedId(m.athleteId)} onOpenCoach={(id) => openCoach(id)} canManage={manager} />
        ) : section === 'plans' ? (
          <>
          {/* The week turned while the board was in use: it stayed, and here is the way on. */}
          {plans.held && (
            <div role="status" className="mb-2.5 flex items-center gap-3 rounded-card bg-card px-3.5 py-2">
              <p className="flex-1 text-[13px] font-semibold text-ink-700">
                {t.rich(plans.held.begun ? (plans.held.edits ? 'weekBegunEdits' : 'weekBegun') : plans.held.edits ? 'weekTurnedEdits' : 'weekTurned', { range: shortWeek(plans.week), bdi })}
              </p>
              <button type="button" onClick={() => setPlansWeek()} disabled={plans.held.sending}
                className="min-h-[44px] shrink-0 text-[13px] font-bold text-brand-600 disabled:opacity-50">{t(plans.held.begun ? 'toNewWeek' : 'toNextWeek')}</button>
            </div>
          )}
          {/* Who still needs something this week, above the composer that fixes it. */}
          {!planAthlete && (
            <div className="mb-3">
              <PlansWeekStatus key={plans.week} weekStart={plans.week} members={roster} onBuild={(id) => openPlan(id, plans.week)} onSending={plans.onSending} />
            </div>
          )}
          {one.on ? (one.wide
            ? <button type="button" onClick={() => router.push(plannerUrl({}, plans.week))} className="min-h-12 w-full rounded-card bg-brand px-4 text-[15px] font-bold text-white">{t('openPlanner')}</button>
            : <PlannerClosed inApp={one.inApp} />) : <AcademyPlanComposer
            key={planAthlete ?? 'plans'}
            athletes={roster.map((m) => ({ id: m.athleteId, name: m.name, hasGarmin: m.hasGarmin, band: m.band, paceOffsetSec: m.paceOffsetSec }))}
            initialAthleteId={planAthlete}
            week={plans.week}
            onWeek={setPlansWeek}
            onHold={plans.onBoard}
          />}
          </>
        ) : section === 'book' ? (
          <WorkoutBook />
        ) : section === 'dispatch' ? (
          <WatchDispatch weekStart={dispatchWeek} onBuild={(id) => openPlan(id, dispatchWeek)} onSending={watches.onSending} />
        ) : section === 'compliance' ? (
          <WeeklyReview />
        ) : section === 'tests' ? (
          <TestRegistry scheduling={<TestBoard onSelectAthlete={setSelectedId} />} />
        ) : section === 'results' ? (
          <AcademyResults />
        ) : section === 'threads' ? (
          <AcademyThreads key={threadAthlete ?? 'inbox'} initialOpenId={threadAthlete}
            // Opened from a trainee (or Home): back returns there, not to the inbox (#3).
            onExit={threadAthlete ? () => window.history.back() : undefined} />
        ) : section === 'payments' && manager ? (
          <AcademyPayments />
        ) : section === 'settings' && manager ? (
          <AcademySettingsPanel />
        ) : null}
      </div>

      {/* ── The academy's file into the app (מעבר לאפליקציה) ── */}
      {importOpen && <AcademyImportFlow onClose={() => { setImportOpen(false); void reload(); }} />}

      {/* ── The move-in board (migration path) ── */}
      {migrationOpen && (
        <MigrationBoard onClose={() => { setMigrationOpen(false); void reload(); }} onSelect={(id) => { setMigrationOpen(false); reopenMigration.current = true; setSelectedId(id); }} />
      )}

      {/* ── Existing trainees: השלמת פרטים, and "לתקן" from a home approval card ── */}
      {completionOpen && (
        <CompletionScreen
          scopeQ={scopeQ}
          bands={pickBands}
          coaches={pickCoaches}
          approvals={approvalCards}
          onClose={() => { setCompletionOpen(false); void refreshCompletion(); }}
          onChanged={() => { void reload(); }}
        />
      )}
      {correcting && completion && (
        <TraineeDetailsForm
          person={correcting}
          correcting
          bands={pickBands}
          coaches={pickCoaches}
          canAssign={completion.canAssign}
          goalsStored={completion.goalsStored}
          goalsUnreadable={completion.goalsUnreadable}
          onClose={() => setCorrectFor(null)}
          onSaved={() => { void reload(); void refreshCompletion(); }}
        />
      )}

      {/* ── The coach tools ── */}
      {readinessOpen && (
        <TraineeReadiness
          athleteId={readinessOpen.athleteId}
          name={readinessOpen.name}
          onClose={() => setReadinessOpen(null)}
          onApprove={(sug) => setPaceOpen(sug)}
        />
      )}
      {paceOpen && (
        <PaceSuggestionScreen
          suggestion={paceOpen}
          onClose={() => setPaceOpen(null)}
          onDone={(action) => {
            // The device remembers too: "לא עכשיו" for two weeks, an update until the next
            // test (the key carries the test date). The server agrees once 141 is pasted.
            saveStore({ ...readStore(), [paceOpen.key]: action === 'snooze' ? { until: snoozeUntil(Date.now()) } : { dismissed: true } });
            void refreshTools();
            void refreshReadiness();
          }}
        />
      )}
      {missedOpen && (
        <MissedWeekScreen
          missed={missedOpen}
          noteUnread={tools?.missing?.includes('notes')}
          thisWeek={thisWeek}
          onClose={() => setMissedOpen(null)}
          onDone={() => { saveStore({ ...readStore(), [missedOpen.key]: { dismissed: true } }); void refreshTools(); }}
          onTalk={(id) => { setMissedOpen(null); openThread(id); }}
        />
      )}
      {copyOpen && (
        <CopyWeekFlow
          athleteId={copyOpen.athleteId}
          weekStart={copyOpen.weekStart}
          preselect={copyOpen.preselect}
          only={copyOpen.only}
          initialMode={copyOpen.mode}
          onClose={() => setCopyOpen(null)}
          onDone={() => void refreshTools()}
        />
      )}

      {/* ── Sheets ── */}
      <PeopleSearchSheet open={searchOpen} onOpenChange={setSearchOpen} members={roster} coaches={coaches}
        isManager={manager} onPick={onSearch} hint={searchHint} />

      {manager && (
        <>
          <QuickActionSheet
            open={quick !== null}
            onOpenChange={(o) => { if (!o) { setQuick(null); setQuickCoach(null); } }}
            start={quick ?? 'menu'}
            coachPreset={quickCoach}
            members={roster}
            coaches={coaches}
            capacity={capacity}
            multiCoach={members?.multiCoach}
            approval={members?.messageApproval}
            onDone={reload}
            onAddTrainee={() => setAddOpen(true)}
            onNewCoach={() => openCoach(null)}
            onInvite={() => setAddOpen(true)}
          />
          <SuggestionSheet
            suggestion={more}
            onOpenChange={(o) => { if (!o) setMore(null); }}
            members={roster}
            coaches={coaches}
            capacity={capacity}
            multiCoach={members?.multiCoach}
            approval={members?.messageApproval}
            onDone={reload}
            onOpenMember={setSelectedId}
            onOpenThread={openThread}
            onOpenDispatch={() => go('dispatch')}
            onSnooze={(key) => saveStore(snoozeUntilTomorrow(store, key, Date.now()))}
            onDismiss={(key) => saveStore(dismissSuggestion(store, key))}
          />
          <AddMemberSheet
            open={addOpen}
            onOpenChange={setAddOpen}
            addable={people?.addable}
            coaches={coaches}
            bands={members?.bands ?? []}
            multiCoach={members?.multiCoach}
            onDone={async () => { await Promise.all([reload(), refreshPeople()]); }}
            onOpenFunnel={(id) => { setAddOpen(false); setTimeout(() => openFunnelCard(id), SHEET_HANDOFF_MS); }}
          />
          <CoachesSheet
            open={coachesOpen}
            onOpenChange={setCoachesOpen}
            members={roster}
            onSelectMember={(m) => setSelectedId(m.athleteId)}
            focusCoach={focusCoach}
          />
          <Sheet open={registrationsOpen} onOpenChange={setRegistrationsOpen} title={t('registrationsTitle')}>
            <AcademyRegistrations />
          </Sheet>
          <ChangeCoachSheet
            open={!!coachMove}
            onOpenChange={(o) => {
              if (o) return;
              const back = coachMove?.athleteId ?? null;
              setCoachMove(null);
              if (back) setTimeout(() => setSelectedId(back), SHEET_HANDOFF_MS);
            }}
            members={coachMove ? [coachMove] : []}
            coaches={coaches}
            multiCoach={members?.multiCoach}
            approval={members?.messageApproval}
            onDone={reload}
          />
        </>
      )}
      {/* A coach's ⋯ (a "write to" suggestion) needs no roster rights. */}
      {!manager && (
        <SuggestionSheet
          suggestion={more}
          onOpenChange={(o) => { if (!o) setMore(null); }}
          members={roster}
          coaches={coaches}
          capacity={capacity}
          onDone={reload}
          onOpenMember={setSelectedId}
          onOpenThread={openThread}
          onOpenDispatch={() => go('dispatch')}
          onSnooze={(key) => saveStore(snoozeUntilTomorrow(store, key, Date.now()))}
          onDismiss={(key) => saveStore(dismissSuggestion(store, key))}
        />
      )}

      <MemberSheet
        member={selected}
        weekStart={thisWeek}
        onOpenChange={(o) => {
          if (o) return;
          setSelectedId(null);
          setRemoveFailed(null);
          if (reopenMigration.current) { reopenMigration.current = false; setTimeout(() => setMigrationOpen(true), SHEET_HANDOFF_MS); }
        }}
        onRemove={manager ? (id) => void removeFromAcademy(id) : undefined}
        removing={!!selected && saving === selected.athleteId}
        removeFailed={selected && removeFailed?.id === selected.athleteId ? removeFailed.text : null}
        coaches={members?.coaches}
        bands={members?.bands}
        canAssign={manager}
        onChanged={reload}
        onChangeCoach={manager ? (m) => { setSelectedId(null); setTimeout(() => setCoachMove(m), SHEET_HANDOFF_MS); } : undefined}
        onOpenThread={openThread}
        onOpenPlan={(id) => { setCameFrom({ name: (selected?.name || '').split(/\s+/)[0] || t('traineeFallback') }); openPlan(id); }}
        onOpenTests={() => { const name = (selected?.name || '').split(/\s+/)[0] || t('traineeFallback'); setSelectedId(null); go('tests'); setCameFrom({ name }); }}
        onWriteWorkout={(id) => router.push(`/dashboard/academy/week?athleteId=${encodeURIComponent(id)}`)}
        canViewAs={canViewAs}
      />
    </div>
  );
}

// ── The areas bar ───────────────────────────────────────────────────────────

export function AreasBar({ value, badges, onChange }: {
  value: AcademyArea | null;
  badges: Partial<Record<AcademyArea, number>>;
  onChange: (a: AcademyArea) => void;
}) {
  const t = useTranslations('academyShell');
  return (
    <nav className="grid grid-cols-5 gap-0.5 rounded-[18px] bg-card p-1" aria-label={t('areasAria')}>
      {AREAS.map((key) => {
        const label = t(`area_${key}`);
        const Icon = AREA_ICON[key];
        const on = value === key;
        const n = badges[key] ?? 0;
        return (
          <button key={key} type="button" onClick={() => { if (!on) { try { navigator.vibrate?.(6); } catch { /* no-op */ } onChange(key); } }}
            aria-current={on ? 'page' : undefined}
            aria-label={n ? t('areaWaitingAria', { label, n }) : label}
            className={cn('relative flex min-h-[50px] flex-col items-center justify-center gap-0.5 rounded-[14px] text-xs font-extrabold',
              on ? 'bg-brand-600 text-white shadow-[0_4px_12px_rgba(21,37,255,.28)]' : 'text-ink-400')}>
            {n > 0 && (
              <b className={cn('absolute top-0.5 h-[17px] min-w-[17px] rounded-[9px] border-2 bg-[#E5484D] px-1 text-center text-xs leading-[13px] text-white tabular-nums',
                on ? 'border-brand-600' : 'border-card')} style={{ left: 'calc(50% - 22px)' }}>{n}</b>
            )}
            <Icon className="h-5 w-5" />
            {label}
          </button>
        );
      })}
    </nav>
  );
}

function RoundButton({ label, onClick, children, primary, disabled }: {
  label: string; onClick: () => void; children: React.ReactNode; primary?: boolean; disabled?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} aria-label={label} disabled={disabled}
      className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full disabled:opacity-30',
        primary ? 'bg-brand-600 text-white' : 'bg-card text-ink-700 active:bg-page')}>
      {children}
    </button>
  );
}

// ── People → trainees, filtered from a home square ──────────────────────────

const bdi = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

/** " · Dana, Avi": whose trainee this is, after the row's line. */
const coachesOf = (m: AcademyMember) => {
  const names = memberCoachNames(m).filter(Boolean).map((n) => n.split(' ')[0]);
  return names.length ? ` · ${names.join(', ')}` : '';
};

function FilteredTrainees({ members, filter, onClear, onSelect, onWrite }: {
  members: AcademyMember[]; filter: SquareKey; onClear: () => void; onSelect: (m: AcademyMember) => void; onWrite: (id: string) => void;
}) {
  const t = useTranslations('academyShell');
  // `web_quiet_line`: whoever did not run is said in one sentence, with a way to write to them.
  const quiet = useFeature('web_quiet_line') && filter === 'notRun';
  const today = israelToday();
  const list = weekSquares(members)[filter];
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <span className="text-sm font-bold text-ink-500">{t('thisWeekColon')}</span>
        <button type="button" onClick={onClear} className="flex min-h-[36px] items-center gap-1.5 rounded-pill bg-ink-700 px-3 text-xs font-bold text-white">
          {t(`filter_${filter}`)} <bdi dir="ltr">{list.length}</bdi> <X className="h-3.5 w-3.5" />
        </button>
        <button type="button" onClick={onClear} className="ms-auto min-h-[44px] px-1 text-xs font-bold text-brand-600">{t('allTrainees')}</button>
      </div>
      <div className="overflow-hidden rounded-card bg-card">
        {list.map((m) => quiet ? (
          <div key={m.athleteId} className="flex items-center border-b border-page/70 last:border-0">
            <button type="button" onClick={() => onSelect(m)}
              className="flex min-h-[54px] min-w-0 flex-1 items-center gap-2.5 py-2 ps-3 text-start active:bg-page/40">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-600/15 text-xs font-black text-brand-600">{initialsOf(m.name)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14.5px] font-extrabold text-ink-700" dir="auto">{m.name}</span>
                <span className="block text-xs text-ink-500"><QuietLineText member={m} today={today} />{coachesOf(m)}</span>
              </span>
            </button>
            <button type="button" onClick={() => onWrite(m.athleteId)} aria-label={t('writeTo', { name: m.name })}
              className="grid h-11 w-11 shrink-0 place-items-center text-brand-600 active:bg-page/40">
              <MessageSquare className="h-5 w-5" aria-hidden />
            </button>
          </div>
        ) : (
          <button key={m.athleteId} type="button" onClick={() => onSelect(m)}
            className="flex h-[54px] w-full items-center gap-2.5 border-b border-page/70 px-3 text-start last:border-0 active:bg-page/40">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-600/15 text-xs font-black text-brand-600">{initialsOf(m.name)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14.5px] font-extrabold text-ink-700" dir="auto">{m.name}</span>
              <span className="block truncate text-xs text-ink-400">
                {m.weekRuns === 0
                  ? (m.daysSinceActivity !== null ? t('notRunDays', { n: m.daysSinceActivity }) : t('notRunWeek'))
                  : m.plannedCount > 0 ? t.rich('doneOfPlanned', { done: m.completedCount, planned: m.plannedCount, bdi }) : t('runsThisWeek', { n: m.weekRuns })}
                {coachesOf(m)}
              </span>
            </span>
            <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
          </button>
        ))}
        {list.length === 0 && <p className="px-4 py-5 text-sm text-ink-400">{t('noneHere')}</p>}
      </div>
    </div>
  );
}

// ── People → coaches (inline until the coaches board lands) ─────────────────


