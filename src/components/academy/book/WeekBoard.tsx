'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { sentDay } from '@/lib/watch/day-status';
import { EmptyPlanCoach } from '@/components/academy/EmptyPlanCoach';
import { Check, ChevronLeft, ChevronRight, Copy } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { gotNoAnswer } from '@/lib/no-answer';
import { LoadError, PartialNote } from '@/components/ui';
import { addDaysToDateStr, cn, planWeekStartOf } from '@/lib/utils';
import { COMPLIANCE_HEX, meterFraction } from '@/lib/academy/compliance';
import { absoluteToLibrary, fromLibrarySteps, mainStepIndex, profileBar, type BookStep } from '@/lib/academy/book-steps';
import { paceOff, type WeekBoard as WeekBoardData, type WeekBoardUnplanned, type WeekBoardWorkout } from '@/lib/academy/week-board';
import { N, ProfileBar, RICH, TrendMark, clockText, hoursText, kmText } from './ui';
import { boardOfAll } from '@/lib/academy/both-workouts';
import { plannerUrl } from '@/lib/web-admin/one-planner';
import { PlannerClosed } from '@/components/web-admin/PlannerClosed';
import { useOnePlanner } from '@/components/web-admin/use-one-planner';
import { DayPlanner } from './DayPlanner';
import { TraineeWorkout } from './TraineeWorkout';
import { CopyWeekFlow } from '../tools/CopyWeekFlow';
import { useTraineeV2 } from '@/lib/trainee/v2';
import type { BoardView } from '@/lib/academy/deep-links';
import { BoardViewSwitch, WeekRestRow, WeekRowV2, WeekTilesV2, WeekUnplannedRow, ComplianceLegend } from '@/components/trainee/WeekRows';
import { TOP_BAR } from '@/components/trainee/ui';
import { Hotspot } from '@/components/tour/Hotspot';
import { HOTSPOTS } from '@/lib/tour/hotspots';

// ── השבוע (mockup phone 4) — the same screen for the trainee and the coach ───────────────
//
// TrainingPeaks' two good ideas, in the club's week (Sunday first): a colour strip down the
// side of every session that says how it went before a number is read (lib/academy/
// compliance.ts — green within ±20%, yellow ▲▼ a bit off, orange far off, red missed, grey
// not yet), and the week summed at the top, planned against done.
//
// One line per session says what happened (`▼ 8.4 מ־10 ק״מ`), and the next session draws
// its profile, because "what am I running next" is the question this screen is opened to
// answer. Tapping any session opens it (phone 5); the coach gets the same screen with the
// planner one tap further, and the days with nothing on them as `+` chips.
//
// Under the trainee experience v2 (lib/trainee/v2.ts) it is the trainee's "לוח", screen 2
// of trainee-experience-v2: four tiles (ק״מ, אימונים, זמן, ⚡), a row per day from Sunday
// down (a thin one for a rest day), the ⚡ of every session, and under each run only the
// marks that are true (🙂 feel, 💬 comments, 🏅 a record). With `onView`, a week | month
// switch sits under the title. The rows themselves are trainee/WeekRows.tsx.

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/** Two workouts of one day may have one name. */
const rowKey = (w: WeekBoardWorkout) => `${w.date}-${w.name}${w.workoutKey ? `-${w.workoutKey}` : ''}`;

/** `2026-10-11` → `11.10` */
function dm(date: string): string {
  const [, m, d] = date.split('-');
  return `${Number(d)}.${Number(m)}`;
}

/**
 * A planned workout's own steps, as the book model: restated against the threshold they were
 * written for (`referenceSec`), then drawn at the trainee's.
 */
export function workoutModel(w: Pick<WeekBoardWorkout, 'steps'>, referenceSec: number): BookStep[] | null {
  if (!w.steps?.length) return null;
  return fromLibrarySteps(absoluteToLibrary(w.steps, referenceSec).steps);
}

