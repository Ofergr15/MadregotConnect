'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { GuideEntryCard } from '@/components/academy/GuideEntryCard';
import { EmptyPlanCoach } from '@/components/academy/EmptyPlanCoach';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Flag, GraduationCap, MessageCircle } from 'lucide-react';
import { cn, israelToday } from '@/lib/utils';
import { SizedImg } from '@/components/SizedImg';
import { useApi } from '@/lib/api';
import { EmptyState, LoadError, PartialNote, Sheet, SkeletonList } from '@/components/ui';
import { fmtKm, fmtPace } from '@/lib/academy/pace-verdict';
import { weekDates, type HomeUnplanned, type HomeWorkout, type TraineeHome } from '@/lib/academy/trainee-home';
import type { TestInvitation } from '@/lib/academy/testInvite';
import { initialsOf, shiftWeek, sundayOf } from './types';
import { AcademyThreadPanel } from './AcademyThreadPanel';
import { MyInvitation } from './MyInvitation';
import { MyTestsCard } from './MyTestsCard';
import { PersonalRaceBanner } from '@/components/GoalRaceBanner';
import { RaceResultCard } from '@/components/academy/RaceResultCard';
import { QuickQuestionsCard } from '@/components/academy/QuickQuestionsCard';
import { TestEntryCard } from './completion/TestEntryCard';
import { PaceText } from './PaceMark';
import { BidiText } from '@/components/BidiText';
import { WorkoutPlanSheet } from './WorkoutPlanSheet';
import { joinNames } from '@/lib/academy/members';
import { CoachAvatarStack } from './CoachAvatarStack';
import { PaceUpdateCard } from './tools/PaceUpdateCard';
import { KmCard } from '@/components/trainee/KmCard';
import { JourneyTiles } from '@/components/trainee/JourneyTiles';
import { WEEKDAY_KEYS } from '@/components/trainee/ui';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { withoutParam } from '@/lib/academy/strip-param';
import { weekRanM } from '@/lib/academy/both-workouts';
import { afterOverlayClosed } from '@/lib/use-back-dismiss';

// The academy as one of its trainees sees it — mockup academy-trainee-home-v4.
//
// Screen one, above the fold on an iPhone 14: who coaches me (and whether they
// wrote), what I'm training for and how long is left, my paces, twelve weeks of
// kilometres ending at this one, and this week's plan day by day with what I
// actually ran under each session. Screen two, "המסע שלי": the long-run numbers and
// my tests.
//
// What is NOT here any more, on purpose (2026-10-06): the leaderboard, the rank,
// "the academy this week" and the mini-stats. In a 1:1 academy the comparison
// that matters is me against my plan, and a table of teammates' kilometres on the
// screen about my training answered a question nobody asked it.
//
// Every pace on the screen goes through ONE rule (lib/academy/pace-verdict.ts):
// green on plan, green ▲ faster, orange ▼ slower. Tapping a session opens its
// plan-vs-actual sheet; tapping the coach opens the conversation.
//
// Reads /api/academy/me, gated self-or-staff, about this one trainee only.
//
// Copy: the shared `academy` namespace (`t`) and this screen's own `academyMyView` (`tm`),
// i18n sweep 4; the day letters are `workoutBook.dayShort`, as on the week board. The steps'
// labels and the goal's subtitle still arrive in Hebrew from /api/academy/me.

const bdi = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

const RING_C = 2 * Math.PI * 15;

/** "4.10" */
function dm(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return `${d.getUTCDate()}.${d.getUTCMonth() + 1}`;
}

/** "4–10.10", or "27.9–3.10" across a month. */
function weekRange(weekStart: string): string {
  const [first, , , , , , last] = weekDates(weekStart);
  const a = new Date(`${first}T12:00:00Z`);
  const b = new Date(`${last}T12:00:00Z`);
  return a.getUTCMonth() === b.getUTCMonth()
    ? `${a.getUTCDate()}–${dm(last)}`
    : `${dm(first)}–${dm(last)}`;
}

