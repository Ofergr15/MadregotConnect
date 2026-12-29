'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ChartColumn, ChevronLeft, ChevronRight, CheckCircle2, XCircle, Minus, ListChecks, ClipboardCheck, Info } from 'lucide-react';
import { cn, israelToday, planWeekStartOf, shiftWeekStart } from '@/lib/utils';
import { BidiText } from '@/components/BidiText';
import { formatPace } from '@/lib/garmin/pace';
import { useApi } from '@/lib/api';
import { Spinner, LoadError, LoadingBlock, EmptyState } from '@/components/ui';
import { ExecutionRing } from '@/components/activity/ExecutionRing';
import { DIRECTION_COLOR, directionKey, directionWords, type ExecutionSummary } from '@/lib/plan-execution/verdict';
import type { EffortReport } from '@/lib/academy/segments';
import { WorkoutFeedbackPanel } from '@/components/academy/WorkoutFeedback';
import { useSegmentReport } from '@/components/academy/useSegmentReport';
import { scoped } from '@/lib/academy/client-scope';
import { wholeWeek } from '@/lib/academy/both-workouts';

// Mirror of the adherence API response (kept structural to avoid importing server types).
type MetricStatus = 'on_target' | 'under' | 'over' | 'unknown';
type PaceStatus = 'on_target' | 'faster' | 'slower' | 'unknown';

// What the report was graded with (lib/academy/adherence.ts): distance/duration are
// fractions, pace is ± seconds per km. Read from the response rather than restated
// here, so the legend can't disagree with the grading after a coach edits them.
interface AdherenceTolerances {
  distance: number;
  duration: number;
  paceSec: number;
}

interface WorkoutAdherence {
  date: string;
  name: string;
  completed: boolean;
  actual?: { id: string } | null;
  distance: { status: MetricStatus; plannedMin: number; plannedMax: number; actual: number | null };
  // `estimated` — the plan set no time, so `planned` is the engine's own guess and
  // isn't graded. `comparedMin/Max` — the band `pace.status` was judged against,
  // null for a structured session where a whole-run average can't judge it. Both
  // from lib/academy/adherence.ts.
  duration: { status: MetricStatus; planned: number; actual: number | null; estimated: boolean };
  pace: {
    status: PaceStatus;
    plannedMin: number | null;
    plannedMax: number | null;
    comparedMin: number | null;
    comparedMax: number | null;
    actual: number | null;
  };
  score: number;
  /**
   * The accuracy verdict — the same one the athlete sees on the run itself, from
   * /api/academy/adherence?withExecution. `null` when it couldn't be graded, which
   * on this screen is usually a paced session whose laps nobody has fetched yet.
   */
  execution?: ExecutionSummary | null;
  /** On a day's other workout: its runs do not say whether it was done (lib/academy/report.ts). */
  notJudged?: true;
}

interface WeekAdherence {
  plannedCount: number;
  completedCount: number;
  completionRate: number;
  avgScore: number | null;
  /** Mean accuracy over the gradeable workouts only — see `gradedCount`. */
  avgAccuracy?: number | null;
  gradedCount?: number;
  workouts: WorkoutAdherence[];
  /** The other workouts of the days with two, and the counts with them. */
  sameDay?: WorkoutAdherence[];
  all?: { plannedCount: number; completedCount: number; completionRate: number };
}

interface AthleteAdherence {
  athleteId: string;
  name: string;
  week: WeekAdherence;
  /** No week written for them, and the club's is not theirs (lib/academy/report.ts). */
  noPlan?: true;
}

type ExecutionTranslator = ReturnType<typeof useTranslations<'execution'>>;
type ComplianceTranslator = ReturnType<typeof useTranslations<'academyCompliance'>>;

function fmtWeekLabel(weekStart: string, locale: string): string {
  const start = new Date(`${weekStart}T12:00:00Z`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  return `${start.toLocaleDateString(locale, opts)} – ${end.toLocaleDateString(locale, opts)}`;
}

function km(meters: number | null, t: ComplianceTranslator): string {
  if (meters == null) return '—';
  return t('km', { value: (meters / 1000).toFixed(1) });
}

function mins(sec: number | null, t: ComplianceTranslator): string {
  if (sec == null) return '—';
  return t('minutes', { value: String(Math.round(sec / 60)) });
}

function initialsOf(name: string) {
  return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) || '?';
}

