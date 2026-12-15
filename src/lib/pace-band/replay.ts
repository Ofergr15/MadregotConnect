// ── Pace band replay (owner 13.12: "before turning it on, replay last week's runs") ──────────────
//
// Pure: rows in, a report out. scripts/replay-pace-band.mts reads the rows (SELECTs only) and
// prints / writes what this returns; the mockup's replay screen reads the JSON.
//
// Every run is graded twice through `summariesFromRows` — the same pure path GET /api/plan-execution
// grades with — once with today's tolerances (academy_settings, ±10 by default) and once with each
// runner's resolved band (resolve.ts). Nothing else differs between the two passes.

import type { AdherenceTolerances } from '@/lib/academy/adherence';
import { activityLocalDateStr } from '@/lib/utils';
import { summariesFromRows, type ActivityRow, type StoredPlanMatch } from '@/lib/plan-execution/resolve';
import type { ExecutionDirection, ExecutionSummary } from '@/lib/plan-execution/verdict';
import { bandFrom, withPaceBand, type BandLayers, type PaceBand, type PaceBandScope } from './resolve';

export interface ReplayInput {
  from: string;
  to: string;
  /** Today's tolerances (academy_settings), what every run is graded with now. */
  today: AdherenceTolerances;
  athletes: Array<{ id: string; name: string | null; group_id: string | null }>;
  groups: Array<{ id: string; name: string }>;
  activities: ActivityRow[];
  matches: StoredPlanMatch[];
  plans: Array<{ id: string; parsed_workouts: unknown }>;
  /** Stored pace_band_settings rows (empty before 416 / before anyone set a layer). */
  bandRows: Array<{ scope: PaceBandScope; scope_key: string; sec_per_km: number }>;
  /** Simulate a club layer (`--club N`); overrides a stored club row. */
  clubOverride?: number | null;
}

export interface ReplayGrade { score: number | null; direction: ExecutionDirection; status: ExecutionSummary['status'] }

export interface ReplayRun {
  activityId: string;
  date: string;
  workoutName: string | null;
  before: ReplayGrade;
  after: ReplayGrade;
  verdictChanged: boolean;
}

interface Rollup {
  runs: number;
  /** Runs with a score under either band. */
  graded: number;
  beforeAvg: number | null;
  afterAvg: number | null;
  beforeOnTarget: number;
  afterOnTarget: number;
  verdictChanged: number;
}

export interface ReplayRunner extends Rollup {
  athleteId: string;
  name: string;
  packId: string | null;
  packName: string | null;
  band: PaceBand;
  detail: ReplayRun[];
}

export interface ReplayPack extends Rollup { packId: string | null; name: string; runners: number }

export interface ReplayReport {
  from: string;
  to: string;
  todaySecPerKm: number;
  runners: ReplayRunner[];
  packs: ReplayPack[];
  totals: Rollup & { runners: number; transitions: Record<string, number> };
}

const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

function rollup(runs: ReplayRun[]): Rollup {
  const graded = runs.filter((r) => r.before.score != null || r.after.score != null);
  return {
    runs: runs.length,
    graded: graded.length,
    beforeAvg: avg(graded.map((r) => r.before.score).filter((s): s is number => s != null)),
    afterAvg: avg(graded.map((r) => r.after.score).filter((s): s is number => s != null)),
    beforeOnTarget: runs.filter((r) => r.before.direction === 'on_target').length,
    afterOnTarget: runs.filter((r) => r.after.direction === 'on_target').length,
    verdictChanged: runs.filter((r) => r.verdictChanged).length,
  };
}

const grade = (s: ExecutionSummary): ReplayGrade => ({ score: s.score, direction: s.direction, status: s.status });

/** The stored pace_band_settings rows → lookup layers (the same shape readBandLayers returns). */
export function layersFromRows(rows: ReplayInput['bandRows']): BandLayers {
  const layers: BandLayers = { club: null, packs: new Map(), trainees: new Map() };
  for (const r of rows) {
    if (r.scope === 'club' && r.scope_key === 'club') layers.club = Number(r.sec_per_km);
    else if (r.scope === 'pack') layers.packs.set(r.scope_key, Number(r.sec_per_km));
    else if (r.scope === 'trainee') layers.trainees.set(r.scope_key, Number(r.sec_per_km));
  }
  return layers;
}

/**
 * The core of the replay: every PLANNED run graded twice through `summariesFromRows` — with `today`
 * (the club's tolerances, ±10 by default) and with `today` + the runner's band — in the order given.
 * An unplanned run (no stored match) is dropped: it scores nothing under either band.
 * Shared by replayPaceBand and GET /api/pace-band/trainee/:id/last-runs.
 */
export function gradeTwice(
  activities: ActivityRow[],
  matches: StoredPlanMatch[],
  plansById: Map<string, unknown>,
  today: AdherenceTolerances,
  bandOf: (athleteId: string) => PaceBand,
): Array<ReplayRun & { athleteId: string }> {
  const matched = new Set(matches.map((m) => m.activity_id));
  const acts = activities.filter((a) => matched.has(a.id));
  const before = summariesFromRows(acts, matches, plansById, today);
  const after = summariesFromRows(acts, matches, plansById, (id) => withPaceBand(today, bandOf(id)));
  const afterById = new Map(after.map((s) => [s.activityId, s]));
  return before.map((b, i) => {
    const a = afterById.get(b.activityId)!;
    return {
      athleteId: acts[i].athlete_id,
      activityId: b.activityId,
      date: activityLocalDateStr(acts[i].start_time),
      workoutName: b.workoutName,
      before: grade(b),
      after: grade(a),
      verdictChanged: b.direction !== a.direction,
    };
  });
}