export function AcademyMyView({ athleteId, openThread = false, raiseTest = false, raiseEntry = false, openDate = null }: {
  /** `null` while the id is still being read from storage; `''` once we've looked and found nobody. */
  athleteId: string | null;
  /** `?thread=mine` — a push about the conversation was tapped: open it. */
  openThread?: boolean;
  /** `?test=mine` — a test reminder was tapped: bring the test card into view. */
  raiseTest?: boolean;
  /** `?test=entry` — the "לבקש מכולם" request was tapped: bring the entry card into view. */
  raiseEntry?: boolean;
  /**
   * `?open=YYYY-MM-DD` — the morning reminder (and the plan pushes) name a day: open that
   * day's workout, on its week (launch N22; the classic home ignored it).
   */
  openDate?: string | null;
}) {
  const t = useTranslations('academy');
  const tm = useTranslations('academyMyView');
  const tb = useTranslations('workoutBook');
  const locale = useLocale();
  const router = useRouter();
  const [weekStart, setWeekStart] = useState(() => (openDate ? sundayOf(new Date(`${openDate}T12:00:00`)) : getDisplayWeekStart(new Date())));
  const [today] = useState(() => israelToday());
  /** Set by `MyInvitation`, so the top slot only takes room when there is a card in it. */
  const [hasInvitation, setHasInvitation] = useState(false);
  const [invitation, setInvitation] = useState<TestInvitation | null>(null);
  /**
   * Set when a result is saved from the tests card, read by `MyInvitation` at the
   * top. The two fetch independently — deliberately, so a bad minute on the trend
   * endpoint cannot cost somebody the date of their test — so only this screen
   * knows that saving a result changes what the invitation should say.
   */
  const [resultJustSent, setResultJustSent] = useState(false);
  /** The result was for a race that is no longer the goal: said here, as the card it was typed in may be gone. */
  const [raceChanged, setRaceChanged] = useState(false);
  const tRace = useTranslations('raceResult');
  const [sheetDate, setSheetDate] = useState<string | null>(null);
  /** Which of that day's workouts: null = its own row. Kept while the sheet closes. */
  const [sheetKey, setSheetKey] = useState<string | null>(null);
  const [threadOpen, setThreadOpen] = useState(false);
  /** The dot clears as soon as the conversation has been opened once. */
  const [threadSeen, setThreadSeen] = useState(false);
  const testsRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);

  const { data: answer, isLoading, error, mutate } = useApi<TraineeHome>(
    athleteId ? `/api/academy/me?athleteId=${encodeURIComponent(athleteId)}&weekStart=${weekStart}` : null,
    // Another week waits in the week's own part: the rest, and what is typed in it, stays on screen.
    { keepPreviousData: true },
  );
  // Kept from another person's home: not shown.
  const data = answer?.athlete && answer.athlete.athleteId !== athleteId ? undefined : answer;

  const openConversation = useCallback(() => {
    setSheetDate(null);
    setThreadOpen(true);
    setThreadSeen(true);
  }, []);

  // A push lands here with `?thread=mine`. Followed when it flips, so a second tap
  // while the screen is open opens the sheet again.
  useEffect(() => { if (openThread) openConversation(); }, [openThread, openConversation]);

  // `?open=` — that day's sheet, on that day's week; followed when the link changes.
  useEffect(() => {
    if (!openDate) return;
    setWeekStart(sundayOf(new Date(`${openDate}T12:00:00`)));
    setSheetKey(null);
    setSheetDate(openDate);
  }, [openDate]);

  // `?test=mine`: the invitation (when there is one) sits at the very top already;
  // otherwise the tests card is below the fold and is scrolled to.
  const loaded = !!data?.isMember;
  useEffect(() => {
    if (!raiseTest || !loaded) return;
    const id = setTimeout(() => {
      const target = hasInvitation ? topRef.current : testsRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 400);
    return () => clearTimeout(id);
  }, [raiseTest, loaded, hasInvitation]);

  /** Read, and the server answered with another week (this device's clock is ahead): that week is the one drawn. */
  const answeredWeek = data?.weekStart && !isLoading && !error ? data.weekStart : null;
  const drawnWeek = answeredWeek ?? weekStart;
  const isCurrentWeek = drawnWeek === sundayOf(new Date());
  /** The newest week that is open: the next one from Saturday at 20:00 (getDisplayWeekStart). */
  const isNewestWeek = weekStart >= getDisplayWeekStart(new Date()) || drawnWeek < weekStart;

  if (athleteId === null || (!!athleteId && isLoading && !data)) {
    return <div className="p-4"><SkeletonList count={6} /></div>;
  }
  // A failed read is not "not a member" and not an empty week: it was drawn as the
  // trainee's home with nothing in it (R22 G3 #141). Said, with a retry.
  if (!data && error) return <LoadError onRetry={() => { void mutate(); }} />;

  // "You're not in the academy" is a legitimate answer, not an error — a club
  // runner who lands here gets told how to join rather than an empty dashboard.
  if (!athleteId || (data && !data.isMember)) {
    return <EmptyState icon={GraduationCap} title={t('notMemberTitle')} description={t('notMemberDesc')} />;
  }

  const coach = data?.coach ?? null;
  // Every coach (a shared trainee has several, all equal); an older payload has
  // only `coach`.
  const coachList = data?.coaches?.length ? data.coaches : coach ? [coach] : [];
  const firstOf = (name: string) => name.split(' ')[0];
  // "Dana" or "Dana ו־Guy" — the header line and the conversation's title.
  const coachFirst = coachList.length ? joinNames(locale, coachList.map((c) => firstOf(c.name))) : null;
  const multi = coachList.length > 1;
  const unread = !threadSeen && (data?.unread ?? 0) > 0;
  const otherWeek = !!data && data.weekStart !== weekStart;
  const weekFailed = otherWeek && !!error && !isLoading;
  const weekWaits = otherWeek && isLoading;
  const week = weekWaits || weekFailed ? undefined : data?.week;
  const historyMissing = !!data?.missing?.includes('history');
  const byDate = new Map((week?.workouts ?? []).map((w) => [w.date, w]));
  const doneKm = weekRanM(week);
  /** Runs with no workout: rows of their own, as on the week board. */
  const extraRuns = (week?.unplanned ?? []).filter((u) => !u.sameDay);
  /** The week's counts, over both workouts of a day that has two. */
  const counts = week?.all ?? week;
  const openRow = (w: HomeWorkout, other: boolean) => { setSheetKey(other ? w.workoutKey ?? null : null); setSheetDate(w.date); };

  return (
    <div className="flex flex-col gap-[7px]" dir="rtl" ref={topRef}>
      {/* The invitation FIRST, above everything: it is the one card on this screen that
          asks the trainee for something with a date on it, and on a test day it is the
          only thing they came for. Outside the tests card on purpose — that one renders
          nothing when its request fails, which is right for history and wrong for an
          appointment. */}
      {data?.athlete?.athleteId && (
        <div className={cn(!hasInvitation && 'hidden')}>
          <MyInvitation
            athleteId={data.athlete.athleteId}
            watchConnected={data.athlete.hasWatch}
            coachName={data.coach?.name ?? null}
            onVisible={setHasInvitation}
            onInvitation={setInvitation}
            resultJustSent={resultJustSent}
          />
        </div>
      )}

      {/* ── Header: the coach, the title, the week ── */}
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={openConversation}
          aria-label={unread ? (coach ? tm('ariaThreadNewFrom', { coach: coachFirst ?? '' }) : tm('ariaThreadNew')) : tm('ariaThread')}
          className={cn(
            'relative grid h-11 shrink-0 place-items-center text-13 font-extrabold text-white active:scale-95 transition-transform',
            multi ? 'min-w-11' : 'w-11 rounded-full bg-brand-600',
          )}
        >
          {multi
            ? <CoachAvatarStack coaches={coachList} size={36} />
            : coach?.avatarUrl
            ? <SizedImg src={coach.avatarUrl} px={48} alt="" className="h-full w-full rounded-full object-cover" />
            : coach ? initialsOf(coach.name) : <GraduationCap className="h-5 w-5" />}
          {unread && <i className="absolute -top-px start-[-1px] h-3 w-3 rounded-full border-2 border-page bg-accent-red" aria-hidden />}
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-[21px] font-black leading-tight text-ink-700">{tm('title')}</h1>
          <p className="truncate text-xs text-ink-400">
            {/* RTL, not auto, for "Dana ו־Guy": auto would read the Latin first name and
                lay the ו־ out left-to-right, glued to the wrong name. */}
            {coachFirst && <>{tm.rich('withCoach', { name: coachFirst, coach: (chunks) => <span dir={multi ? 'rtl' : 'auto'}>{chunks}</span> })} · </>}
            {isCurrentWeek ? tm('thisWeek') : tm('week')} <bdi dir="ltr">{weekRange(drawnWeek)}</bdi>
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <button
            type="button"
            onClick={() => setWeekStart(shiftWeek(drawnWeek, -1))}
            aria-label={t('previousWeek')}
            className="grid h-11 w-11 place-items-center rounded-full bg-card text-ink-500 active:scale-95"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => setWeekStart(shiftWeek(drawnWeek, 1))}
            disabled={isNewestWeek}
            aria-label={t('nextWeek')}
            className="grid h-11 w-11 place-items-center rounded-full bg-card text-ink-500 active:scale-95 disabled:opacity-30"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* ── My coach updated my paces (coach tools, phone 6) ── */}
      {data?.paceUpdate && <PaceUpdateCard card={data.paceUpdate} />}

      {/* ── "חסר לנו הטסט האחרון שלך" (academy-existing-trainees, phone 4): renders only while
          there is no usable test, and says "ממתין לאישור" once one is sent. ── */}
      {data?.athlete?.athleteId && <TestEntryCard athleteId={data.athlete.athleteId} onSent={() => setResultJustSent(true)} raise={raiseEntry} />}

      {/* ── "4 שאלות קצרות": the characterization an existing trainee never had a call for.
          Renders only until answered. ── */}
      {data?.athlete?.athleteId && <QuickQuestionsCard athleteId={data.athlete.athleteId} />}

      {/* ── What I'm training for ──
          A race with a day: the same week-squares line as the feed, but THEIR race, target and
          block (goal module, migration 148). A goal with no race keeps the plain card. */}
      {raceChanged && <p role="status" className="rounded-xl bg-[#FDF0E2] px-3 py-2.5 text-[13px] font-bold text-[#8A4308]">{tRace('raceChanged')}</p>}
      {data?.raceResult && data.athlete?.athleteId ? (
        <RaceResultCard key={data.raceResult.raceDate} athleteId={data.athlete.athleteId} race={data.raceResult} onDone={() => void mutate()}
          onRaceChanged={(changed) => { setRaceChanged(changed); if (changed) void mutate(); }} />
      ) : data?.goal?.raceDate && data.goal.daysLeft == null ? null : data?.goal?.raceDate && data.goal.daysLeft != null && data.goal.totalWeeks ? (
        <PersonalRaceBanner
          name={data.goal.title}
          raceDate={data.goal.raceDate}
          days={data.goal.daysLeft}
          week={data.goal.week ?? 0}
          totalWeeks={data.goal.totalWeeks}
          weeksToBlock={data.goal.weeksToBlock}
          goalTime={data.goal.goalTime}
          dateIsEstimate={data.goal.dateIsEstimate}
        />
      ) : data?.goal && (
        <div className="flex items-center gap-2.5 rounded-2xl bg-gradient-to-l from-brand-600 to-[#3B49FF] px-2.5 py-[7px] text-white">
          <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-xl bg-white/20" aria-hidden><Flag className="h-[18px] w-[18px]" /></span>
          <div className="min-w-0 flex-1">
            <b className="block truncate text-[14.5px] font-black leading-5"><BidiText text={data.goal.title} /></b>
            {data.goal.subtitle && <small className="block truncate text-xs leading-4 opacity-90"><BidiText text={data.goal.subtitle} /></small>}
          </div>
          {data.goal.daysLeft != null && (
            <div className="shrink-0 rounded-xl bg-white/15 px-2.5 py-1 text-center">
              <b className="block text-xl font-black leading-none tabular-nums">{data.goal.daysLeft}</b>
              <span className="block text-xs leading-3 opacity-85">{tm('days')}</span>
            </div>
          )}
        </div>
      )}

      {/* ── My paces ── */}
      {data?.paces && (
        <div className="flex gap-1.5">
          {data.paces.bandNumber != null && (
            <PaceTile value={String(data.paces.bandNumber)} label={tm('pace_band')} highlight />
          )}
          <PaceTile value={fmtPace(data.paces.easy)} label={tm('pace_easy')} />
          <PaceTile value={fmtPace(data.paces.tempo)} label={tm('pace_tempo')} />
          <PaceTile value={fmtPace(data.paces.threshold)} label={tm('pace_threshold')} />
          <PaceTile value={fmtPace(data.paces.interval)} label={tm('pace_interval')} />
        </div>
      )}

      {/* ── Twelve weeks of kilometres ── */}
      {historyMissing && <PartialNote onRetry={() => { void mutate(); }} />}
      {weekWaits && <div aria-hidden className="h-[122px] animate-pulse rounded-2xl bg-card" />}
      {data?.km && week && !historyMissing && (
        <KmCard
          weeks={data.km.weeks}
          plannedKm={week.all?.plannedKm ?? data.km.plannedKm}
          avgKm={data.km.avgKm}
          doneKm={Math.round(doneKm / 100) / 10}
          isCurrentWeek={isCurrentWeek}
          completed={counts!.completedCount}
          planned={counts!.plannedCount}
        />
      )}

      {/* ── This week, Sunday to Saturday ── */}
      {weekFailed && <PartialNote onRetry={() => { void mutate(); }} />}
      <div className="overflow-hidden rounded-2xl bg-card">
        {weekWaits ? <div className="p-3"><SkeletonList count={5} /></div> : weekFailed ? null : !week || week.workouts.length === 0 ? (
          <>
            <div className="px-4 py-6 text-center text-xs text-ink-400">
              {t('noPlannedWorkouts')}
              <EmptyPlanCoach className="mt-1.5" onOpen={openConversation} />
            </div>
            {extraRuns.map((u) => <UnplannedRow key={u.activityId} u={u} />)}
          </>
        ) : (
          weekDates(drawnWeek).map((date) => {
            const w = byDate.get(date);
            const day = tb(`dayShort.${WEEKDAY_KEYS[new Date(`${date}T12:00:00Z`).getUTCDay()]}`);
            const runs = extraRuns.filter((u) => u.date === date).map((u) => <UnplannedRow key={u.activityId} u={u} />);
            if (!w) {
              return runs.length ? runs : (
                <div key={date} className="flex min-h-[26px] items-center gap-2.5 border-b border-page/60 px-3 last:border-0">
                  <span className="w-8 shrink-0 text-center text-[12.5px] font-black text-ink-300">{day}</span>
                  <span className="text-xs text-ink-300">{tm('rest')}</span>
                </div>
              );
            }
            return [...[w, ...(w.sameDay ?? [])].map((x, i) => (
              <WorkoutRow key={i ? `${date}-${i}` : date} w={x} day={day} isToday={date === today} unsure={!!x.notJudged && date <= today} onOpen={() => openRow(x, i > 0)} />
            )), ...runs];
          })
        )}
        {/* The whole week (book v3): totals, the colour strips, what is on the watch. */}
        <Link
          href={`/dashboard/academy/week?weekStart=${drawnWeek}`}
          className="flex min-h-[44px] items-center justify-center gap-0.5 border-t border-page/60 text-[12.5px] font-extrabold text-brand-600"
        >
          {t('openWeek')} <ChevronLeft className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* Day one: where everything is (lib/academy/guide.ts). */}
      <GuideEntryCard />

      {/* ── Below the fold: the journey ── */}
      {data?.journey && (
        <MyJourney
          journey={data.journey}
          historyMissing={historyMissing}
          athlete={data.athlete ?? null}
          invitation={invitation}
          testsRef={testsRef}
          onRecorded={() => setResultJustSent(true)}
        />
      )}

      {data?.athlete?.athleteId && (
        <WorkoutPlanSheet
          // Another workout of the day is another sheet: the last one's answer is not kept under it.
          key={sheetKey ?? 'day'}
          athleteId={data.athlete.athleteId}
          date={sheetDate}
          workoutKey={sheetKey}
          coachName={coach?.name ?? null}
          onOpenChange={(open) => { if (!open) setSheetDate(null); }}
          onOpenThread={openConversation}
        />
      )}

      {/* The conversation, over the home: newest at the bottom and in view, the
          composer pinned under it, the older messages behind one tap. */}
      <Sheet
        open={threadOpen}
        onOpenChange={(open) => {
          setThreadOpen(open);
          // Closed: drop `?thread=mine`, so the next link to the thread reopens it (launch N23).
          if (!open) {
            afterOverlayClosed(() => {
              const next = withoutParam(window.location.href, 'thread');
              if (next) router.replace(next, { scroll: false });
            });
          }
        }}
        title={coachFirst ? tm('threadTitleWith', { name: coachFirst }) : tm('threadTitle')}
        className="h-[88dvh]"
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden pb-3"
      >
        {threadOpen && (
          <AcademyThreadPanel athleteId={data?.athlete?.athleteId} layout="sheet" className="min-h-0 flex-1" />
        )}
      </Sheet>
    </div>
  );
}

