'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import {
  Activity, CalendarPlus, CheckCircle2, ClipboardList, Eye, MessageCircle, MessagesSquare, Minus, Phone, Route, Timer, TrendingUp, Trophy,
  UserMinus, Watch, XCircle, CalendarDays,
} from 'lucide-react';
import { cn, israelToday } from '@/lib/utils';
import { useFeature } from '@/lib/features/use-feature';
import { SizedImg } from '@/components/SizedImg';
import { formatPace } from '@/lib/garmin/pace';
import { apiHeaders, useApi } from '@/lib/api';
import { eachWorkout } from '@/lib/academy/both-workouts';
import { waPhone } from '@/lib/academy/manage';
import type { TraineeHome } from '@/lib/academy/trainee-home';
import { Sheet, InsetSection, InsetRow, ConfirmSheet, PartialNote, Spinner, SaveFailed } from '@/components/ui';
import { teammateHref } from '@/lib/athletes/profile-link';
import { startViewingAs } from '@/lib/view-as-person';
import { CoachPairing } from './CoachPairing';
import { QuietLineText } from './QuietLineText';
import { quietLine } from '@/lib/academy/quiet-line';
import { AthleteProgress } from '@/components/profile/AthleteProgress';
import { memberCoachNames } from '@/lib/academy/members';
import { bidiNames } from '@/lib/academy/coach-picker';

/** "Yoav, Dana ו־Guy" — who is in the trainee's one shared conversation. */
function threadPeople(m: AcademyMember): string {
  const first = (n: string) => n.trim().split(/\s+/)[0] || '';
  // RLM first: the row's dir="auto" would otherwise take the Latin name as LTR
  // and glue "ו־" to the wrong side.
  return bidiNames([first(m.name), ...memberCoachNames(m).filter(Boolean).map(first)]);
}
import {
  ATTENTION_ORDER, ATTENTION_STYLE, fmtRate, initialsOf, rateColor,
  type AcademyBand, type AcademyCoachSummary, type AcademyMember,
} from './types';

// One member, everything the coach needs about them, reachable from any list
// that shows them. The roster used to be a dead end: a name, a group chip, and a
// one-tap unconfirmed "remove" — so the answer to "how is Dana actually doing?"
// lived in a different tab, keyed by nothing but her name appearing in both.
//
// The week breakdown is fetched lazily on open rather than folded into
// /api/academy/members: it's per-workout detail for one athlete, and loading it
// for every member up front would multiply the directory's payload by the number
// of sessions in a training week to show something only one member's sheet ever
// displays.
//
// Copy lives in messages/{he,en}.json under `memberSheet` (i18n sweep 7); the shared
// academy words stay under `academy`.

interface WorkoutRow {
  date: string;
  name: string;
  completed: boolean;
  distance: { status: string; plannedMin: number; plannedMax: number; actual: number | null };
  // `estimated` — the plan set no time, so `planned` is the engine's own guess
  // and must not be shown as a target. See lib/academy/adherence.ts.
  duration: { status: string; planned: number; actual: number | null; estimated?: boolean };
  pace: { status: string; plannedMin: number | null; plannedMax: number | null; actual: number | null };
  score: number;
  /** A run of the day may have been this one: neither done nor missed. */
  notJudged?: true;
  actual?: { id: string } | null;
}
/** A run of the week that no workout took (`week.unmatched` of the same answer). */
interface LooseRun { id: string; date: string; distance: number; duration: number; movingDuration?: number | null; averagePace?: number | null }

const unsure = (w: WorkoutRow) => !!w.notJudged && w.date <= israelToday();

const CONTACT = 'flex min-h-[44px] items-center gap-1.5 rounded-xl bg-card px-3.5 text-sm font-extrabold text-ink-700';