export function WeekBoard({ athleteId, initialWeek, openDate, onView, onClosed, topBar = false, traineeV2 = false }: {
  athleteId: string;
  initialWeek?: string | null;
  /** `?open=<date>`: that day's workout opens as soon as the week has loaded. */
  openDate?: string | null;
  /** The trainee's board: draws the week | month switch, and is told when it is tapped. */
  onView?: (view: BoardView) => void;
  /** The opened workout was closed (the board clears `?open=`). */
  onClosed?: () => void;
  /**
   * The shell's phone header is folded away (the trainee's own board, as mockup 2 draws it):
   * the week's title row is the top bar, under the status bar.
   */
  topBar?: boolean;
  /** The trainee's own board (TraineeBoard): v2 without the switch, for an academy-only trainee. A coach's page never passes it. */
  traineeV2?: boolean;
}) {
  const t = useTranslations('workoutBook');
  const tw = useTranslations('trainee.week');
  const format = useFormatter();
  const v2 = useTraineeV2() || traineeV2;
  const [week, setWeek] = useState<string | null>(initialWeek ?? null);
  const { data: read, error, mutate } = useApi<WeekBoardData>(
    `/api/academy/week-board?athleteId=${encodeURIComponent(athleteId)}${week ? `&weekStart=${week}` : ''}`,
    { keepPreviousData: true },
  );
  const data = useMemo(() => read && boardOfAll(read), [read]);
  const [open, setOpen] = useState<WeekBoardWorkout | null>(null);
  const [planning, setPlanningDay] = useState<string | null>(null);
  const one = useOnePlanner();
  const router = useRouter();
  /** Writing a day of theirs: in the one planner, on their week. */
  const setPlanning = (day: string | null) => {
    if (day && one.on && one.wide) router.push(plannerUrl({ athleteId }, planWeekStartOf(day))); else setPlanningDay(day);
  };
  const [copying, setCopying] = useState(false);
  const [fromGroup, setFromGroup] = useState(false);
  const tt = useTranslations('academyTools.copy');
  const tg = useTranslations('weekBoard');

  const next = useMemo(() => data?.workouts.find(w => w.date >= data.today && w.compliance.color === 'grey' && !w.excuse && !w.notJudged) ?? null, [data]);

  // A deep link to one day: opened once, when its week arrives.
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => {
    // Cleared (the workout was closed): the same day may be linked again.
    if (!openDate) { if (opened) setOpened(null); return; }
    if (opened === openDate || !data || data.weekStart > openDate || data.weekEnd < openDate) return;
    const w = data.workouts.find(x => x.date === openDate);
    setOpened(openDate);
    if (w) setOpen(w);
    // A day with only an unplanned run opens that run's own page (issue 25).
    else {
      const u = data.unplanned?.find(x => x.date === openDate);
      if (u) window.location.assign(`/dashboard/activities/${u.activityId}`);
    }
  }, [openDate, opened, data]);
  const close = () => {
    setOpen(null);
    onClosed?.();
  };

  if (!data) {
    // 403 is "not your trainee", not a glitch to retry (academy E2E sweep).
    const forbidden = (error as { status?: number } | undefined)?.status === 403;
    if (error && !forbidden) return <LoadError onRetry={() => { void mutate(); }} />;
    return <p className="py-10 text-center text-sm text-ink-400">{forbidden ? t('error.notYours') : t('loading')}</p>;
  }

  const weekStart = data.weekStart;
  const T = data.thresholdSec;
  const days = Array.from({ length: 7 }, (_, i) => addDaysToDateStr(weekStart, i));
  const emptyDays = days.filter(d => !data.workouts.some(w => w.date === d) && d >= data.today);
  const { totals } = data;
  const firstName = data.athlete.name.trim().split(' ')[0];
  const isNext = (w: WeekBoardWorkout) => next?.date === w.date && next.workoutKey === w.workoutKey;
  const runs = data.unplanned ?? [];
  const unreadMarks = [
    ...(data.marksMissing ? ['feel' as const] : []),
    ...(data.otherMarksMissing ? data.otherMarksParts ?? ['reviews' as const, 'records' as const] : []),
  ];

  return (
    <div className="space-y-2.5" dir="rtl">
      <div className={cn('flex items-center justify-between', topBar && TOP_BAR)}>
        <button type="button" onClick={() => setWeek(addDaysToDateStr(weekStart, -7))} aria-label={t('prevWeek')}
          className="grid h-11 w-11 place-items-center rounded-full text-brand-600">
          <ChevronRight className="h-6 w-6" />
        </button>
        <h2 className="text-[17px] font-extrabold text-ink-900">
          {v2
            ? tw.rich(weekStart <= data.today && data.today <= data.weekEnd ? 'weekOf' : 'otherWeek', {
              m: (c) => <N>{c}</N>, range: `${dm(weekStart).split('.')[0]}–${dm(data.weekEnd)}`,
            })
            : <>{t('weekTitle')} · <N>{dm(weekStart).split('.')[0]}–{dm(data.weekEnd)}</N></>}
        </h2>
        <button type="button" onClick={() => setWeek(addDaysToDateStr(weekStart, 7))} aria-label={t('nextWeek')}
          className="grid h-11 w-11 place-items-center rounded-full text-brand-600">
          <ChevronLeft className="h-6 w-6" />
        </button>
      </div>

      {onView && <BoardViewSwitch view="week" onChange={onView} />}

      {/* An arrow whose week was not read leaves the week before it on screen: said, not silent. */}
      {!!error && !!week && week !== weekStart && <PartialNote text={t('error.load')} onRetry={() => { void mutate(); }} />}

      {v2 ? (
        <>
          <WeekTilesV2 board={data} />
          {unreadMarks.length > 0 && (
            <PartialNote text={tw('marksUnread', { parts: format.list(unreadMarks.map(p => tw(`marksUnreadPart.${p}`))) })} onRetry={() => { void mutate(); }} />
          )}
          {data.fromClub && (
            <p className="px-1 text-13 text-ink-400">{t('fromClubNote', { name: data.athlete.name.split(' ')[0] })}</p>
          )}
          {data.workouts.length === 0 && (
            <div className="rounded-[18px] bg-white px-4 py-5 text-center text-sm text-ink-400">
              {tw('empty')}
              {!data.canPlan && <EmptyPlanCoach className="mt-1.5" />}
            </div>
          )}
          {days.map((d) => {
            const list = data.workouts.filter(w => w.date === d);
            const extra = runs.filter(u => u.date === d).map(u => <WeekUnplannedRow key={u.activityId} u={u} />);
            if (!list.length) {
              if (extra.length) return extra;
              return data.restDays?.some(r => r.date === d) ? <WeekRestRow key={d} date={d} /> : null;
            }
            return [...list.map(w => (
              <WeekRowV2
                key={rowKey(w)}
                w={w}
                board={data}
                isNext={isNext(w)}
                onOpen={() => setOpen(w)}
              />
            )), ...extra];
          })}
          {data.workouts.length > 0 && <ComplianceLegend />}
        </>
      ) : (
        <>
      <div className="grid grid-cols-3 gap-2">
        <Total label={t('total.km')} done={kmText(totals.doneKm * 1000)} planned={kmText(totals.plannedKm * 1000)} fraction={meterFraction(totals.doneKm, totals.plannedKm)} />
        <Total label={t('total.workouts')} done={String(totals.doneCount)} planned={String(totals.plannedCount)} fraction={meterFraction(totals.doneCount, totals.plannedCount)} />
        <Total label={t('total.time')} done={hoursText(totals.doneSec)} planned={hoursText(totals.plannedSec)} fraction={meterFraction(totals.doneSec, totals.plannedSec)} />
      </div>

      {data.fromClub && (
        <p className="px-1 text-13 text-ink-400">{t('fromClubNote', { name: data.athlete.name.split(' ')[0] })}</p>
      )}

      {data.workouts.length === 0 && (
        <div className="rounded-[18px] bg-white px-4 py-5 text-center text-sm text-ink-400">
          {t('weekEmpty')}
          {!data.canPlan && <EmptyPlanCoach className="mt-1.5" />}
        </div>
      )}

      {byDay(data.workouts, runs).map(({ w, u }) => (u ? <WeekUnplannedRow key={u.activityId} u={u} /> : w && (
        <WeekCard
          key={rowKey(w)}
          w={w}
          today={data.today}
          thresholdSec={T}
          referenceSec={data.referenceSec}
          isNext={isNext(w)}
          noWatchWord={data.monitorOnly}
          onOpen={() => setOpen(w)}
        />
      )))}
        </>
      )}

      {/* In place of the pack's week, for a trainee who is in no pack. The app's words. */}
      {data.canPlan && data.groupWeekNotTheirs && !data.monitorOnly && !data.groupDays?.length && (
        <p className="px-1 text-13 text-ink-400">{tg('noGroupWeek', { name: firstName, latin: /^[\u05D0-\u05EA]/.test(firstName) ? 'no' : 'yes' })}</p>
      )}

      {data.canPlan && (data.groupDays?.length ?? 0) > 0 && (
        <GroupWeek
          athleteId={athleteId}
          weekStart={weekStart}
          days={data.groupDays!}
          today={data.today}
          name={data.athlete.name.split(' ')[0]}
          replaces={!data.fromClub && data.workouts.length > 0}
          weekVersion={data.weekVersion}
          onTake={(d) => { setFromGroup(true); setPlanning(d); }}
          onDone={() => void mutate()}
        />
      )}

      {data.canPlan && emptyDays.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-13 font-bold text-ink-400">{t('addOn')}</span>
          {emptyDays.map(d => (
            <button key={d} type="button" onClick={() => setPlanning(d)} data-tour="week-add-day"
              className="h-11 rounded-full bg-white px-4 text-[15px] font-bold text-brand-600 shadow-sm">
              + {t(`dayShort.${WEEKDAY_KEYS[new Date(`${d}T12:00:00Z`).getUTCDay()]}`)}
            </button>
          ))}
        </div>
      )}

      {/* The coach tools: this week, copied forward or to other trainees. Their own plan only. */}
      {data.canPlan && !data.fromClub && data.workouts.length > 0 && (
        <button type="button" onClick={() => setCopying(true)}
          className="flex h-12 w-full items-center justify-center rounded-2xl bg-white text-[15.5px] font-extrabold text-brand-600 shadow-sm">
          {tt('weekButton')}
        </button>
      )}
      {copying && (
        <CopyWeekFlow athleteId={athleteId} weekStart={weekStart} onClose={() => setCopying(false)} onDone={() => void mutate()} />
      )}

      {open && (
        <TraineeWorkout
          workout={open}
          board={data}
          traineeV2={traineeV2}
          onClose={close}
          onChange={data.canPlan ? () => { setPlanning(open.date); setOpen(null); } : undefined}
        />
      )}
      {planning && one.on && (
        <div role="note" className="rounded-[18px] bg-white"><PlannerClosed inApp={one.inApp} /></div>
      )}
      {planning && !one.on && (
        <DayPlanner
          athleteId={athleteId}
          date={planning}
          onClose={() => { setPlanning(null); setFromGroup(false); }}
          onDone={() => void mutate()}
          fromGroup={fromGroup}
        />
      )}
    </div>
  );
}

