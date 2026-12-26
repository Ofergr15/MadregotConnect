/**
 * Academy monitoring step 1 (MONITORING-SPEC.md §5 #1): the trainee's reported RPE and pain
 * on the coach's week board, and two coach-today reasons, `rpeHigh` and `newPain`.
 * Flag `academy_monitoring_v1` (default off): off = none of these fields or reasons exist.
 *
 * Pure. The reads live in ./monitoring-server.ts (the week board) and the coach-today route.
 *
 * RPE has two stores, and the per-day self-report WINS (the spec's default for its open
 * question 1):
 *   1. `academy_trainee_reports.rpe` (migration 188), one row per (trainee, Israel day), or one per run on a day with two: the
 *      trainee's own academy answer about the day. It is deliberate, editable, and the one the
 *      academy screens ask for.
 *   2. `workout_feedback.difficulty` (migration 030), 1–10 per run: the post-run questionnaire,
 *      which can come pre-filled from the watch's self-evaluation. Used only when the day has
 *      no self-report.
 * `source` says which one a number came from, so a client can tell them apart.
 *
 * Pain on a day = the self-report's pain (with its level and area), the run questionnaire's
 * pain flag, and every `pain_reports` row OPENED that Israel day (a withdrawn one excluded).
 */

/** A day's RPE strictly above this is "high" (owner open question 2; default "> 8" = 9 or 10). */
export const RPE_HIGH_ABOVE = 8;
/** High days needed in the window for the `rpeHigh` reason. */
export const RPE_HIGH_DAYS = 2;
/** The coach-today window: today and the six days before it (the board's strip). */
export const MONITORING_WINDOW_DAYS = 7;

export type RpeSource = 'report' | 'feedback';

export interface DayRpe {
  value: number;
  source: RpeSource;
}

export interface DayPainReport {
  id: string;
  area: string;
  side: string | null;
  severity: number;
  effect: string;
  status: string;
}

export interface DayPain {
  /** The trainee said "pain" that day (self-report or the run questionnaire). */
  reported: boolean;
  /** The self-report's pain level 1–10. Null: not given (the run questionnaire has none). */
  level: number | null;
  /** The self-report's area, else the questionnaire's free text. */
  area: string | null;
  /** pain_reports opened this day, oldest first. */
  reports: DayPainReport[];
}

/** academy_trainee_reports, the columns read. */
export interface TraineeReportRow {
  athlete_id?: string;
  workout_date: string;
  /** The run it is about. Read where a day's reports are given to its runs. */
  activity_id?: string | null;
  rpe: number | null;
  pain: boolean | null;
  pain_area: string | null;
  pain_level: number | null;
}

/** pain_reports, the columns read. */
export interface PainReportRow {
  id: string;
  athlete_id?: string;
  created_at: string;
  area: string;
  side: string | null;
  severity: number;
  effect: string;
  status: string;
  seen_at?: string | null;
}

/** One run's questionnaire answer (workout_feedback). */
export interface RunFeedback {
  difficulty: number | null;
  pain: boolean | null;
  pain_detail: string | null;
}

const ISRAEL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The Israel calendar day of a timestamp. A bare date is itself. */
export function israelDayOf(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? String(iso).slice(0, 10) : ISRAEL_DAY.format(new Date(t));
}