export function MemberSheet({
  member,
  weekStart,
  onOpenChange,
  onRemove,
  removing,
  removeFailed,
  coaches,
  bands,
  canAssign,
  onChanged,
  onChangeCoach,
  onOpenThread,
  onOpenPlan,
  onOpenTests,
  onWriteWorkout,
  canViewAs,
}: {
  member: AcademyMember | null;
  weekStart: string;
  onOpenChange: (open: boolean) => void;
  /** Omitted for a viewer who may not edit the roster (a coach previewing, say). */
  onRemove?: (athleteId: string) => void;
  removing?: boolean;
  /** The removal was not saved: said under its row. */
  removeFailed?: string | null;
  /** The academy's coach roster. Empty for a coach, who can't reassign anyone. */
  coaches?: AcademyCoachSummary[];
  /** The academy's goal bands. Sent to coaches too — they read them, managers set them. */
  bands?: AcademyBand[];
  /** Manager-only: may change who coaches this trainee, and which band they're in. */
  canAssign?: boolean;
  /** Revalidate the academy payload after a pairing or pace edit. */
  onChanged?: () => void | Promise<void>;
  /** Manager: open the change-coach sheet (load per coach, "tell them both"). */
  onChangeCoach?: (member: AcademyMember) => void;
  /** Jumps out of the sheet: the conversation, this week's plan, the tests tab. */
  onOpenThread?: (athleteId: string) => void;
  onOpenPlan?: (athleteId: string) => void;
  onOpenTests?: (athleteId: string) => void;
  /** The trainee's week board, to write a day (WeekBoard → DayPlanner). */
  onWriteWorkout?: (athleteId: string) => void;
  /** Admins only: "view as they see it" — the whole app, read-only (lib/view-as-person). */
  canViewAs?: boolean;
}) {
  const t = useTranslations('academy');
  const tm = useTranslations('memberSheet');
  const tc = useTranslations('academyCompliance');
  const locale = useLocale();
  const [workouts, setWorkouts] = useState<WorkoutRow[] | null>(null);
  const [runs, setRuns] = useState<LooseRun[]>([]);
  const [loadingWeek, setLoadingWeek] = useState(false);
  /** Not read is not "nothing planned". */
  const [weekUnread, setWeekUnread] = useState(false);
  const [weekAttempt, setWeekAttempt] = useState(0);
  const tWeek = useTranslations('trainee.week');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const quietOn = useFeature('web_quiet_line');

  const athleteId = member?.athleteId ?? null;
  // The phone, from the answer the trainee's own page (TraineeHeader) already gives this viewer: the route adds it for that
  // trainee's coaches and the academy manager only. The last person's answer stays on hand while the next one loads, so the
  // number is taken only when it is this person's.
  const th = useTranslations('traineeHeader');
  const { data: home } = useApi<TraineeHome>(athleteId ? `/api/academy/me?athleteId=${encodeURIComponent(athleteId)}` : null);
  const phone = (home?.isMember && home.athlete?.athleteId === athleteId && home.athlete?.phone) || null;
  const wa = waPhone(phone);
  const [lastTest, setLastTest] = useState<{ date: string; paceSec: number | null } | null>(null);

  // The latest counted test, for the "tests" jump's caption. Only when the jump is
  // shown; a failed read just leaves the caption off.
  useEffect(() => {
    setLastTest(null);
    if (!athleteId || !onOpenTests) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/academy/tests?athleteId=${encodeURIComponent(athleteId)}`, { headers: await apiHeaders() });
        if (!res.ok) return;
        const data = await res.json();
        const points = (data?.trend?.points ?? []) as Array<{ date: string; paceSec: number | null }>;
        const last = points[points.length - 1];
        if (!cancelled && last) setLastTest({ date: last.date, paceSec: last.paceSec });
      } catch { /* caption only */ }
    })();
    return () => { cancelled = true; };
  }, [athleteId, onOpenTests]);

  useEffect(() => {
    if (!athleteId) { setWorkouts(null); return; }
    let cancelled = false;
    setWorkouts(null);
    setRuns([]);
    setWeekUnread(false);
    setLoadingWeek(true);
    (async () => {
      try {
        const res = await fetch(
          `/api/academy/adherence?athleteId=${encodeURIComponent(athleteId)}&weekStart=${weekStart}`,
          { headers: await apiHeaders() },
        );
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json();
        if (cancelled) return;
        const week = data.athletes?.[0]?.week;
        // The day's other workouts are rows too, and what was run in one is not "not planned".
        const others = (week?.sameDay ?? []) as WorkoutRow[];
        const theirs = new Set(others.flatMap((o) => (o.actual ? [String(o.actual.id)] : [])));
        setWorkouts(eachWorkout((week?.workouts ?? []) as WorkoutRow[], others));
        setRuns(((week?.unmatched ?? []) as LooseRun[]).filter((r) => !theirs.has(String(r.id))).sort((a, b) => a.date.localeCompare(b.date)));
      } catch {
        if (!cancelled) setWeekUnread(true);
      } finally {
        if (!cancelled) setLoadingWeek(false);
      }
    })();
    return () => { cancelled = true; };
  }, [athleteId, weekStart, weekAttempt]);

  if (!member) {
    return <Sheet open={false} onOpenChange={onOpenChange}><span /></Sheet>;
  }

  const km = (meters: number | null) => (meters == null ? '—' : `${(meters / 1000).toFixed(1)}`);
  const mins = (sec: number | null) => (sec == null ? '—' : String(Math.round(sec / 60)));
  const dayName = (date: string) =>
    new Date(`${date}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' });

  // The sentence about whoever did not run. Where it leaves the plan out (injured, a break, nothing connected), the line above does too.
  const quiet = quietOn && (member.weekRuns === 0 || (member.daysSinceActivity ?? 0) >= 5) ? quietLine(member, israelToday()) : null;
  // The sentence leaves the plan out: no plan figure anywhere on the sheet's summary.
  const planSilent = !!quiet && !quiet.plan;

  const lastSeen = member.daysSinceActivity === null
    ? (member.totalsUnknown ? '—' : t('never'))
    : member.daysSinceActivity === 0
      ? t('today')
      : t('daysAgo', { days: member.daysSinceActivity });

  return (
    <>
      <Sheet open={!!member} onOpenChange={onOpenChange} className="bg-page" title={<span className="sr-only">{member.name}</span>}>
        <div dir="auto">
          {/* Who: since when, and this week in one line — the two things every
              conversation about a trainee starts from. */}
          <div className="flex items-center gap-3 pb-4">
            {member.avatarUrl ? (
              <SizedImg src={member.avatarUrl} px={48} alt="" className="w-12 h-12 rounded-full object-cover shrink-0" />
            ) : (
              <div className="w-12 h-12 rounded-full bg-brand-600/15 flex items-center justify-center text-[15px] font-extrabold text-brand-600 shrink-0">
                {initialsOf(member.name)}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <div className="text-[19px] font-black text-ink-700 truncate" dir="auto">{member.name}</div>
              <div className="text-[12.5px] text-ink-400 truncate">
                {member.academyJoinedOn && <>{tm.rich('since', { date: shortDate(member.academyJoinedOn), ltr })} · </>}
                {member.plannedCount > 0 && !planSilent && <>{tm.rich('thisWeek', { done: member.completedCount, planned: member.plannedCount, ltr })} · </>}
                <bdi dir="ltr">{member.weekKm.toFixed(1)}</bdi> {t('kmUnit')}
              </div>
              {/* The sentence of the row that was tapped. */}
              {quiet && (
                <div className="mt-0.5 text-[12.5px] font-semibold text-ink-700"><QuietLineText member={member} today={israelToday()} /></div>
              )}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {member.groupName && (
                  <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-purple-500/15 text-purple-800 border border-purple-500/20">
                    {member.groupName}
                  </span>
                )}
                <span className={cn(
                  'text-xs font-bold px-2 py-0.5 rounded-md border flex items-center gap-1',
                  member.hasWatch
                    ? 'bg-accent-600/15 text-accent-900 border-accent-600/20'
                    : 'bg-accent-red/15 text-accent-red-ink border-accent-red/20',
                )}>
                  <Watch className="h-3 w-3" />
                  {member.hasWatch ? (member.hasGarmin ? 'Garmin' : 'Strava') : t('noGarmin')}
                </span>
              </div>
            </div>
          </div>

          {/* The three things a coach or the manager does next (academy-dash.html). */}
          {(onOpenThread || onWriteWorkout || phone) && (
            <div className="-mt-1 flex flex-wrap gap-2 pb-3">
              {onOpenThread && (
                <button type="button" onClick={() => onOpenThread(member.athleteId)}
                  className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#7C3AED] px-3.5 text-sm font-extrabold text-white">
                  <MessagesSquare className="h-4 w-4" /> {tm('chat')}
                </button>
              )}
              {onWriteWorkout && (
                <button type="button" onClick={() => onWriteWorkout(member.athleteId)}
                  className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#F1EAFE] px-3.5 text-sm font-extrabold text-[#7C3AED]">
                  <CalendarPlus className="h-4 w-4" /> {tm('writeWorkout')}
                </button>
              )}
              {wa && (
                <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className={CONTACT}>
                  <MessageCircle className="h-4 w-4" aria-hidden /> {th('whatsapp')}
                </a>
              )}
              {phone && (
                <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} className={CONTACT}>
                  <Phone className="h-4 w-4" aria-hidden /> {th('call')}
                </a>
              )}
              {memberCoachNames(member).filter(Boolean).length > 0 && (
                <span className="flex min-h-[44px] items-center rounded-xl bg-card px-3 text-[13px] font-bold text-ink-500">
                  {tm('coachLabel')} <span className="ms-1 font-extrabold text-[#16A34A]" dir="auto">{memberCoachNames(member).filter(Boolean).map((n) => n.split(' ')[0]).join(' · ')}</span>
                </span>
              )}
            </div>
          )}

          {/* The runner's own progress, in the academy's purple: the week and ten weeks, then
              "מה צפוי", the records, the improvement and the last runs — each the club runner's
              card over the same API (components/profile/AthleteProgress.tsx). */}
          <div className="pb-4">
            <AthleteProgress
              athleteId={member.athleteId}
              viewer="staff"
              athleteName={member.name.split(' ')[0] || member.name}
              accent="academy"
              academyLane
              compact
              afterWeek={(member.hasPersonalPlan === false || member.hasTest === false) && (
                <InsetSection header={tm('whatsAhead')}>
                  {member.hasPersonalPlan === false && (
                    <InsetRow icon={CalendarPlus} iconBg="bg-[#7C3AED]" label={tm('noPlan')}
                      sublabel={member.groupId ? tm('noPlanClub') : tm('noPlanNone')}
                      onClick={onWriteWorkout ? () => onWriteWorkout(member.athleteId) : undefined} />
                  )}
                  {member.hasTest === false && (
                    <InsetRow icon={Timer} iconBg="bg-band-3" label={tm('noTest')}
                      sublabel={tm('noTestHint')}
                      onClick={onOpenTests ? () => onOpenTests(member.athleteId) : undefined} />
                  )}
                </InsetSection>
              )}
            />
          </div>

          {/* Attention badges — the same codes the lists show, repeated here so the
              sheet explains why the member was surfaced in the first place. */}
          {member.attention.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pb-4">
              {ATTENTION_ORDER.filter((r) => member.attention.includes(r)).map((r) => (
                <span key={r} className={cn('text-xs font-semibold px-2 py-1 rounded-md border', ATTENTION_STYLE[r])}>
                  {t(`reason_${r}`)}
                </span>
              ))}
            </div>
          )}

          {/* Who is responsible for this trainee, what they're training for, and
              the paces they run. First, above the week's numbers: in a 1:1 academy
              an unpaired or unpaced trainee makes every figure below it
              meaningless — nobody wrote the plan those percentages are measured
              against. */}
          {onChanged && (
            <CoachPairing
              member={member}
              coaches={coaches ?? []}
              bands={bands ?? []}
              canAssign={!!canAssign}
              onChanged={onChanged}
              onChangeCoach={onChangeCoach ? () => onChangeCoach(member) : undefined}
            />
          )}

          {/* Out of the sheet, straight to where the work on this trainee happens. */}
          {(onOpenThread || onOpenPlan || onOpenTests || canViewAs) && (
            <InsetSection header={tm('jumpTo')}>
              {onOpenThread && (
                <InsetRow
                  icon={MessagesSquare}
                  iconBg="bg-brand-600"
                  label={tm('thread')}
                  // One shared conversation: the trainee and every coach of theirs.
                  sublabel={threadPeople(member)}
                  onClick={() => onOpenThread(member.athleteId)}
                />
              )}
              {onOpenPlan && (
                <InsetRow icon={CalendarPlus} iconBg="bg-band-2" label={tm('weekPlan')} onClick={() => onOpenPlan(member.athleteId)} />
              )}
              {onOpenTests && (
                <InsetRow
                  icon={TrendingUp}
                  iconBg="bg-accent-600"
                  label={tm('tests')}
                  sublabel={lastTest
                    ? tm('lastTest', { when: `${lastTest.paceSec ? `${formatPace(lastTest.paceSec)} · ` : ''}${shortDate(lastTest.date)}` })
                    : undefined}
                  onClick={() => onOpenTests(member.athleteId)}
                />
              )}
              {canViewAs && (
                <InsetRow
                  icon={Eye}
                  iconBg="bg-ink-500"
                  label={tm('viewAs')}
                  onClick={() => startViewingAs({
                    id: member.athleteId, name: member.name, tag: 'trainee',
                    email: member.email || null, groupId: member.groupId, avatarUrl: member.avatarUrl,
                  }, '/dashboard/academy')}
                />
              )}
            </InsetSection>
          )}

          {/* This week's numbers */}
          <div className="grid grid-cols-3 gap-2 pb-4">
            <StatTile
              icon={ClipboardList}
              value={member.plannedCount > 0 && !planSilent ? `${member.completedCount}/${member.plannedCount}` : '—'}
              label={t('plannedVsDone')}
            />
            <StatTile
              icon={Trophy}
              value={fmtRate(planSilent ? null : member.completionRate)}
              label={t('adherence')}
              valueClass={rateColor(planSilent ? null : member.completionRate)}
            />
            <StatTile icon={Route} value={member.weekKm.toFixed(1)} label={t('weekKmShort')} />
          </div>

          <InsetSection header={t('memberFacts')}>
            <InsetRow icon={Activity} iconBg="bg-brand-600" label={t('weekRuns')} value={String(member.weekRuns)} />
            <InsetRow icon={Timer} iconBg="bg-band-2" label={t('weekTime')} value={t('minutesValue', { min: member.weekDurationMin })} />
            <InsetRow icon={Route} iconBg="bg-accent-600" label={t('allTimeKm')} value={member.totalsUnknown ? '—' : member.totalKm.toFixed(1)} />
            <InsetRow icon={Activity} iconBg="bg-violet-600" label={t('allTimeRuns')} value={member.totalsUnknown ? '—' : String(member.totalRuns)} />
            <InsetRow icon={Watch} iconBg="bg-band-3" label={t('lastActivity')} value={lastSeen} />
          </InsetSection>

          {/* Per-workout planned-vs-actual for the selected week */}
          <p className="px-4 mb-1.5 text-xs font-bold uppercase tracking-wider text-ink-400">
            {t('weekBreakdown')}
          </p>
          <div className="rounded-card bg-card/80 border border-page/50 overflow-hidden divide-y divide-page/50 mb-5">
            {loadingWeek ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-ink-400">
                <Spinner size={16} /> {t('loading')}
              </div>
            ) : weekUnread ? (
              <PartialNote text={tWeek('error')} onRetry={() => setWeekAttempt((n) => n + 1)} />
            ) : !workouts || workouts.length === 0 ? (
              <p className="px-4 py-5 text-center text-xs text-ink-400">{t('noPlannedWorkouts')}</p>
            ) : (
              workouts.map((w, i) => (
                <div key={i} className="flex items-start gap-3 px-4 py-3">
                  <div className="w-9 shrink-0 text-center">
                    <div className="text-xs text-ink-400 font-semibold">{dayName(w.date)}</div>
                    {w.completed
                      ? <CheckCircle2 className="h-4 w-4 text-accent-600 mx-auto mt-1" />
                      : unsure(w) ? <Minus className="h-4 w-4 text-ink-400 mx-auto mt-1" />
                        : <XCircle className="h-4 w-4 text-ink-400 mx-auto mt-1" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-ink-700 truncate">{w.name}</div>
                    {w.completed ? (
                      <div className="mt-0.5 text-xs text-ink-400 tabular-nums">
                        {/* <bdi>: "8.2 / 10" with spaces swaps the two numbers in RTL. */}
                        <bdi dir="ltr">{km(w.distance.actual)} / {km(w.distance.plannedMin)}</bdi> {t('kmUnit')}
                        {' · '}
                        <bdi dir="ltr">{mins(w.duration.actual)}{!w.duration.estimated && ` / ${mins(w.duration.planned)}`}</bdi> {t('minUnit')}
                        {w.pace.actual != null && ` · ${formatPace(w.pace.actual)}`}
                      </div>
                    ) : (
                      <div className="mt-0.5 text-xs text-ink-400">{unsure(w) ? tc('notKnown') : t('notCompleted')}</div>
                    )}
                  </div>
                </div>
              ))
            )}
            {!loadingWeek && !weekUnread && runs.map((r) => (
              <Link key={r.id} href={`/dashboard/activities/${r.id}`} className="flex min-h-[44px] items-start gap-3 px-4 py-3">
                <div className="w-9 shrink-0 text-center">
                  <div className="text-xs text-ink-400 font-semibold">{dayName(r.date)}</div>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-ink-700 truncate">{tWeek('unplanned')}</div>
                  <div className="mt-0.5 text-xs text-ink-400 tabular-nums">
                    {r.distance > 0 && <><bdi dir="ltr">{km(r.distance)}</bdi> {t('kmUnit')}{' · '}</>}
                    <bdi dir="ltr">{mins(r.movingDuration ?? r.duration)}</bdi> {t('minUnit')}
                    {!!r.averagePace && ` · ${formatPace(r.averagePace)}`}
                  </div>
                </div>
              </Link>
            ))}
          </div>

          <InsetSection>
            {/* The week (book v3): compliance, totals, and the planner one tap on. */}
            <InsetRow
              icon={CalendarDays}
              iconBg="bg-brand-600"
              label={t('openWeek')}
              href={`/dashboard/academy/week?athleteId=${encodeURIComponent(member.athleteId)}`}
            />
            <InsetRow
              icon={Activity}
              iconBg="bg-ink-300"
              label={t('openProfile')}
              href={teammateHref(member.athleteId) ?? undefined}
            />
          </InsetSection>
          {onRemove && (
            <InsetSection header={tm('leave')}>
              <InsetRow
                icon={UserMinus}
                iconBg="bg-accent-red"
                label={removing ? t('removing') : tm('remove')}
                sublabel={tm('removeHint')}
                sublabelClamp
                danger
                meta={removeFailed ? <SaveFailed text={removeFailed} /> : undefined}
                onClick={removing ? undefined : () => setConfirmRemove(true)}
              />
            </InsetSection>
          )}
        </div>
      </Sheet>

      {/* Removing a member from the academy drops their individual plans and pace
          targets, so it gets a confirmation — the old roster fired it straight
          from a bare icon button. */}
      <ConfirmSheet
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t('removeConfirmTitle', { name: member.name })}
        description={tm('removeConfirm')}
        confirmLabel={t('removeFromAcademy')}
        cancelLabel={t('cancel')}
        onConfirm={() => onRemove?.(member.athleteId)}
      />
    </>
  );
}

/** A number kept left-to-right inside the Hebrew line (`<ltr>` in the messages). */
const ltr = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

/** '12.8' — day and month, the way the club writes a date. */
function shortDate(date: string): string {
  const [, m, d] = date.slice(0, 10).split('-').map(Number);
  return m && d ? `${d}.${m}` : date;
}

function StatTile({
  icon: Icon, value, label, valueClass,
}: {
  icon: React.ComponentType<{ className?: string }>;
  value: string;
  label: string;
  valueClass?: string;
}) {
  return (
    <div className="rounded-xl bg-card/60 border border-page/60 px-3 py-2.5 text-center">
      <Icon className="h-3.5 w-3.5 text-ink-400 mx-auto" />
      <div className={cn('mt-1 text-lg font-bold tabular-nums leading-none', valueClass || 'text-ink-700')}>{value}</div>
      <div className="mt-1 text-xs text-ink-400 leading-tight">{label}</div>
    </div>
  );
}