function scoreColor(rate: number): string {
  if (rate >= 0.8) return 'text-accent-900';
  if (rate >= 0.5) return 'text-band-3-ink';
  return 'text-accent-red';
}

const metricStyle: Record<MetricStatus | PaceStatus, string> = {
  on_target: 'text-accent-900',
  under: 'text-band-3-ink',
  over: 'text-band-3-ink',
  slower: 'text-band-3-ink',
  faster: 'text-band-2-ink',
  unknown: 'text-ink-400',
};

function metricLabel(status: MetricStatus | PaceStatus, t: ComplianceTranslator): string {
  return status === 'unknown' ? '—' : t(`status_${status}`);
}

/** Below this the coach should be looking at the athlete, not the average. */
const BELOW_BAR = 0.6;

/**
 * What the badges mean — the coach's key to this table.
 *
 * Worth spelling out because two of the verdicts read as bad news and aren't, and
 * one combination is the most useful thing on the page: distance `under` with pace
 * `on_target` is "ran only part of it, but ran that part right", which is a
 * different coaching conversation from "ran part of it, and not at the pace". The
 * numbers come from the response, not from restating DEFAULT_TOLERANCES here.
 */
function ComplianceLegend({ tolerances }: { tolerances: AdherenceTolerances }) {
  const [open, setOpen] = useState(false);
  const t = useTranslations('academyCompliance');
  const pct = (fraction: number) => `${Math.round(fraction * 100)}%`;
  const paceSec = String(tolerances.paceSec);

  const b = (chunks: React.ReactNode) => <span className="font-semibold">{chunks}</span>;
  const grey = (chunks: React.ReactNode) => <span className="text-ink-400 font-semibold">{chunks}</span>;
  const warn = (chunks: React.ReactNode) => <span className="text-band-3-ink font-semibold">{chunks}</span>;
  const good = (chunks: React.ReactNode) => <span className="text-accent-900 font-semibold">{chunks}</span>;

  const rows: Array<{ status: MetricStatus | PaceStatus; text: string }> = [
    {
      status: 'on_target',
      text: t('legendOnTarget', { distance: pct(tolerances.distance), duration: pct(tolerances.duration), paceSec }),
    },
    { status: 'faster', text: t('legendFaster', { paceSec }) },
    { status: 'slower', text: t('legendSlower', { paceSec }) },
    { status: 'under', text: t('legendUnder') },
    { status: 'over', text: t('legendOver') },
    { status: 'unknown', text: t('legendUnknown') },
  ];

  return (
    <div className="mb-4">
      <button
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="flex items-center gap-1.5 mx-auto text-xs font-semibold text-ink-400 hover:text-ink-900 min-h-[44px] transition-colors"
      >
        <Info className="h-3.5 w-3.5" /> {open ? t('legendHide') : t('legendShow')}
      </button>
      {open && (
        <div className="mt-1 bg-card/50 border border-page/50 rounded-card p-4 space-y-3 text-xs">
          <div className="space-y-1.5">
            {rows.map(row => (
              <div key={row.status + row.text} className="flex gap-2">
                <span className={cn('font-semibold shrink-0 w-20', metricStyle[row.status])}>
                  {metricLabel(row.status, t)}
                </span>
                <span className="text-ink-500 flex-1">{row.text}</span>
              </div>
            ))}
          </div>

          <div className="border-t border-page/50 pt-3 space-y-1.5">
            <div className="font-semibold text-ink-700">{t('combosTitle')}</div>
            <div className="text-ink-500">{t.rich('comboPartOnPace', { warn, good })}</div>
            <div className="text-ink-500">{t.rich('comboPartOffPace', { warn })}</div>
          </div>

          <div className="border-t border-page/50 pt-3 space-y-1.5 text-ink-500">
            <div className="font-semibold text-ink-700">{t('segmentsTitle')}</div>
            <div>{t('segmentsStructured')}</div>
            <div>{t.rich('segmentsSearch', { b })}</div>
            <div>{t.rich('segmentsDone', { b })}</div>
            <div>{t('segmentsMismatch')}</div>
          </div>

          <div className="border-t border-page/50 pt-3 space-y-1.5 text-ink-500">
            <div className="font-semibold text-ink-700">{t('scoreTitle')}</div>
            <div>{t.rich('scoreAccuracy', { b })}</div>
            <div>{t.rich('scoreGradedOnly', { b })}</div>
            <div>{t.rich('scoreDots', { b, grey })}</div>
            <div>{t('scoreNoScore')}</div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AcademyCompliance() {
  // Two namespaces, deliberately: "דיוק" and the direction words come from
  // `execution` because they must be the SAME words the athlete reads on their own
  // run, or the coach and the athlete end up describing one workout two ways. The
  // rest of this coach-only screen is `academyCompliance`.
  const t = useTranslations('execution');
  const tc = useTranslations('academyCompliance');
  const locale = useLocale();
  const num = (chunks: React.ReactNode) => <Num>{chunks}</Num>;
  const [weekStart, setWeekStart] = useState(() => planWeekStartOf());
  const [expanded, setExpanded] = useState<string | null>(null);
  const { data: adherence, error, isLoading, mutate } = useApi<{
    athletes: AthleteAdherence[];
    tolerances?: AdherenceTolerances;
  }>(scoped(`/api/academy/adherence?weekStart=${weekStart}`), {
    // Another week: never last week's rows under this week's dates.
    keepPreviousData: false,
  });

  // A day with two workouts is two rows here, both counted.
  const data = (adherence?.athletes ?? []).map(a => ({ ...a, week: wholeWeek<WorkoutAdherence, WeekAdherence>(a.week) }));

  const isCurrentWeek = weekStart === planWeekStartOf();

  // Club roll-up.
  const gradedWorkouts = data.reduce((sum, a) => sum + (a.week.gradedCount ?? 0), 0);
  const completedWorkouts = data.reduce((sum, a) => sum + a.week.completedCount, 0);
  const plannedWorkouts = data.reduce((sum, a) => sum + a.week.plannedCount, 0);
  // Weighted by how many of each athlete's sessions could actually be graded, so
  // the number means what the caption beside it says: the average over those
  // sessions. Averaging the per-athlete averages instead would give an athlete
  // with one graded run the same weight as one with five, which is a different
  // statistic than "8 of 12 sessions came out at 72%".
  const clubAccuracy = gradedWorkouts
    ? data.reduce((sum, a) => sum + (a.week.avgAccuracy ?? 0) * (a.week.gradedCount ?? 0), 0) / gradedWorkouts
    : null;
  const clubCompletion = plannedWorkouts ? completedWorkouts / plannedWorkouts : 0;
  // Athletes, not sessions — this line exists to point at a person to talk to.
  const belowBar = data.filter(a => a.week.avgAccuracy != null && a.week.avgAccuracy < BELOW_BAR).length;

  return (
    <div dir="rtl">
      {/* Week selector */}
      <div className="flex items-center justify-center gap-3 mb-6">
        <button
          onClick={() => setWeekStart(w => shiftWeekStart(w, -1))}
          className="p-2.5 min-h-[44px] min-w-[44px] rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
          aria-label={tc('prevWeek')}
        >
          <ChevronLeft className="h-5 w-5 rtl:rotate-180" />
        </button>
        <div className="text-center min-w-[180px]">
          <div className="text-sm font-semibold text-ink-700">{fmtWeekLabel(weekStart, locale)}</div>
          <div className="text-xs text-ink-400">{isCurrentWeek ? tc('thisWeek') : ''}</div>
        </div>
        <button
          onClick={() => setWeekStart(w => shiftWeekStart(w, 1))}
          disabled={isCurrentWeek}
          className="p-2.5 min-h-[44px] min-w-[44px] rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent disabled:opacity-30 disabled:cursor-not-allowed"
          aria-label={tc('nextWeek')}
        >
          <ChevronRight className="h-5 w-5 rtl:rotate-180" />
        </button>
      </div>

      {/* Only once the report is in: the tolerances it was graded with come with it. */}
      {adherence?.tolerances && data.length > 0 && (
        <ComplianceLegend tolerances={adherence.tolerances} />
      )}

      {isLoading && !adherence ? (
        <LoadingBlock />
      ) : error && !adherence ? (
        <LoadError onRetry={() => { void mutate(); }} />
      ) : data.length === 0 ? (
        <EmptyState
          icon={ClipboardCheck}
          title={tc('emptyTitle')}
          description={tc('emptyBody')}
        />
      ) : (
        <div className="space-y-3">
          {data.map(a => {
            const w = a.week;
            const open = expanded === a.athleteId;
            return (
              <div key={a.athleteId} className="bg-card/50 border border-page/50 rounded-card overflow-hidden">
                <button
                  onClick={() => setExpanded(open ? null : a.athleteId)}
                  className="w-full flex items-center gap-4 p-4 text-start hover:bg-page/70 transition-colors min-h-[44px]"
                >
                  <div className="bg-brand-600/20 w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-brand-600 shrink-0">
                    {initialsOf(a.name)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-ink-700 truncate" dir="auto">{a.name}</div>
                    <div className="text-xs text-ink-400">
                      {a.noPlan ? tc('noWorkouts') : tc('workoutsDone', { done: String(w.completedCount), planned: String(w.plannedCount) })}
                    </div>
                  </div>
                  {/* One dot per planned workout — the week at a glance, and shown
                      on a phone now: this is the screen a coach opens between
                      intervals, and `hidden sm:` meant they never saw it there.
                      Three states, not two, because "done but never measured" and
                      "not done" are opposite facts about an athlete: hollow = the
                      session didn't happen, grey = it did but has no accuracy yet,
                      colour = graded, in the same DIRECTION colours as the rings. */}
                  <div className="flex items-center gap-1 shrink-0">
                    {w.workouts.map((wk, i) => {
                      const acc = wk.execution?.score ?? null;
                      return (
                        <span
                          key={i}
                          title={`${wk.name} — ${dotTitle(wk, t, tc)}`}
                          className={cn(
                            'w-2.5 h-2.5 rounded-full',
                            !wk.completed && 'border-[1.5px] border-ink-300',
                            wk.completed && acc == null && 'bg-ink-300',
                          )}
                          style={acc != null && wk.execution
                            ? { backgroundColor: DIRECTION_COLOR[wk.execution.direction] }
                            : undefined}
                        />
                      );
                    })}
                  </div>
                  {/* Accuracy leads. The question this tab exists for is not "did
                      they turn up" but "did they run what was asked", and turning
                      up is already stated in words on the line above. Coloured by
                      threshold rather than by DIRECTION: a week holds several
                      directions at once and there is no honest single one. */}
                  <div className="text-center shrink-0 w-14">
                    {w.avgAccuracy != null ? (
                      <div className={cn('text-lg font-bold tabular-nums', scoreColor(w.avgAccuracy))}>
                        {Math.round(w.avgAccuracy * 100)}%
                      </div>
                    ) : (
                      <div
                        className="text-lg font-bold text-ink-400"
                        title={tc('noAccuracyYet')}
                      >
                        —
                      </div>
                    )}
                    {/* When only some of the week could be graded, say so right
                        under the number: 81% over 3 of her 5 sessions is not a
                        verdict on her week, and unqualified it reads like one. */}
                    <div
                      className="text-2xs text-ink-400 -mt-0.5"
                      title={w.gradedCount != null && w.gradedCount < w.completedCount
                        ? tc('measuredOnDone', { graded: String(w.gradedCount), completed: String(w.completedCount) })
                        : undefined}
                    >
                      {t('accuracyShort')}
                      {w.gradedCount != null && w.completedCount > 0 && w.gradedCount < w.completedCount && (
                        <span className="text-ink-400"> <Num>{w.gradedCount}/{w.completedCount}</Num></span>
                      )}
                    </div>
                  </div>
                </button>

                {open && (
                  <div className="border-t border-page/50 divide-y divide-page/30">
                    {w.workouts.length === 0 ? (
                      <div className="p-4 text-sm text-ink-400 text-center">{tc('noWorkouts')}</div>
                    ) : (
                      w.workouts.map((wk, i) => {
                        const dayIdx = new Date(`${wk.date}T12:00:00Z`).getUTCDay();
                        return (
                          <div key={i} className="p-4 flex items-start gap-3">
                            <div className="shrink-0 w-10 text-center">
                              <div className="text-3xs text-ink-400 font-medium">{tc(`day${dayIdx}` as 'day0')}</div>
                              {wk.completed
                                ? <CheckCircle2 className="h-5 w-5 text-accent-600 mx-auto mt-1" />
                                : unsure(wk)
                                  ? <Minus className="h-5 w-5 text-ink-400 mx-auto mt-1" />
                                  : <XCircle className="h-5 w-5 text-ink-400 mx-auto mt-1" />}
                            </div>
                            <div className="flex-1 min-w-0">
                              {/* The ring rides with the title, not in a column of
                                  its own at the end of the row. As a column it took
                                  64px off a 326px row and the pace metric wrapped
                                  mid-token — "3:20–" on one line, "3:30/ק״מ" and its
                                  verdict word on the next. Here the metrics get the
                                  full width, and the score sits beside the workout's
                                  name exactly as it does on the athlete's own card.
                                  Rendered only where the session happened: a "—" ring
                                  on a missed workout reads as a measurement that
                                  failed rather than a session that never started. */}
                              <div className="flex items-start gap-2.5">
                                {wk.completed && wk.execution && (
                                  <div className="shrink-0 mt-0.5">
                                    <ExecutionRing
                                      score={wk.execution.score}
                                      direction={wk.execution.direction}
                                      size={36}
                                      ariaLabel={wk.execution.score != null
                                        ? t('ringLabel', { score: wk.execution.score })
                                        : t('ringLabelUngraded')}
                                    />
                                  </div>
                                )}
                                <div className="flex-1 min-w-0">
                                  <div className="font-medium text-ink-700 text-sm truncate" dir="auto">{wk.name}</div>
                                  {/* The verdict word under the name rather than under
                                      the ring: under the ring it needs a 56px column
                                      and wraps to two or three lines, and it left a
                                      hole beside a short workout name. `dirShort_`,
                                      not `dir_` — the athlete's own copy is second
                                      person ("רצתם מהר מהמתוכנן"), and a coach reading
                                      it about someone else was being addressed as if
                                      they had run it. */}
                                  {wk.completed && wk.execution && (
                                    <div className="text-3xs text-ink-400 leading-tight truncate">
                                      {t(`dirShort_${directionWords(wk.execution)}` as 'dirShort_unknown')}
                                    </div>
                                  )}
                                  {/* Say the score is missing rather than leaving the
                                      line blank. A ringless row beside metric rows
                                      that DO show numbers reads as "nothing to say
                                      about this one"; until the laps get read that is
                                      the common case, and the coach should know which
                                      two of the five weren't measured. */}
                                  {wk.completed && !wk.execution && (
                                    <div
                                      className="text-3xs text-ink-400 leading-tight truncate"
                                      title={t('ungradedBody')}
                                    >
                                      {tc('noScore', { accuracy: t('accuracyShort') })}
                                    </div>
                                  )}
                                </div>
                              </div>
                              {wk.completed ? (
                                <>
                                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                                    <Metric
                                      label={tc('distance')}
                                      plan={`${km(wk.distance.plannedMin, tc)}${wk.distance.plannedMax !== wk.distance.plannedMin ? `–${km(wk.distance.plannedMax, tc)}` : ''}`}
                                      actual={km(wk.distance.actual, tc)}
                                      status={wk.distance.status}
                                    />
                                    {/* An estimated planned time isn't graded (see
                                        adherence.ts durationEstimated), so don't
                                        present the estimate as a target. */}
                                    <Metric
                                      label={tc('time')}
                                      plan={wk.duration.estimated ? tc('timeNotSet') : mins(wk.duration.planned, tc)}
                                      actual={mins(wk.duration.actual, tc)}
                                      status={wk.duration.status}
                                    />
                                    {/* Show the prescribed work band, but say so
                                        when a single whole-run average can't judge
                                        it — a structured session is graded in the
                                        per-segment panel below, not here. */}
                                    <Metric
                                      label={tc('pace')}
                                      plan={paceBandLabel(wk.pace.plannedMin, wk.pace.plannedMax, tc)}
                                      actual={wk.pace.actual != null ? tc('perKm', { pace: formatPace(wk.pace.actual) }) : '—'}
                                      status={wk.pace.status}
                                      hint={
                                        wk.pace.comparedMin == null && wk.pace.plannedMin != null
                                          ? tc('structuredPaceHint')
                                          : undefined
                                      }
                                    />
                                  </div>
                                  <SegmentsPanel
                                    athleteId={a.athleteId}
                                    date={wk.date}
                                    runId={wk.actual?.id ?? null}
                                    workoutName={wk.name}
                                  />
                                </>
                              ) : (
                                <div className="mt-1 text-xs text-ink-400 flex items-center gap-1">
                                  <Minus className="h-3 w-3" /> {tc(unsure(wk) ? 'notKnown' : 'notDone')}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* The club line, last: a coach reads the roster first and wants the one
              sentence that says whether to worry. Both numbers, because they
              answer different questions and one without the other misleads —
              everybody turning up and running the wrong paces is 100% / 61%. */}
          <div className="bg-card/50 border border-page/50 rounded-card p-4 mt-1">
            <div className="flex items-center gap-2 mb-3">
              <ChartColumn className="h-4 w-4 text-brand-600" />
              <span className="text-sm font-semibold text-ink-700">{tc('academyAverage')}</span>
            </div>
            {/* Label above the number, and a divider between: the two figures are
                often within a few points of each other and both land in the same
                colour band, so side-by-side with the labels underneath they were
                two orange 70-somethings a coach had to squint at to tell apart. */}
            <div className="flex items-stretch">
              <Stat
                label={t('accuracyShort')}
                value={clubAccuracy != null ? `${Math.round(clubAccuracy * 100)}%` : '—'}
                color={clubAccuracy != null ? scoreColor(clubAccuracy) : 'text-ink-400'}
                // Measured-out-of, always. An average over 8 of 12 sessions is not
                // the academy's accuracy, and the number alone can't say so.
                note={tc.rich('measuredOn', { num, graded: String(gradedWorkouts), completed: String(completedWorkouts) })}
              />
              <div className="w-px bg-page/70 mx-4" />
              <Stat
                label={tc('done')}
                value={`${Math.round(clubCompletion * 100)}%`}
                color={scoreColor(clubCompletion)}
                note={tc.rich('doneOf', { num, completed: String(completedWorkouts), planned: String(plannedWorkouts) })}
              />
            </div>
            {belowBar > 0 && (
              <p className="mt-3 pt-3 border-t border-page/50 text-xs text-accent-red font-medium">
                {tc.rich('belowBar', { num, count: belowBar, bar: String(Math.round(BELOW_BAR * 100)) })}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * An LTR-isolated number inside Hebrew prose.
 *
 * `8 מתוך 12` without it is a bidi coin toss — the two digits sit either side of a
 * Hebrew word and the browser is free to reorder them, which turns "8 of 12" into
 * "12 of 8" without anything looking broken.
 */
function Num({ children }: { children: React.ReactNode }) {
  return <bdi dir="ltr" className="tabular-nums">{children}</bdi>;
}

/** One club figure: what it is, the number, and what it was measured over. */
function Stat({ label, value, color, note }: {
  label: string;
  value: string;
  color: string;
  note: React.ReactNode;
}) {
  return (
    <div className="flex-1 min-w-0">
      <div className="text-[11px] font-semibold text-ink-500">{label}</div>
      <div className={cn('text-2xl font-black tabular-nums leading-tight mt-0.5', color)}>{value}</div>
      <div className="text-2xs text-ink-400 mt-0.5 leading-snug">{note}</div>
    </div>
  );
}

/** Its day came, and its runs do not say whether this one was done: not "not done". */
const unsure = (wk: WorkoutAdherence) => !!wk.notJudged && wk.date <= israelToday();

/**
 * What a week dot means, in words, for its tooltip.
 *
 * Kept out of the row so the three states are stated once: the dot's colour and
 * its title are the same fact, and a colour that says "graded" over a title that
 * says "done" is how a coach ends up trusting the wrong one.
 */
function dotTitle(wk: WorkoutAdherence, t: ExecutionTranslator, tc: ComplianceTranslator): string {
  if (!wk.completed) return tc(unsure(wk) ? 'notKnown' : 'notDone');
  const score = wk.execution?.score;
  if (score == null || !wk.execution) return tc('dotNoScore');
  return `${score}% ${t('accuracyShort')} · ${t(directionKey(wk.execution) as 'dir_unknown')}`;
}

function paceBandLabel(min: number | null, max: number | null, t: ComplianceTranslator): string {
  if (min == null) return '—';
  const suffix = max != null && max !== min ? `–${formatPace(max)}` : '';
  return t('perKm', { pace: `${formatPace(min)}${suffix}` });
}

function Metric({ label, plan, actual, status, hint }: { label: string; plan: string; actual: string; status: MetricStatus | PaceStatus; hint?: string }) {
  const t = useTranslations('academyCompliance');
  return (
    <div className="flex items-center gap-1.5" title={hint}>
      <span className="text-ink-400">{label}:</span>
      <span className="text-ink-500">{actual}</span>
      <span className="text-ink-400">/ {plan}</span>
      <span className={cn('font-medium', metricStyle[status])}>{metricLabel(status, t)}</span>
    </div>
  );
}

// Imported rather than mirrored: the verdict now carries the metric it was graded on
// (pace or heart rate) plus the HR band, and a hand-copied shape here would silently
// drop those fields on the way into the feedback panel.


// The order-free "did they do the work" verdict — imported from
// lib/academy/segments.ts rather than restated here, which is what it used to be.
// A hand-copied shape of a graded verdict is the same drift risk as a hand-copied
// fetch: the lib grows a field, this file keeps compiling, and the coach reads a
// verdict that silently omits it.

// The headline. `partial` is built from the numbers instead — it's the case that
// needs both of them, and the split between them is the whole point.
const effortHeadline: Record<'confirmed' | 'missed', { key: 'effortsConfirmed' | 'effortsMissed'; style: string }> = {
  confirmed: { key: 'effortsConfirmed', style: 'text-accent-900' },
  missed: { key: 'effortsMissed', style: 'text-accent-red' },
};

// Why the laps can't answer. Kept apart from "didn't do it" on purpose: an athlete
// who never presses the lap button gets automatic 1 km laps, and no 400 m rep is
// visible in those at any pace.
function effortReasonText(report: EffortReport, t: ComplianceTranslator): string {
  switch (report.reason) {
    case 'no_paced_plan':
      return t('reasonNoPacedPlan');
    case 'no_laps':
      return t('reasonNoLaps');
    // Deliberately not "longer than" or "shorter than": both happen. A run with no
    // lap presses gets 1 km auto-laps against 400 m reps; a run lapped every 80 m
    // has nothing that looks like the 2 km block. Either way the laps can't answer.
    case 'laps_too_coarse':
      return t('reasonLapsTooCoarse', {
        length: report.medianLapM != null
          ? t('lapLengthApprox', { meters: String(Math.round(report.medianLapM)) })
          : t('lapLengthUnknown'),
      });
    default:
      return t('reasonNoData');
  }
}

// Per-segment planned-vs-actual verdicts (lazy — fetched when opened). The
// positional grading needs per-step laps, i.e. the pushed structured workout run
// on-watch; for every other run the effort report below is the answer.
function SegmentsPanel({ athleteId, date, runId, workoutName }: { athleteId: string; date: string; runId: string | null; workoutName: string }) {
  const t = useTranslations('academyCompliance');
  const [open, setOpen] = useState(false);
  // The fetch and the flat-body→SegmentReport shaping live in `useSegmentReport`,
  // shared with the weekly queue. They were duplicated here, and the copy that
  // matters is the SHAPING: `/api/academy/segments` answers flat and this panel
  // needs a `SegmentReport`, so two hand-written mappings drift the moment the
  // route grows a field — and the drift shows up as a blank verdict, not an error.
  //
  // `open` is the hook's `enabled`, so nothing is fetched for a row nobody expanded.
  // Reopening a collapsed row now refetches rather than reusing the first answer;
  // that is a deliberate change, because a mentor who just saved feedback and
  // reopened the row was being shown the state from before they wrote it.
  const { loading, segments, report, efforts, activityId, reason } = useSegmentReport(athleteId, date, open, runId);

  const toggle = () => setOpen(o => !o);
  // A step graded on heart rate counts as graded here too, otherwise an HR session
  // falls through to the order-free effort check — which has no pace band to search
  // for and would report the workout as unverifiable.
  const graded = (segments || []).filter(s => s.graded || (s.metric === 'hr' && !s.hrUngradedReason));
  const effortRows = (efforts?.requirements || []).filter(r => r.verifiable);

  return (
    <div className="mt-2">
      <button onClick={toggle} className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-400 hover:text-ink-900 min-h-[44px]">
        <ListChecks className="h-3.5 w-3.5" /> {open ? t('segmentsHide') : t('segmentsTitle')}
      </button>
      {open && (
        <div className="mt-2">
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-ink-400 py-2"><Spinner size={14} /> {t('loadingSegments')}</div>
          ) : graded.length === 0 && efforts && efforts.verdict !== 'unverifiable' ? (
            /* The run wasn't the structured workout, so grade it as a set of
               efforts instead of step by step. */
            <div className="space-y-1.5 text-xs">
              <div className={cn('font-semibold',
                efforts.verdict === 'partial' ? 'text-band-3-ink' : effortHeadline[efforts.verdict].style)}>
                {efforts.verdict === 'partial'
                  ? t('effortsPartial', { found: String(efforts.foundTotal), needed: String(efforts.neededTotal) })
                  : t(effortHeadline[efforts.verdict].key)}
              </div>
              {/* The distinction the coach actually needs: did the session, off pace. */}
              {efforts.attemptedTotal > efforts.foundTotal && (
                <div className="text-ink-500">
                  {t('effortsAttempted', {
                    attempted: String(efforts.attemptedTotal),
                    needed: String(efforts.neededTotal),
                    found: String(efforts.foundTotal),
                  })}
                </div>
              )}
              {effortRows.map((r, i) => (
                <div key={i} className="flex items-center gap-2 rounded-lg bg-page/50 px-2.5 py-1.5">
                  <span className="text-ink-400 flex-1 min-w-0 truncate" dir="auto">
                    <BidiText text={t('repSpec', {
                      count: String(r.needed),
                      meters: String(Math.round(r.distanceM)),
                      pace: paceBandLabel(r.paceMin, r.paceMax, t),
                    })} />
                  </span>
                  <span className="text-ink-500 tabular-nums" dir="ltr">
                    {r.paces.map(p => formatPace(p)).join(' · ') || '—'}
                  </span>
                  <span className={cn('font-semibold w-14 text-end',
                    r.found >= r.needed ? 'text-accent-900' : r.attempted > 0 ? 'text-band-3-ink' : 'text-accent-red')}>
                    {r.found}/{r.needed}
                  </span>
                </div>
              ))}
              {efforts.requirements.some(r => !r.verifiable) && (
                <p className="text-[11px] text-ink-400">
                  {t('effortsSomeHidden')}
                </p>
              )}
              <p className="text-[11px] text-ink-400">
                {t('effortsNote')}
              </p>
            </div>
          ) : graded.length === 0 ? (
            <p className="text-[11px] text-ink-400 py-1">
              {efforts ? effortReasonText(efforts, t) : reason || t('noGradedSegments')}
            </p>
          ) : (
            /* One table, not two: the per-segment breakdown the mentor came here to
               read IS the surface they comment on and write the week's feedback from,
               so the read-only version that used to live here was replaced rather
               than stacked above it. */
            <WorkoutFeedbackPanel
              athleteId={athleteId}
              date={date}
              activityId={activityId}
              workoutName={workoutName}
              report={report!}
            />
          )}
        </div>
      )}
    </div>
  );
}