/** A 1–10 score, or null for anything else. */
export function rpeScore(v: unknown): number | null {
  const n = Number(v);
  if (v == null || !Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= 1 && r <= 10 ? r : null;
}

/** The self-report wins; the run questionnaire fills a day without one. */
export function mergeRpe(report: unknown, feedback: unknown): DayRpe | null {
  const r = rpeScore(report);
  if (r != null) return { value: r, source: 'report' };
  const f = rpeScore(feedback);
  return f != null ? { value: f, source: 'feedback' } : null;
}

/** The hardest of a day's runs, for the questionnaire fallback. */
export function maxDifficulty(feedback: Array<Pick<RunFeedback, 'difficulty'> | undefined>): number | null {
  let best: number | null = null;
  for (const f of feedback) {
    const v = rpeScore(f?.difficulty);
    if (v != null && (best == null || v > best)) best = v;
  }
  return best;
}

export interface DayIndex {
  /** A day's reports: one, or one for each of its runs. */
  reportBy: Map<string, TraineeReportRow[]>;
  painBy: Map<string, DayPainReport[]>;
}

/** Index one trainee's self-reports by day and their pain reports by the day they were opened. */
export function indexDays(reports: TraineeReportRow[], painReports: PainReportRow[]): DayIndex {
  const reportBy = new Map<string, TraineeReportRow[]>();
  for (const r of [...reports].sort((a, b) => String(a.activity_id ?? '').localeCompare(String(b.activity_id ?? '')))) {
    const day = String(r.workout_date).slice(0, 10);
    reportBy.set(day, [...(reportBy.get(day) ?? []), r]);
  }
  const painBy = new Map<string, DayPainReport[]>();
  for (const p of [...painReports].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (p.status === 'withdrawn') continue;
    const day = israelDayOf(p.created_at);
    const list = painBy.get(day) ?? [];
    list.push({ id: p.id, area: p.area, side: p.side ?? null, severity: Number(p.severity), effect: p.effect, status: p.status });
    painBy.set(day, list);
  }
  return { reportBy, painBy };
}

/** The hardest of these reports. */
const hardest = (reports: TraineeReportRow[]) => maxDifficulty(reports.map((r) => ({ difficulty: r.rpe })));
/** The report with the worst pain; one that gave no level comes after those that did. */
const worstPain = (reports: TraineeReportRow[]) => reports.filter((r) => r.pain)
  .reduce<TraineeReportRow | undefined>((worst, r) => (worst && (rpeScore(worst.pain_level) ?? 0) >= (rpeScore(r.pain_level) ?? 0) ? worst : r), undefined);
const aboutRun = (reports: TraineeReportRow[], activityIds: string[]) => reports.filter((r) => !!r.activity_id && activityIds.includes(String(r.activity_id)));

/** The day's reports without those another row of the day tells. One report is always the day's. */
const ofThisRow = (reports: TraineeReportRow[], own: string[], otherRows: string[]) => {
  if (reports.length < 2) return reports;
  const theirs = new Set(aboutRun(reports, otherRows.filter((id) => !own.includes(id))));
  return reports.filter((r) => !theirs.has(r));
};

/**
 * A day's RPE: its self-report, else the hardest of its runs' questionnaires. With two reports: the one about this
 * row's run (`activityIds`), else the hardest of those that are not on another row of the day (`otherRows`, its runs).
 */
export function dayRpe(index: DayIndex, date: string, runs: Array<RunFeedback | undefined>, activityIds: string[] = [], otherRows: string[] = []): DayRpe | null {
  const reports = index.reportBy.get(date) ?? [];
  const own = aboutRun(reports, activityIds);
  const rest = ofThisRow(reports, activityIds, otherRows);
  return mergeRpe(hardest(own.length ? own : rest), maxDifficulty(runs));
}

/**
 * What was reported about one more run of a day that has two reports, for that run's own row; null on any other day,
 * whose one report stays on the day's row.
 */
export function runReport(index: DayIndex, date: string, activityIds: string[]): { rpe: DayRpe | null; pain: DayPain | null } | null {
  const reports = index.reportBy.get(date) ?? [];
  const own = reports.length > 1 ? aboutRun(reports, activityIds) : [];
  if (!own.length) return null;
  const pain = worstPain(own);
  return { rpe: mergeRpe(hardest(own), null), pain: pain ? { reported: true, level: rpeScore(pain.pain_level), area: pain.pain_area?.trim() || null, reports: [] } : null };
}

/**
 * A day's pain, or null when nothing was said or opened. Another row's report (`otherRows`, its runs) is told there; of
 * the others, which no row of their own shows, the worst is told here.
 */
export function dayPain(index: DayIndex, date: string, runs: Array<RunFeedback | undefined>, activityIds: string[] = [], otherRows: string[] = []): DayPain | null {
  const report = worstPain(ofThisRow(index.reportBy.get(date) ?? [], activityIds, otherRows));
  const run = runs.find(f => f?.pain);
  const reports = index.painBy.get(date) ?? [];
  const reported = !!report?.pain || !!run;
  if (!reported && !reports.length) return null;
  const area = (report?.pain ? report.pain_area?.trim() : '') || run?.pain_detail?.trim() || null;
  return { reported, level: report?.pain ? rpeScore(report.pain_level) : null, area, reports };
}

// ── coach-today ──────────────────────────────────────────────────────────────

export type MonitoringReason =
  | { kind: 'rpeHigh'; count: number; dates: string[]; max: number }
  | { kind: 'newPain'; count: number; area: string; severity: number; at: string };

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * "RPE > 8 twice in 7 days": the days of the window (today and the six before) whose merged
 * RPE is above RPE_HIGH_ABOVE. Questionnaire answers count on the Israel day they were given
 * (workout_feedback has no run date of its own); a day with a self-report is that report alone, and with two the harder one.
 */
export function rpeHighReason(input: {
  today: string;
  reports: TraineeReportRow[];
  feedback: Array<{ created_at: string; difficulty: number | null }>;
}): Extract<MonitoringReason, { kind: 'rpeHigh' }> | null {
  const from = addDays(input.today, -(MONITORING_WINDOW_DAYS - 1));
  const inWindow = (d: string) => d >= from && d <= input.today;
  const reportBy = new Map<string, TraineeReportRow[]>();
  for (const r of input.reports) {
    const d = String(r.workout_date).slice(0, 10);
    if (inWindow(d)) reportBy.set(d, [...(reportBy.get(d) ?? []), r]);
  }
  const feedbackBy = new Map<string, Array<{ difficulty: number | null }>>();
  for (const f of input.feedback) {
    const d = israelDayOf(f.created_at);
    if (!inWindow(d)) continue;
    feedbackBy.set(d, [...(feedbackBy.get(d) ?? []), f]);
  }
  const days = [...new Set([...reportBy.keys(), ...feedbackBy.keys()])].sort();
  const high: Array<{ date: string; value: number }> = [];
  for (const d of days) {
    const rpe = mergeRpe(hardest(reportBy.get(d) ?? []), maxDifficulty(feedbackBy.get(d) ?? []));
    if (rpe && rpe.value > RPE_HIGH_ABOVE) high.push({ date: d, value: rpe.value });
  }
  if (high.length < RPE_HIGH_DAYS) return null;
  return { kind: 'rpeHigh', count: high.length, dates: high.map(h => h.date), max: Math.max(...high.map(h => h.value)) };
}

/**
 * "New pain report opened": an OPEN pain report, opened in the window, that no staff member
 * has opened yet (`seen_at` null — the runner's card stamps it). The newest is named.
 */
export function newPainReason(input: { today: string; painReports: PainReportRow[] }): Extract<MonitoringReason, { kind: 'newPain' }> | null {
  const from = addDays(input.today, -(MONITORING_WINDOW_DAYS - 1));
  const fresh = input.painReports
    .filter(p => p.status === 'open' && !p.seen_at)
    .filter(p => {
      const d = israelDayOf(p.created_at);
      return d >= from && d <= input.today;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (!fresh.length) return null;
  const top = fresh[0];
  return { kind: 'newPain', count: fresh.length, area: top.area, severity: Number(top.severity), at: top.created_at };
}