export function replayPaceBand(input: ReplayInput): ReplayReport {
  const layers = layersFromRows(input.bandRows);
  if (input.clubOverride != null) layers.club = input.clubOverride;

  const athlete = new Map(input.athletes.map((a) => [a.id, a]));
  const packName = new Map(input.groups.map((g) => [g.id, g.name]));
  const bandOf = (athleteId: string) => bandFrom(layers, athleteId, athlete.get(athleteId)?.group_id ?? null);
  const plansById = new Map(input.plans.map((p) => [p.id, p.parsed_workouts]));

  const byRunner = new Map<string, ReplayRun[]>();
  const transitions: Record<string, number> = {};
  for (const { athleteId, ...run } of gradeTwice(input.activities, input.matches, plansById, input.today, bandOf)) {
    if (run.verdictChanged) {
      const k = `${run.before.direction}→${run.after.direction}`;
      transitions[k] = (transitions[k] ?? 0) + 1;
    }
    byRunner.set(athleteId, [...(byRunner.get(athleteId) ?? []), run]);
  }

  const runners: ReplayRunner[] = [...byRunner].map(([athleteId, detail]) => {
    const a = athlete.get(athleteId);
    const packId = a?.group_id ?? null;
    return {
      athleteId,
      name: a?.name || athleteId.slice(0, 8),
      packId,
      packName: packId ? packName.get(packId) ?? null : null,
      band: bandOf(athleteId),
      ...rollup(detail),
      detail: detail.sort((x, y) => x.date.localeCompare(y.date)),
    };
  }).sort((x, y) => (x.packName ?? '~').localeCompare(y.packName ?? '~') || x.name.localeCompare(y.name, 'he'));

  const byPack = new Map<string, ReplayRunner[]>();
  for (const r of runners) byPack.set(r.packId ?? '', [...(byPack.get(r.packId ?? '') ?? []), r]);
  const packs: ReplayPack[] = [...byPack].map(([key, rs]) => ({
    packId: key || null,
    name: key ? packName.get(key) ?? key.slice(0, 8) : 'ללא דבוקה',
    runners: rs.length,
    ...rollup(rs.flatMap((r) => r.detail)),
  })).sort((x, y) => x.name.localeCompare(y.name));

  const all = runners.flatMap((r) => r.detail);
  return {
    from: input.from,
    to: input.to,
    todaySecPerKm: input.today.paceSec,
    runners,
    packs,
    totals: { runners: runners.length, ...rollup(all), transitions },
  };
}

/** The table the script prints. Plain text, fixed columns, RTL-safe (names last). */
export function replayTable(r: ReplayReport): string {
  const cell = (v: unknown, w: number) => String(v ?? '—').padEnd(w);
  const pct = (v: number | null) => (v == null ? '—' : `${v}%`);
  const lines: string[] = [];
  lines.push(`Pace band replay ${r.from} .. ${r.to}   today ±${r.todaySecPerKm} s/km  →  resolved band per runner`);
  lines.push('');
  lines.push(`${cell('band', 12)}${cell('runs', 6)}${cell('graded', 8)}${cell('avg before', 12)}${cell('avg after', 11)}${cell('on-target', 12)}${cell('changed', 9)}runner (pack)`);
  for (const x of r.runners) {
    lines.push(`${cell(`±${x.band.secPerKm} ${x.band.source}`, 12)}${cell(x.runs, 6)}${cell(x.graded, 8)}${cell(pct(x.beforeAvg), 12)}${cell(pct(x.afterAvg), 11)}${cell(`${x.beforeOnTarget}→${x.afterOnTarget}`, 12)}${cell(x.verdictChanged, 9)}${x.name} (${x.packName ?? '—'})`);
  }
  lines.push('');
  lines.push('Per pack');
  for (const p of r.packs) {
    lines.push(`${cell(p.runners + ' runners', 12)}${cell(p.runs, 6)}${cell(p.graded, 8)}${cell(pct(p.beforeAvg), 12)}${cell(pct(p.afterAvg), 11)}${cell(`${p.beforeOnTarget}→${p.afterOnTarget}`, 12)}${cell(p.verdictChanged, 9)}${p.name}`);
  }
  const t = r.totals;
  lines.push('');
  lines.push(`TOTAL ${t.runners} runners, ${t.runs} planned runs, ${t.graded} graded. Avg score ${pct(t.beforeAvg)} → ${pct(t.afterAvg)}. On target ${t.beforeOnTarget} → ${t.afterOnTarget}. Verdict changed on ${t.verdictChanged} run(s).`);
  for (const [k, n] of Object.entries(t.transitions).sort((a, b) => b[1] - a[1])) lines.push(`  ${k}: ${n}`);
  return lines.join('\n');
}