/**
 * "המסע שלי": the long-run numbers (trainee/JourneyTiles.tsx, shared with 7ג of the trainee
 * experience v2) and the tests card.
 */
export function MyJourney({ journey, historyMissing = false, athlete, invitation, testsRef, onRecorded }: {
  journey: NonNullable<TraineeHome['journey']>;
  historyMissing?: boolean;
  athlete: TraineeHome['athlete'] | null;
  invitation: TestInvitation | null;
  testsRef: React.Ref<HTMLDivElement>;
  onRecorded: () => void;
}) {
  return (
    <section className="mt-5 flex flex-col gap-[7px]">
      <JourneyTiles journey={journey.all ? { ...journey, ...journey.all } : journey} historyMissing={historyMissing} />
      {athlete?.athleteId && (
        <MyTestsCard
          ref={testsRef}
          athleteId={athlete.athleteId}
          name={athlete.name}
          invitation={invitation}
          onRecorded={onRecorded}
        />
      )}
    </section>
  );
}

function PaceTile({ value, label, highlight }: { value: string; label: string; highlight?: boolean }) {
  return (
    <div className={cn('flex-1 rounded-xl px-0.5 py-1 text-center', highlight ? 'bg-brand-600/10' : 'bg-card')}>
      <b className={cn('block text-[14.5px] font-black leading-[19px] tabular-nums', highlight ? 'text-brand-600' : 'text-ink-700')}>
        <bdi dir="ltr">{value}</bdi>
      </b>
      <span className="block text-xs text-ink-400">{label}</span>
    </div>
  );
}