/** The week's workouts with the runs no workout took: each run after the workouts of its day. No runs: the workouts as they came. */
function byDay(workouts: WeekBoardWorkout[], runs: WeekBoardUnplanned[]): Array<{ date: string; w?: WeekBoardWorkout; u?: WeekBoardUnplanned }> {
  const rows = workouts.map(w => ({ date: w.date, w }));
  if (!runs.length) return rows;
  return [...rows, ...runs.map(u => ({ date: u.date, u }))].sort((a, b) => a.date.localeCompare(b.date));
}

function Total({ label, done, planned, fraction }: { label: string; done: string; planned: string; fraction: number }) {
  return (
    <div className="rounded-2xl bg-white px-3 py-2.5 shadow-[0_1px_2px_rgba(20,22,40,.04),0_8px_22px_rgba(20,22,40,.06)]">
      <small className="block text-xs font-bold text-ink-400">{label}</small>
      <p className="mt-0.5 whitespace-nowrap">
        <N className="text-[19px] font-black text-ink-900">{done}</N>{' '}
        <N className="text-13 text-ink-400">/ {planned}</N>
      </p>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-page">
        <i className="block h-full rounded-full bg-brand-600" style={{ width: `${Math.round(fraction * 100)}%` }} />
      </div>
    </div>
  );
}

