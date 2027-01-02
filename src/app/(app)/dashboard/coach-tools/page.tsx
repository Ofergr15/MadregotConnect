'use client';
import { WeekSetupGlance } from '@/components/week-setup/WeekSetupGlance';

import { useEffect, useState } from 'react';
import { AdminManage } from '@/components/admin/AdminManage';
import { isAdminHome, useNavIdentity } from '@/lib/nav-items';
import { useTranslations } from 'next-intl';
import { Calendar, Clock, Layers, GraduationCap, BarChart3, CalendarDays, Settings, Users, FileClock, Layout, MessageSquare, Bell, Award, Trophy, ShoppingBag, Gift, DoorOpen, Wrench, ChevronLeft, History, Gauge, ShieldCheck, Images, Sparkles, UserCog, Zap, CalendarPlus, UserCheck, CalendarCheck, Footprints } from 'lucide-react';
import { InsetSection, InsetRow, Skeleton } from '@/components/ui';
import { StoreRow } from '@/components/podium/StoreAdminSection';
import { ResultApprovalsRow } from '@/components/result-approvals/ResultApprovalsRow';
import { flowGroup, type EntryQueueMember } from '@/lib/admin/entry-queue';
import { getSupabase } from '@/lib/supabase/client';
import { isViewingPerson } from '@/lib/view-as-person';
import { useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import { useOnePlanner } from '@/components/web-admin/use-one-planner';
import { isSuperUser } from '@/lib/constants';
import { getViewMode, MAINTENANCE_MODE } from '@/lib/impersonation';
import { getActiveViewRole, getStoredView } from '@/lib/role-views';
import { DAY_SESSION_FOR_ALL } from '@/lib/day-session/flag';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { AcademyCoachToday } from '@/components/management/AcademyCoachToday';
import { HealthDeclarationStaffRow } from '@/components/health-declaration/StaffRow';
import { AcademyManagerSummary } from '@/components/management/AcademyManagerSummary';
import { ActionCards } from '@/components/academy/ActionCards';
import { buildActionCards, type ActionKind } from '@/lib/academy/action-cards';

/** Where each action card's button goes: the screens these rows already linked to. */
const ACTION_HREF: Partial<Record<ActionKind, string>> = {
  pain: '/dashboard/workout-feedback',
  reply: '/dashboard/workout-feedback',
  approve: '/dashboard/entry-queue?at=mine',
  remind: '/dashboard/entry-queue?at=login',
};

// Coach Tools hub (roadmap: native-iOS redesign, Batch 0) — the staff
// equivalent of the bottom tab bar's 4th slot. Staff have too many tools
// (Planner, Groups, Academy, Team Volume, Calendar, History) for one more flat
// tab or a flat "More" sheet, so this is a proper page, same InsetSection/
// InsetRow shell as Settings' "Management" section. Purely a launcher — every
// row links to its own existing route; this page owns no content of its own.

// Skeleton for the Academy row while `role` is still resolving — reserves the
// exact height InsetRow renders (icon tile + label) so the row doesn't pop
// into/out of the list once the async role lookup settles.
/** One of the "היום" tiles at the top of a club coach's Management page. */
function TodayTile({ href, icon: Icon, tone, label, sub, alert = false }: {
  href: string; icon: React.ComponentType<{ className?: string }>; tone: string; label: string; sub: string; alert?: boolean;
}) {
  return (
    <Link href={href} className={cn('flex min-h-[112px] flex-col gap-1 rounded-card border bg-card p-3', alert ? 'border-accent-red/40' : 'border-page')}>
      <span className={cn('mb-1 grid h-9 w-9 place-items-center rounded-xl text-white', tone)}><Icon className="h-[18px] w-[18px]" /></span>
      <b className="text-sm text-ink-900">{label}</b>
      <span className={cn('text-2xs leading-snug', alert ? 'font-bold text-accent-red-ink' : 'text-ink-400')}>{sub}</span>
    </Link>
  );
}

function AcademyRowSkeleton() {
  return (
    <div className="flex items-center gap-3 px-4 py-3 min-h-[52px]">
      <Skeleton className="h-7 w-7 rounded-md shrink-0" />
      <Skeleton className="h-3.5 w-24" />
    </div>
  );
}

function CoachToolsClassic() {
  const t = useTranslations('coachTools');
  const tn = useTranslations('nav');
  // Reuses Settings' own labels for the rows moved here from its "ניהול"
  // section below — same detail screens, just a one-tap-away entry point
  // instead of buried in the "More" overflow sheet.
  const ts = useTranslations('settings');
  const th = useTranslations('staffHub');
  // Role scenarios / super-user resolve synchronously — no fetch needed.
  const viewMode = getViewMode();
  const previewRole = viewMode && viewMode !== MAINTENANCE_MODE ? viewMode : null;

  // Best-effort viewer email: localStorage first, else the live Supabase
  // session — same resolution order as MaintenanceGate.
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    if (previewRole) return;
    const stored = localStorage.getItem('athlete_email') || localStorage.getItem('coach_email') || '';
    // Not the session's address while viewing as somebody: that one is the admin's.
    if (stored || isViewingPerson()) { setEmail(stored); return; }
    getSupabase().auth.getSession()
      .then(({ data }) => setEmail(data.session?.user?.email || ''))
      .catch(() => setEmail(''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Shared SWR cache (same endpoint/shape other role checks in the app use) —
  // revisiting this page shows the Academy row instantly from cache instead
  // of a skeleton flash every time.
  const { data, isLoading: roleLoading } = useApi<{ role?: string; roles?: string[]; isSuper?: boolean; qualitySession?: boolean }>(
    !previewRole && email ? '/api/auth/me' : null,
  );
  // The account's own view switch sits under a preview — see role-views.ts.
  const role = previewRole || getActiveViewRole() || (isSuperUser(email) ? 'admin' : data?.role) || null;
  const showAcademy = role === 'academy_coach' || role === 'admin';

  // ── Which Management page (Ofer, 2026-10-17: "different screens for a coach and a
  // manager — each needs to see different things"). Every role the account holds
  // counts (migration 127), so a club coach who also coaches in the academy gets
  // both parts, one after the other. A preview ("view as") is one role only.
  const held = previewRole ? [previewRole] : (data?.roles?.length ? data.roles : role ? [role] : []);
  const isAdminLens = role === 'admin' || held.includes('admin') || (!previewRole && isSuperUser(email));
  const isClubCoachLens = isAdminLens || held.includes('coach');
  // A race workout for one runner, straight to their Garmin (personal_race_workout flag).
  // With one planner on the website a runner's week is written there, and this second way in is not shown.
  const onePlanner = useOnePlanner().on;
  const personalWorkout = useFeature('personal_race_workout') && !onePlanner;
  const tpw = useTranslations('personalWorkout');
  // A manager is stored as academy_coach + academy_manager, so both parts would show.
  // The top bar's view switch (lib/role-views.ts) decides: in the manager view the
  // academy summary, in the coach view their own trainees; no choice made, both.
  const storedView = previewRole ? null : getStoredView();
  const managesAcademy = isAdminLens || held.includes('academy_manager');
  const isAcademyCoachLens = held.includes('academy_coach') && !(managesAcademy && storedView === 'manager');
  const isAcademyManagerLens = managesAcademy && !(held.includes('academy_coach') && storedView === 'coach');
  const { data: attention } = useApi<{ pain: number; wantsReply: number }>(isClubCoachLens ? '/api/staff/attention' : null);
  const { data: coachSpace } = useApi<{ on: boolean }>(isAdminLens ? '/api/coach-space/switch' : null);
  const subtitle = isAdminLens ? t('subtitleAdmin')
    : isAcademyManagerLens ? t('subtitleAcademyManager')
      : isAcademyCoachLens && !isClubCoachLens ? t('subtitleAcademyCoach')
        : t('subtitleClubCoach');

  // ── THE STATUS STRIP ───────────────────────────────────────────────────────
  // This page was a pure launcher: twelve rows, all equally quiet, and nothing
  // on it said whether anything needed doing. So a maintenance window left on
  // for days, or three people waiting a week for approval, were invisible until
  // somebody complained. Same SWR key the queue panel reads, so opening it is a
  // cache hit and the numbers here cannot disagree with the list inside.
  // 403 for non-approver staff just leaves `queue` undefined and the strip out.
  const { data: queue } = useApi<{ maintenance: boolean; members: EntryQueueMember[] }>(
    '/api/admin/entry-queue',
  );
  const members = queue?.members;
  // The same grouping the queue itself filters by, so the number you tap and the
  // list you land on are the same set — 'mine' needs an approval, 'login' is
  // "approved and still not inside", which is what statusStuck claims to count.
  const waiting = members?.filter((m) => flowGroup(m) === 'mine').length ?? 0;
  const blocked = members?.filter((m) => m.blocked).length ?? 0;
  const stuck = members?.filter((m) => flowGroup(m) === 'login').length ?? 0;
  const actionCards = buildActionCards({
    pain: isClubCoachLens ? attention?.pain : 0,
    reply: isClubCoachLens ? attention?.wantsReply : 0,
    approve: waiting,
    remind: stuck,
  });

  /**
   * A count worth interrupting for, as a pill. Zero shows nothing at all.
   * Carries the chevron itself, because `trailing` replaces it — a row that
   * loses its chevron the moment it gains a badge stops looking tappable.
   */
  const countPill = (n: number, tone: 'bad' | 'warn') =>
    n > 0 ? (
      <span className="flex items-center gap-2 shrink-0">
        <span
          className={`min-w-[22px] px-1.5 py-0.5 rounded-pill text-2xs font-bold text-center tabular-nums text-white ${
            // `band-3-ink` and not `band-3` as the WARN fill: white on #FF5315
            // measured 3.23:1 at 11px, and this is a bold count somebody reads at
            // arm's length to decide whether to open the queue. The ink companion
            // takes it to ~10:1 on the same hue. Only this pill changes — the
            // `iconBg` tiles below carry an ICON, which is a 3:1 graphic and not
            // text, so they keep the designer's colour.
            tone === 'bad' ? 'bg-accent-red' : 'bg-band-3-ink'
          }`}
        >
          {n}
        </span>
        <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
      </span>
    ) : undefined;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-3xl font-extrabold text-ink-700 tracking-tight" dir="rtl">{t('title')}</h1>
        <p className="text-ink-400 mt-1 text-sm" dir="rtl">{subtitle}</p>
      </div>

      {/* What to do now (P2 item 16): a verb, one sentence with the count inside it, one
          button — most urgent first, nothing when nothing is waiting. The maintenance
          window stays a status row above them: it is a state to switch off, not a queue. */}
      {!!members && queue!.maintenance && (
        <InsetSection header={t('statusHeader')}>
          <InsetRow
            icon={Wrench}
            iconBg="bg-accent-red"
            label={t('statusMaintenance')}
            sublabel={t('statusMaintenanceBlocked', { count: blocked })}
            href="/dashboard/entry-queue?at=mine"
            trailing={countPill(blocked, 'bad')}
          />
        </InsetSection>
      )}
      <ActionCards approveNote cards={actionCards} href={(k) => ACTION_HREF[k] ?? null} />

      {personalWorkout && isClubCoachLens && (
        <InsetSection>
          <InsetRow icon={Footprints} iconBg="bg-brand-600" label={tpw('toolsRow')} sublabel={tpw('toolsRowSub')} href="/dashboard/personal-workout" />
        </InsetSection>
      )}

      {/* ── The academy coach: their trainees, today (academy-coach.html) ── */}
      {isAcademyCoachLens && (
        <section className="space-y-2">
          <h2 className="px-1 text-xs font-bold text-ink-400">{t('myTrainees')}</h2>
          <AcademyCoachToday scope="coach" />
          <InsetSection>
            <InsetRow icon={GraduationCap} iconBg="bg-band-2-ink" label={tn('academy')} href="/dashboard/academy" />
            {!isAcademyManagerLens && !isAdminLens && <HealthDeclarationStaffRow />}
          </InsetSection>
        </section>
      )}

      {/* ── The academy manager: the academy at a glance ── */}
      {isAcademyManagerLens && !isAdminLens && (
        <section className="space-y-2">
          <h2 className="px-1 text-xs font-bold text-ink-400">{t('academyHeader')}</h2>
          <AcademyManagerSummary />
          <HealthDeclarationStaffRow section />
        </section>
      )}

      {/* ── The club coach: today's three doors, with what is waiting behind them ── */}
      {isClubCoachLens && (
        <section className="space-y-2">
          <h2 className="px-1 text-xs font-bold text-ink-400">{t('todayHeader')}</h2>
          <div className="grid grid-cols-3 gap-2">
            <TodayTile href="/dashboard/practice-attendance" icon={UserCheck} tone="bg-accent-600" label={tn('practiceAttendance')} sub={t('tileAttendanceSub')} />
            <TodayTile
              href="/dashboard/workout-feedback"
              icon={MessageSquare}
              tone="bg-accent-red"
              label={tn('workoutFeedback')}
              sub={t('tileFeedbackSub')}
            />
            <TodayTile href="/dashboard/athletes" icon={Users} tone="bg-brand-600" label={tn('athletes')} sub={t('tileAthletesSub')} />
          </div>
        </section>
      )}

      {/* The control room, first and in a section of its own — it is not one tool
          among twelve, it is the screen that says whether the club is fine. It used
          to be what /dashboard rendered for an admin; now that /dashboard is the
          training home for an admin who runs (which in this club is all of them),
          this row is how they get to it: two taps, from a tab they already live in.
          A pure admin still lands on it at /dashboard, so for them this is a second
          door to the same screen — see ControlRoomScreen. */}
      {isAdminLens && <InsetSection>
        {/* The coach space (lib/coach-space), first: the admin opens it here while it is still off
            for the coaches, and switches it on from its own screen (Ofer 10-23). */}
        <InsetRow icon={Footprints} iconBg="bg-brand-600" label={t('coachAreaLabel')} sublabel={coachSpace ? (coachSpace.on ? t('coachAreaOn') : t('coachAreaOff')) : t('coachAreaSub')} href="/dashboard/coach/today" />
        {/* The control room moved here from the admin's home (2026-10-20), which is now
            "מדרגות במספרים" — still reachable from here too. */}
        <InsetRow
          icon={Gauge}
          iconBg="bg-brand-600"
          label={tn('controlRoom')}
          sublabel={t('controlRoomSub')}
          href="/dashboard/control-room"
        />
        <ResultApprovalsRow />
        <HealthDeclarationStaffRow />
        <InsetRow icon={BarChart3} iconBg="bg-ink-900" label={t('clubNumbers')} sublabel={t('clubNumbersSub')} href="/dashboard/numbers" />
      </InsetSection>}

      {/* חנות: the Podium round's live status and every door into it, plus the club store (Ofer 10-26). */}
      {isAdminLens && <InsetSection><StoreRow /></InsetSection>}

      {isClubCoachLens && <>

      {/* The coach's own part of the Saturday's setup, how far it is (components/week-setup, 10-24). */}
      <WeekSetupGlance />

      <InsetSection header={t('planning')}>
        {/* "תחילת שבוע" (lib/week-setup): the whole week in one screen, every part with its owner. */}
        <InsetRow icon={CalendarCheck} iconBg="bg-ink-900" label={t('weekSetup')} sublabel={t('weekSetupSub')} href="/dashboard/week" />
        <InsetRow icon={Calendar} iconBg="bg-brand-600" label={tn('planner')} href="/dashboard/plan/new" />
        {/* "אימון ליום אחד" (lib/day-session): the super user's alone while the flag is off,
            then every coach and admin. The API answers 403 to anyone else either way. */}
        {/* `isSuper` from the server too: a Strava sign-in's address never matches the literal. */}
        {!previewRole && (isSuperUser(email) || data?.isSuper || (DAY_SESSION_FOR_ALL && (role === 'admin' || role === 'coach'))) && (
          <InsetRow icon={CalendarPlus} iconBg="bg-accent-600" label={t('daySession')} sublabel={t('daySessionSub')} href="/dashboard/day-session" />
        )}
        <InsetRow icon={Clock} iconBg="bg-band-3" label={tn('history')} href="/dashboard/history" />
      </InsetSection>

      <InsetSection header={t('rosterAndGroups')}>
        {/* כלי צוות (round 9): the coaching screens, one drill-in (lib/admin/manage-groups). */}
        <InsetRow icon={Users} iconBg="bg-brand-600" label={th('rowLabel')} sublabel={th('rowSub')} href="/dashboard/manage/staff" />
        <InsetRow icon={Layers} iconBg="bg-accent-600" label={tn('groups')} href="/dashboard/groups" />
        {roleLoading ? (
          <AcademyRowSkeleton />
        ) : showAcademy || isAcademyManagerLens || isAcademyCoachLens ? (
          <InsetRow icon={GraduationCap} iconBg="bg-band-2" label={tn('academy')} href="/dashboard/academy" />
        ) : null}
      </InsetSection>

      <InsetSection header={t('insights')}>
        <InsetRow icon={BarChart3} iconBg="bg-violet-500" label={tn('teamVolume')} href="/dashboard/team-volume" />
        <InsetRow icon={CalendarDays} iconBg="bg-accent-red" label={tn('calendar')} href="/dashboard/calendar" />
        {/* Pack stories: the super user's alone while it is tried out. The quality
            session: his, and the "אינסטגרם" switch's. Neither is in the nav, since
            every admin gets every nav item. The APIs behind them say 403 to anyone else. */}
        {!previewRole && isSuperUser(email) && (
          <InsetRow icon={Images} iconBg="bg-pink-600" label={t('packStories')} sublabel={t('packStoriesSub')} href="/dashboard/pack-stories" />
        )}
        {!previewRole && (isSuperUser(email) || data?.qualitySession) && (
          <InsetRow icon={Zap} iconBg="bg-orange-500" label={t('qualitySession')} sublabel={t('qualitySessionSub')} href="/dashboard/quality-session" />
        )}
      </InsetSection>
      </>}

      {/* The academy, for an admin: the same summary the academy manager starts with. */}
      {isAdminLens && (
        <section className="space-y-2">
          <h2 className="px-1 text-xs font-bold text-ink-400">{t('academyHeader')}</h2>
          <AcademyManagerSummary />
        </section>
      )}

      {isClubCoachLens && <>
      <InsetSection header={t('usersHeader')}>
        {/* First row in Management on purpose: it is the only screen that answers
            "why can't this person get in" across BOTH gates — approval and the
            maintenance window — and the only one that can open them together. */}
        <InsetRow
          icon={DoorOpen}
          iconBg="bg-brand-600"
          label={t('entryQueue')}
          href="/dashboard/entry-queue"
          trailing={countPill(waiting, 'bad')}
        />
        {/* Directly under the entry queue, and it used to be labelled "הרשמות" —
            two adjacent rows in one section, both reading as "the people waiting to
            get in", going to two different screens. This one is the paperwork: the
            whole submission log, rejections included. The queue above is where
            anybody is actually let in. */}
        <InsetRow icon={FileClock} iconBg="bg-ink-700" label={ts('registrationLog')} href="/dashboard/settings?tab=registrations" />
        <InsetRow icon={Users} iconBg="bg-indigo-500" label={ts('userManager')} href="/dashboard/settings?tab=users" />
        {/* Several roles per person and the academy manager (migration 127). The
            route is admin-only, so the row is too. */}
        {role === 'admin' && (
          <InsetRow icon={UserCog} iconBg="bg-brand-600" label={ts('rolesManager')} sublabel={ts('rolesManagerSub')} href="/dashboard/roles" />
        )}
        <InsetRow icon={Layout} iconBg="bg-band-3" label={ts('tabManager')} href="/dashboard/settings?tab=tabs" />
      </InsetSection>

      <InsetSection header={t('contentHeader')}>
        {/* The reports inbox has its own screen now (next to the review screen
            people file from), so this row points at it directly instead of at a
            tab inside Settings. */}
        <InsetRow icon={MessageSquare} iconBg="bg-teal-500" label={ts('feedback')} href="/dashboard/review/all" />
        {/* Tomorrow's 05:00 release and the day's pick of what the What's new sheet features. */}
        <InsetRow icon={Sparkles} iconBg="bg-brand-600" label={ts('whatsNew')} href="/dashboard/whats-new" />
        <InsetRow icon={Bell} iconBg="bg-accent-red" label={ts('notificationCenter')} href="/dashboard/settings?tab=notifications" />
        {/* Directly under it: that row SENDS one, this one decides who receives
            the club's automatic alerts (bug report, pain flag, sign-up, the
            health checks) and shows what every member gets. Admin-only behind the
            API, so a coach who taps it is told so rather than shown an empty grid. */}
        <InsetRow icon={ShieldCheck} iconBg="bg-ink-700" label={ts('notificationRouting')} href="/dashboard/settings?tab=notifRouting" />
        <InsetRow icon={Bell} iconBg="bg-band-2" label={ts('workoutReminders')} href="/dashboard/settings?tab=reminders" />
        <InsetRow icon={Award} iconBg="bg-fuchsia-500" label={ts('badgeManager')} href="/dashboard/settings?tab=badges" />
        <InsetRow icon={Trophy} iconBg="bg-band-3" label={ts('challengeManager')} href="/dashboard/settings?tab=challenges" />
        <InsetRow icon={Gift} iconBg="bg-pink-600" label={ts('perksManager')} href="/dashboard/settings?tab=perks" />
      </InsetSection>

      <InsetSection header={t('fixesHeader')}>
        {/* Last, and the only repair tool in the list: it pulls the Garmin
            history the 100-activity sync never asked for, which is what made a
            marathon PR wrong. Reached for when something looks off, not routinely. */}
        <InsetRow icon={History} iconBg="bg-brand-600" label={ts('garminHistoryTitle')} href="/dashboard/settings?tab=garminHistory" />
      </InsetSection>
      </>}

      <InsetSection>
        <InsetRow icon={Settings} iconBg="bg-ink-300" label={tn('settings')} href="/dashboard/settings" />
      </InsetSection>
    </div>
  );
}

/**
 * The admin home's ניהול is the short version (components/admin/AdminManage,
 * 2026-10-20); every other staff account keeps the classic page.
 */
export default function CoachToolsPage() {
  const nav = useNavIdentity();
  if (isAdminHome(nav)) return <AdminManage />;
  return <CoachToolsClassic />;
}