// ── One day of the week ─────────────────────────────────────────────────────

function WorkoutRow({ w, day, isToday, unsure = false, onOpen }: {
  w: HomeWorkout;
  day: string;
  isToday: boolean;
  /** Neither done nor missed: the day's run may have been both workouts. */
  unsure?: boolean;
  onOpen: () => void;
}) {
  const tm = useTranslations('academyMyView');
  const tw = useTranslations('trainee.week');
  const s = w.status;
  const km = (m: number | null) => fmtKm(m);
  // Beside the percent of a written range stand its two ends, not the middle (RowStatus.rangePct).
  const plannedOf = s.kind === 'partial' && s.rangePct != null && w.plannedMinM != null && w.plannedMaxM != null
    ? `${km(w.plannedMinM)}–${km(w.plannedMaxM)}`
    : km(w.plannedM);
  let sub: React.ReactNode;
  if (s.kind === 'done' || s.kind === 'partial') {
    sub = (
      <>
        {s.kind === 'partial'
          ? <span>{tm.rich('kmOf', { done: km(w.actualM), planned: plannedOf, bdi })}</span>
          : <span>{tm.rich('km', { km: km(w.actualM), bdi })}</span>}
        {w.pace && <> · <PaceText pace={w.pace.actual} verdict={w.pace.verdict} /></>}
      </>
    );
  } else if (s.kind === 'missed') {
    sub = <span>{tm.rich('kmMissed', { km: km(w.plannedM), bdi })}</span>;
  } else if (unsure) {
    sub = <span>{tm.rich('km', { km: km(w.plannedM), bdi })} · {tm('notKnown')}</span>;
  } else if (w.noData) {
    sub = <span>{tm.rich('km', { km: km(w.plannedM), bdi })} · {tw('excuse.noData')}</span>;
  } else if (isToday && w.plannedDurationSec) {
    sub = <span>{tm.rich('kmAbout', { km: km(w.plannedM), min: Math.round(w.plannedDurationSec / 60), bdi })}</span>;
  } else {
    sub = (
      <span>
        {tm.rich('km', { km: km(w.plannedM), bdi })}
        {w.plannedPace != null && <> · <bdi dir="ltr">{fmtPace(w.plannedPace)}</bdi></>}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'flex w-full flex-wrap items-center gap-x-2.5 border-b border-page/60 px-3 text-start last:border-0 active:bg-page/30',
        isToday ? 'border-s-4 border-s-brand-600 bg-brand-600/[0.05] py-[9px]' : 'min-h-[47px]',
      )}
    >
      <span className="w-8 shrink-0 text-center leading-[1.05]">
        <b className={cn('block text-sm font-black', isToday ? 'text-brand-600' : 'text-ink-700')}>{day}</b>
        <span className="text-xs text-ink-400"><bdi dir="ltr">{dm(w.date)}</bdi></span>
      </span>
      <span className="min-w-0 flex-1">
        <b className="flex items-center text-[14.5px] font-extrabold text-ink-700">
          {/* Pinned number runs: "6×800" otherwise renders as "800×6" in this RTL line. */}
          <span className="truncate"><BidiText text={w.name} /></span>
          {isToday && <span className="ms-1.5 shrink-0 rounded-[5px] bg-brand-600 px-1.5 text-xs font-black leading-[15px] text-white">{tm('today')}</span>}
        </b>
        <span className="mt-px flex items-center gap-1.5 text-xs text-ink-400">
          <span className="min-w-0 truncate">{sub}</span>
          {w.hasFeedback && <span role="img" className="grid h-4 w-5 shrink-0 place-items-center rounded-md bg-brand-600/10 text-brand-600" aria-label={tm('hasFeedback')}><MessageCircle className="h-3 w-3" strokeWidth={2.6} aria-hidden /></span>}
        </span>
      </span>
      <span className="w-[42px] shrink-0 text-center"><RowMark status={s} noData={w.noData} unsure={unsure} /></span>
      {isToday && w.steps && w.steps.length > 0 && (
        <span
          className="mt-1.5 grid basis-full gap-1 ps-[42px]"
          style={{ gridTemplateColumns: w.steps.map((st) => (st.kind === 'main' ? '1.5fr' : '1fr')).join(' ') }}
        >
          {w.steps.map((st, i) => (
            <span
              key={i}
              className={cn(
                'flex flex-col items-center rounded-[9px] px-1 py-1 text-center text-xs leading-tight',
                st.kind === 'main' ? 'bg-brand-600 text-white' : 'bg-card text-ink-700',
              )}
            >
              <span className="line-clamp-2">{st.label}</span>
              {st.pace != null && <b className="text-sm font-black"><bdi dir="ltr">{fmtPace(st.pace)}</bdi></b>}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

/** A run with no workout: its own page (map, laps), as from the week board. */
function UnplannedRow({ u }: { u: HomeUnplanned }) {
  const tm = useTranslations('academyMyView');
  const tw = useTranslations('trainee.week');
  const tb = useTranslations('workoutBook');
  return (
    <Link href={`/dashboard/activities/${u.activityId}`} className="flex min-h-[47px] w-full items-center gap-x-2.5 border-b border-page/60 px-3 text-start last:border-0 active:bg-page/30">
      <span className="w-8 shrink-0 text-center leading-[1.05]">
        <b className="block text-sm font-black text-ink-700">{tb(`dayShort.${WEEKDAY_KEYS[new Date(`${u.date}T12:00:00Z`).getUTCDay()]}`)}</b>
        <span className="text-xs text-ink-400"><bdi dir="ltr">{dm(u.date)}</bdi></span>
      </span>
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[14.5px] font-extrabold text-ink-700">{tw('unplanned')}</b>
        {u.distanceM ? <span className="mt-px block text-xs text-ink-400">{tm.rich('km', { km: fmtKm(u.distanceM), bdi })}</span> : null}
      </span>
      <ChevronLeft className="h-4 w-4 shrink-0 text-ink-400" aria-hidden />
    </Link>
  );
}

/** The mark at the end of a row — a ring for what was run, ✕ for what was missed, an empty circle for what is to come. */
function RowMark({ status, noData, unsure = false }: { status: HomeWorkout['status']; noData?: true; unsure?: boolean }) {
  const tm = useTranslations('academyMyView');
  const tw = useTranslations('trainee.week');
  if (status.kind === 'missed') {
    return (
      <span className="mx-auto grid h-7 w-7 place-items-center rounded-full bg-accent-red/10 text-13 font-black text-accent-red" aria-label={tm('missed')}>✕</span>
    );
  }
  if (status.kind === 'upcoming') {
    return <span className="mx-auto block h-7 w-7 rounded-full border-2 border-ink-300" aria-label={unsure ? tm('notKnown') : noData ? tw('excuse.noData') : tm('upcoming')} />;
  }
  const partial = status.kind === 'partial';
  const donePct = partial ? status.rangePct ?? status.pct : null;
  const pct = donePct ?? (status.kind === 'done' ? status.score : null) ?? 100;
  const label = partial ? `${donePct}%` : status.score != null ? String(status.score) : '✓';
  return (
    <span className="relative mx-auto block h-[38px] w-[38px]" aria-label={partial ? tm('donePct', { pct: donePct ?? 0 }) : status.score != null ? tm('accuracy', { score: status.score }) : tm('done')}>
      <svg viewBox="0 0 36 36" className="h-[38px] w-[38px] -rotate-90">
        <circle cx={18} cy={18} r={15} fill="none" stroke={partial ? '#FDEBDD' : '#E3F5EA'} strokeWidth={4} />
        <circle
          cx={18} cy={18} r={15} fill="none"
          stroke={partial ? '#E8893A' : '#1FA55B'}
          strokeWidth={4}
          strokeLinecap="round"
          strokeDasharray={`${(Math.max(0, Math.min(100, pct)) / 100) * RING_C} ${RING_C}`}
        />
      </svg>
      <b className="absolute inset-0 grid place-items-center text-2xs font-black text-ink-700">{label}</b>
    </span>
  );
}