function WeekCard({ w, today, thresholdSec, referenceSec, isNext, noWatchWord, onOpen }: {
  w: WeekBoardWorkout;
  today: string;
  thresholdSec: number | null;
  referenceSec: number;
  isNext: boolean;
  /** `monitorOnly`: only the day is said. */
  noWatchWord?: boolean;
  onOpen: () => void;
}) {
  const t = useTranslations('workoutBook');
  const c = w.compliance;
  const dayShort = t(`dayShort.${WEEKDAY_KEYS[w.dayOfWeek]}`);
  const tomorrow = addDaysToDateStr(today, 1);
  const model = useMemo(() => workoutModel(w, referenceSec), [w, referenceSec]);
  const reps = !!model && model[mainStepIndex(model)]?.kind === 'reps';

  let status: React.ReactNode;
  if (c.color === 'green') status = <span className="text-accent-900"><Check className="inline h-4 w-4 align-[-3px]" strokeWidth={3} aria-hidden /> {t('onPlan')}</span>;
  else if (c.color === 'red') status = <span className="font-extrabold text-accent-red-ink">{t('missed')}</span>;
  else if (c.color === 'grey') {
    const when = w.date === today ? t('today') : w.date === tomorrow ? t('tomorrow') : null;
    status = noWatchWord ? when : <>{when && <>{when} · </>}{w.onWatch ? <>{sentDay(w.sentAt) ? t('onWatchShortOn', { date: sentDay(w.sentAt)! }) : t('onWatchShort')} <Check className="inline h-3.5 w-3.5 align-[-2px]" strokeWidth={3} aria-hidden /></> : t('notOnWatch')}</>;
  } else {
    // `offLine` names the end that was missed when the session was written as a range.
    const planned = w.offLine?.planned ?? (c.measure === 'time' ? Math.round((w.plannedSec ?? 0) / 60) : kmText(w.plannedM ?? 0));
    const actual = c.measure === 'time' ? Math.round((w.actualSec ?? 0) / 60) : kmText(w.actualM ?? 0);
    status = (
      <span className={cn('font-extrabold', c.color === 'orange' ? 'text-band-3-ink' : 'text-yellow-800')}>
        {(c.caret === 'up' || c.caret === 'down') && <TrendMark up={c.caret === 'up'} label={t(c.caret === 'up' ? 'mark.over' : 'mark.under')} />} {t.rich(c.measure === 'time' ? 'ofPlannedMin' : 'ofPlannedKm', { ...RICH, actual, planned })}
      </span>
    );
  }

  const done = c.color !== 'grey' && c.color !== 'red';
  const km = done ? w.actualM : w.plannedM;
  const pace = done ? w.actualPace : w.plannedPace;
  const off = done ? paceOff(w) : 0;
  const paceColor = !done ? 'text-ink-900' : off === 0 ? 'text-accent-900' : 'text-band-3-ink';

  return (
    <button type="button" onClick={onOpen} className="flex w-full overflow-hidden rounded-[18px] bg-white text-start shadow-[0_1px_2px_rgba(20,22,40,.04),0_8px_22px_rgba(20,22,40,.06)]">
      <span aria-hidden className="w-[7px] shrink-0" style={{ background: COMPLIANCE_HEX[c.color] }} />
      <span className="min-w-0 flex-1 px-3.5 py-3">
        <span className="flex items-baseline justify-between gap-2">
          <b className="truncate text-[16.5px] font-extrabold text-ink-900">{dayShort} · <bdi>{w.name}</bdi></b>
          <small className="shrink-0 text-13 text-ink-400">{status}</small>
        </span>
        <small className="mt-0.5 block text-13 text-ink-400">
          {km ? <>{t.rich('kmOnly', { ...RICH, km: kmText(km) })}</> : null}
          {pace ? (
            <> · {t.rich(reps ? 'repsAtPace' : 'atPace', {
              ...RICH,
              pace: clockText(pace),
              p: (chunks) => <bdi dir="ltr" className={cn('font-black', paceColor)}>{off !== 0 && <><TrendMark up={off < 0} label={t(off < 0 ? 'mark.faster' : 'mark.slower')} /> </>}{chunks}</bdi>,
            })}</>
          ) : null}
        </small>
        {isNext && model && <ProfileBar segments={profileBar(model, thresholdSec)} height={20} className="mt-2" />}
      </span>
    </button>
  );
}

/**
 * The group's week under the trainee's (Ofer, 2026-10-20): each day's group session as a quiet
 * line with "לקחת את של הקבוצה ולהתאים" (the day planner opens on it, at the trainee's paces),
 * and "שבוע שלם מהקבוצה" — the whole group week written as the trainee's own, re-paced, after
 * which the coach edits single days (copy-week, fromClub).
 */
export function GroupWeek({ athleteId, weekStart, days, today, name, replaces, weekVersion, onTake, onDone }: {
  athleteId: string; weekStart: string; days: Array<{ date: string; name: string }>; today: string; name: string;
  replaces: boolean;
  /** Which week the board shows, for the copy to say what it goes over. */
  weekVersion?: string;
  onTake: (date: string) => void; onDone: () => void;
}) {
  const t = useTranslations('workoutBook');
  const tg = useTranslations('weekBoard');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  /** The week as it was when the coach pressed: the question is about it, whatever is read behind it. */
  const seen = useRef<string | undefined>(undefined);
  const start = () => { seen.current = weekVersion; if (replaces) setConfirm(true); else void copyAll(); };
  const copyAll = async () => {
    setBusy(true); setMsg(null);
    try {
      const headers = await apiHeaders(true);
      const res = await fetch('/api/academy/copy-week', {
        method: 'POST', headers,
        body: JSON.stringify({ fromClub: true, athleteId, weekStart, send: true, weekVersion: seen.current }),
      }).catch(() => null);
      const body = await res?.json().catch(() => null);
      // Written maybe, or not what was seen: the board is read again, and the coach decides on what it shows.
      if (!res || gotNoAnswer(res, body) || body?.code === 'week_changed') {
        setMsg(body?.code === 'week_changed' ? tg('changed') : t('error.noAnswer'));
        setConfirm(false);
        onDone();
        return;
      }
      const r = body?.results?.[0];
      // Refused before anything was written: trying again cannot help until the packs' goals are clear.
      setMsg(res.ok && r && r.status !== 'failed' ? tg('copied', { name })
        : body?.code === 'pace-groups-unclear' ? tg('packsUnclear') : tg('failed'));
      setConfirm(false);
      if (res.ok) onDone();
    } catch {
      setMsg(tg('failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="rounded-[18px] bg-white px-4 py-3 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <b className="text-[15px] text-ink-900">{tg('groupWeek')}</b>
        <Hotspot id="week-from-club" title={HOTSPOTS['week-from-club'].title} body={HOTSPOTS['week-from-club'].body} className="shrink-0">
          <button type="button" disabled={busy} onClick={start}
            className="min-h-[40px] shrink-0 rounded-full bg-violet-100 px-3.5 text-[13px] font-extrabold text-violet-700 disabled:opacity-60">
            <Copy className="me-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />{tg('wholeWeek')}
          </button>
        </Hotspot>
      </div>
      {confirm && (
        <div className="mt-2 rounded-xl bg-band-3/10 px-3 py-2.5 text-[13px] font-bold text-band-3-ink">
          {tg('replaceWarning', { name })}
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={busy} onClick={() => void copyAll()} className="min-h-[40px] rounded-xl bg-brand-600 px-4 text-[13px] font-extrabold text-white">{busy ? '…' : tg('replace')}</button>
            <button type="button" onClick={() => setConfirm(false)} className="min-h-[40px] rounded-xl bg-white px-3 text-[13px] font-extrabold text-ink-700">{tg('cancel')}</button>
          </div>
        </div>
      )}
      {msg && <p className="mt-2 text-[12.5px] font-bold text-ink-500">{msg}</p>}
      <div className="mt-1 divide-y divide-page">
        {days.map((d) => (
          <div key={d.date} className="flex min-h-[52px] items-center gap-3 py-1.5">
            <span className="w-10 shrink-0 text-center text-[13px] font-extrabold text-ink-700">
              {t(`dayShort.${WEEKDAY_KEYS[new Date(`${d.date}T12:00:00Z`).getUTCDay()]}`)}
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] text-ink-400" dir="auto">{d.name}</span>
            {d.date >= today && (
              <button type="button" onClick={() => onTake(d.date)} className="min-h-[44px] shrink-0 text-[12.5px] font-extrabold text-brand-600">
                {tg('takeAndAdjust')}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
