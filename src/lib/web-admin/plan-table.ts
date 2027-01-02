// ═════════════════════════════════════════════════════════════════════════════
// מדרגות web — the workout table editor's glue (pure, client + tests).
//
// The week is stored as the plan builder's `{ workouts }` body (lib/ai/types.ts): one
// ParsedWorkout per session, each a tree of WorkoutSteps. The table shows one ROW per
// block — day · session · type · reps · duration · pace · rest · notes — which is how a
// coach writes the week in a spreadsheet. Three rules keep the table from damaging a week:
//
//  1. A session nobody touched is written back exactly as it was read (`rowsToWorkouts`
//     compares each session's rows with the rows it was loaded as).
//  2. A session whose tree the table can't express (nested repeats, heart-rate targets,
//     a rest with its own pace, a time range) is `locked`: shown, not editable, kept as is.
//  3. Paces use the club notation `3:30 (3:40) ((3:50))` — plain = דבוקה 1, single
//     brackets = דבוקה 2, double = דבוקה 3 — read with the same `lanePaceFromNotes` the
//     plan splitter and the run grader use, written with `joinGroupPaces`.
// ═════════════════════════════════════════════════════════════════════════════

import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { lanePaceFromNotes } from '@/lib/ai/splitGroups';
import { carrySteps } from '@/lib/plans/carry-steps';
import type { StepOrigin } from '@/lib/plans/step-tree';
import { joinGroupPaces, stepPaceTokens } from '@/lib/garmin/pace';

export type StepType = WorkoutStep['type'];

export interface PlanRow {
  /** 0 = Sunday … 6 = Saturday (the plan week). */
  day: number;
  /** The session's name; consecutive rows with the same day + name are one session. */
  name: string;
  type: StepType;
  /** > 1 = a repeat block ("10 × 400"). */
  reps: number | null;
  /** "400", "1.5 ק״מ", "10 דק׳", "90 שנ׳", "" = open. */
  duration: string;
  /** "3:30 (3:40) ((3:50))", "4:40–5:15", "" = no pace. */
  pace: string;
  /** Rest between reps, a duration ("200", "90 שנ׳"); only with reps. */
  rest: string;
  notes: string;
  /** Index of the loaded session this row came from; null = typed or pasted here. */
  src: number | null;
  /** Its step's place in that session; absent = added here. */
  at?: number;
  /** The session's tree can't be shown as rows; read-only, kept as it was. */
  locked?: boolean;
}

export const STEP_TYPES: StepType[] = ['warmup', 'active', 'interval', 'recovery', 'rest', 'cooldown'];

/** Hebrew labels for the type column (and what a paste may say). */
export const STEP_TYPE_HE: Record<StepType, string> = {
  warmup: 'חימום',
  active: 'ריצה',
  interval: 'עבודה',
  recovery: 'התאוששות',
  rest: 'מנוחה',
  cooldown: 'שחרור',
};

export const DAY_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const DAY_LETTER = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
const DAY_EN = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function emptyRow(day = 0, name = ''): PlanRow {
  return { day, name, type: 'active', reps: null, duration: '', pace: '', rest: '', notes: '', src: null };
}

// ── cell readers ─────────────────────────────────────────────────────────────

const clean = (s: string | undefined | null) => String(s ?? '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim();

/**
 * A day cell: "א", "א׳", "יום א", "ראשון", "Sun", "1".."7" (Israeli numbering, 1 = ראשון),
 * or a date "dd/mm" / "dd.mm" / "yyyy-mm-dd" read against the plan week. Null = unreadable.
 */
export function parseDay(cell: string, weekStart?: string): number | null {
  let s = clean(cell).toLowerCase().replace(/^יום\s*/, '').replace(/["'׳״]/g, '').trim();
  if (!s) return null;
  if (/^[1-7]$/.test(s)) return Number(s) - 1;
  const full = DAY_HE.indexOf(s);
  if (full >= 0) return full;
  const letter = DAY_LETTER.indexOf(s);
  if (letter >= 0) return letter;
  const en = DAY_EN.indexOf(s.slice(0, 3));
  if (en >= 0 && /^[a-z]+$/.test(s)) return en;
  if (weekStart) {
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const dm = s.match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/);
    const ws = new Date(`${weekStart}T12:00:00Z`);
    let d: Date | null = null;
    if (iso) d = new Date(`${iso[1]}-${iso[2]}-${iso[3]}T12:00:00Z`);
    else if (dm) {
      const y = dm[3] ? (dm[3].length === 2 ? 2000 + Number(dm[3]) : Number(dm[3])) : ws.getUTCFullYear();
      d = new Date(Date.UTC(y, Number(dm[2]) - 1, Number(dm[1]), 12));
      // A week that crosses New Year: "2/1" in a week starting 28/12 is next January.
      if (!dm[3] && d.getTime() < ws.getTime() - 86400000) d = new Date(Date.UTC(y + 1, Number(dm[2]) - 1, Number(dm[1]), 12));
    }
    if (d && !Number.isNaN(d.getTime())) {
      const diff = Math.round((d.getTime() - ws.getTime()) / 86400000);
      if (diff >= 0 && diff <= 6) return diff;
    }
  }
  return null;
}

export function parseStepType(cell: string): StepType | null {
  const s = clean(cell).toLowerCase();
  if (!s) return null;
  for (const t of STEP_TYPES) if (s === t || s === STEP_TYPE_HE[t]) return t;
  if (/חימום|warm/.test(s)) return 'warmup';
  if (/שחרור|cool/.test(s)) return 'cooldown';
  if (/מנוחה|rest/.test(s)) return 'rest';
  if (/התאוששות|recov|ג׳וג|גוג|jog/.test(s)) return 'recovery';
  if (/עבודה|אינטרוול|interval|חזרות/.test(s)) return 'interval';
  if (/ריצה|run|קל|easy|ארוכה|long|טמפו|tempo/.test(s)) return 'active';
  return null;
}

/** "10", "10x", "×10", "10 חזרות" → 10. Null when empty or 1. */
export function parseReps(cell: string): number | null {
  const m = clean(cell).match(/(\d+)/);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 1 && n <= 100 ? n : null;
}

export type Duration = { durationType: 'distance' | 'time' | 'open'; durationValue?: number };

/**
 * A duration cell. Distance: "400", "400m", "400 מ׳", "1.5 ק״מ", "1.5km", "5" (a bare number
 * under 100 is km, 100 and up is metres). Time: "10 דק׳", "10min", "10'", "90 שנ׳", "90s", "1:30".
 * "0:90" is ninety seconds; "1:75" is unreadable (it was read as 2:15). Empty = open. Null = unreadable.
 */
export function parseDuration(cell: string): Duration | null {
  const s = clean(cell).toLowerCase().replace(/,/g, '.');
  if (!s) return { durationType: 'open' };
  const mmss = s.match(/^(\d{1,3}):(\d{2})$/);
  if (mmss) {
    const [min, sec] = [Number(mmss[1]), Number(mmss[2])];
    return min > 0 && sec > 59 ? null : { durationType: 'time', durationValue: min * 60 + sec };
  }
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
  if (!m) return null;
  const n = Number(m[1]);
  const raw = m[2].trim();
  if (raw === "'" || raw === '׳') return { durationType: 'time', durationValue: Math.round(n * 60) };
  if (raw === '"' || raw === '״' || raw === "''") return { durationType: 'time', durationValue: Math.round(n) };
  const unit = raw.replace(/["'׳״.]/g, '').trim();
  if (!unit) return n < 100 ? { durationType: 'distance', durationValue: Math.round(n * 1000) } : { durationType: 'distance', durationValue: Math.round(n) };
  if (/^(קמ|km|k)$/.test(unit)) return { durationType: 'distance', durationValue: Math.round(n * 1000) };
  if (/^(מ|מטר|מטרים|m)$/.test(unit)) return { durationType: 'distance', durationValue: Math.round(n) };
  if (/^(דק|דקות|דקה|min|mins)$/.test(unit)) return { durationType: 'time', durationValue: Math.round(n * 60) };
  if (/^(שנ|שניות|שניה|s|sec|secs)$/.test(unit)) return { durationType: 'time', durationValue: Math.round(n) };
  return null;
}

/** What the table writes must read back the same: a bare number under 100 is km, so short metres carry the unit. */
export function formatDuration(d: { durationType?: string; durationValue?: number }): string {
  if (!d.durationValue || d.durationType === 'open') return '';
  if (d.durationType === 'distance') {
    const m = d.durationValue;
    if (m < 100) return `${m} מ׳`;
    if (m < 1000) return String(m);
    return `${Number((m / 1000).toFixed(3))} ק״מ`;
  }
  const s = d.durationValue;
  if (s % 60 === 0) return `${s / 60} דק׳`;
  if (s < 120) return `${s} שנ׳`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

type Band = { min: number; max: number };
export interface PacePacks { g1: Band | null; g2: Band | null; g3: Band | null }

const ONE_PACE = String.raw`\d+:\d{2}(?:\s*[-–—]\s*\d+:\d{2})?`;
const IN_TWO = new RegExp(String.raw`\(\(\s*(${ONE_PACE})\s*\)\)`);
const IN_ONE = new RegExp(String.raw`(?<!\()\(\s*(${ONE_PACE})\s*\)(?!\))`);

/**
 * A pace cell in the club notation. "3:30 (3:40) ((3:50))" → three packs; "4:40-5:15" → one
 * band for all packs; "" or prose ("קל") → no pace (g1 null).
 */
export function parsePaceCell(cell: string): PacePacks {
  const s = clean(cell);
  // "4:75" is no pace, for any pack: the whole cell is flagged, and its text goes to the note.
  if (!s || /\d:[6-9]\d/.test(s)) return { g1: null, g2: null, g3: null };
  // Only one of the other packs written ("3:30 ((3:50))"): lanePaceFromNotes needs all three and
  // would hand that pack ❶'s pace.
  const [two, three] = [IN_ONE.exec(s)?.[1], IN_TWO.exec(s)?.[1]];
  const alone = !!two !== !!three;
  return {
    g1: lanePaceFromNotes(s, 1),
    g2: lanePaceFromNotes(alone && two ? two : s, 2),
    g3: lanePaceFromNotes(alone && three ? three : s, 3),
  };
}

export function formatPaceCell(step: WorkoutStep): string {
  const [one, two, three] = stepPaceTokens(step);
  // "3:50 ((4:10))" reads as if pack 2 has no pace. It runs as pack 1, and the cell says so (and is read back the same).
  return joinGroupPaces(one && !two !== !three ? [one, two || one, three || one] : [one, two, three]);
}

// ── rows ⇄ workouts ──────────────────────────────────────────────────────────

const isRest = (s: WorkoutStep) => s.type === 'rest' || s.type === 'recovery';

/** Can this one step be one row's work part (no children, a pace or none, no HR, no range)? */
function plainStep(s: WorkoutStep): boolean {
  return !s.repeatSteps?.length && !s.repeatCount && s.targetType !== 'heart_rate' && s.durationMaxValue == null
    && !s.group2HeartRate && !s.group3HeartRate;
}

function stepToRow(step: WorkoutStep, base: { day: number; name: string; src: number }): PlanRow | null {
  if (step.repeatCount && step.repeatSteps?.length) {
    const [work, rest, ...more] = step.repeatSteps;
    if (more.length || !plainStep(work) || (rest && (!plainStep(rest) || !isRest(rest) || formatPaceCell(rest)))) return null;
    return {
      ...base, type: work.type, reps: step.repeatCount, duration: formatDuration(work), pace: formatPaceCell(work),
      rest: rest ? formatDuration(rest) || 'פתוח' : '', notes: work.notes ?? '',
    };
  }
  if (!plainStep(step)) return null;
  return { ...base, type: step.type, reps: null, duration: formatDuration(step), pace: formatPaceCell(step), rest: '', notes: step.notes ?? '' };
}

/** The loaded week as rows. A session the table can't express becomes locked rows. */
export function workoutsToRows(workouts: ParsedWorkout[]): PlanRow[] {
  const rows: PlanRow[] = [];
  workouts.forEach((w, src) => {
    const base = { day: w.dayOfWeek, name: w.name ?? '', src };
    const mine = (w.steps ?? []).map((s) => stepToRow(s, base));
    if (!mine.length) {
      rows.push({ ...emptyRow(w.dayOfWeek, base.name), src, notes: w.description ?? '' });
    } else if (mine.some((r) => r === null)) {
      rows.push(...(w.steps ?? []).map((s) => ({
        ...emptyRow(w.dayOfWeek, base.name), src, locked: true, type: s.type,
        reps: s.repeatCount ?? null, duration: formatDuration(s), pace: plainStep(s) ? formatPaceCell(s) : '', notes: s.notes ?? '',
      })));
    } else {
      rows.push(...(mine as PlanRow[]).map((r, i) => ({ ...r, at: i })));
    }
  });
  return rows;
}

/** One row's step(s), numbered from `order`. */
export function rowToStep(row: PlanRow, order: number): WorkoutStep {
  const d = parseDuration(row.duration) ?? { durationType: 'open' as const };
  const p = parsePaceCell(row.pace);
  const work: WorkoutStep = { order: row.reps ? 1 : order, type: row.type, durationType: d.durationType, targetType: 'no_target' };
  if (d.durationValue) work.durationValue = d.durationValue;
  if (p.g1) {
    work.targetType = 'pace';
    work.targetPaceMinPerKm = p.g1.min;
    work.targetPaceMaxPerKm = p.g1.max;
    const same = (b: Band | null) => !b || (b.min === p.g1!.min && b.max === p.g1!.max);
    if (!same(p.g2) || !same(p.g3)) {
      work.group2Pace = p.g2 ?? p.g1;
      work.group3Pace = p.g3 ?? p.g1;
    }
  }
  const notes = [row.notes.trim(), !p.g1 && row.pace.trim() ? row.pace.trim() : ''].filter(Boolean).join(' · ');
  if (notes) work.notes = notes;
  if (!row.reps) return work;
  const repeatSteps: WorkoutStep[] = [work];
  if (row.rest.trim()) {
    const r = parseDuration(row.rest) ?? { durationType: 'open' as const };
    repeatSteps.push({ order: 2, type: 'recovery', durationType: r.durationType, ...(r.durationValue ? { durationValue: r.durationValue } : {}), targetType: 'no_target' });
  }
  return { order, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: row.reps, repeatSteps };
}

/** Which stored steps this row's steps are. */
function rowOrigin(row: PlanRow, stored: WorkoutStep[]): StepOrigin {
  const s = row.at == null ? undefined : stored[row.at];
  if (!s) return { from: null, ...(row.reps ? { inner: [{ from: null }, { from: null }] } : {}) };
  const i = row.at!;
  const block = !!s.repeatSteps?.length;
  const work = block ? [i, 0] : [i];
  if (!row.reps) return { from: work };
  return { from: block ? [i] : null, inner: [{ from: work }, { from: block && s.repeatSteps![1] ? [i, 1] : null }] };
}

/** Comparable form of a row (src / at / locked aside). */
const rowKey = (r: PlanRow) => JSON.stringify([r.day, r.name.trim(), r.type, r.reps ?? null, r.duration.trim(), r.pace.trim(), r.rest.trim(), r.notes.trim()]);

/** Derived fields the server recomputes (normalizeParsedWorkouts on publish) — dropped from an edited session. */
const DERIVED: (keyof ParsedWorkout)[] = ['expectedDistanceM', 'expectedDurationSec', 'distanceToleranceM', 'activityNameTokens', 'clipboardImageUrl', 'clipboardText', 'distanceMinKm', 'distanceMaxKm', 'autoFixes'];

/**
 * Rows back into the week body. Consecutive rows with the same source, day and name are one
 * session. A session whose rows equal the rows it was loaded as is the ORIGINAL object (rule 1);
 * a locked session is always the original (rule 2); in anything else what was changed is written on it,
 * keeping the original's own fields (workoutName, description, partKind, optional…) but not the
 * derived matcher hints, and not its key when it moved to another day.
 */
export function rowsToWorkouts(rows: PlanRow[], original: ParsedWorkout[]): ParsedWorkout[] {
  const loaded = workoutsToRows(original);
  const groups: PlanRow[][] = [];
  for (const r of rows) {
    const last = groups[groups.length - 1];
    const prev = last?.[last.length - 1];
    if (prev && prev.src === r.src && prev.day === r.day && prev.name.trim() === r.name.trim()) last.push(r);
    else groups.push([r]);
  }
  const used = new Set<number>();
  const out: ParsedWorkout[] = [];
  for (const g of groups) {
    const src = g[0].src;
    const orig = src != null && !used.has(src) ? original[src] : undefined;
    const was = orig ? loaded.filter((r) => r.src === src) : [];
    if (orig && src != null) {
      const locked = was.some((r) => r.locked);
      if (locked || (was.length === g.length && was.every((r, i) => rowKey(r) === rowKey(g[i])))) {
        used.add(src);
        out.push(locked && g[0].day !== orig.dayOfWeek ? { ...orig, dayOfWeek: g[0].day } : orig);
        continue;
      }
    }
    const kept = new Set(orig?.steps?.length ? was.map(rowKey) : []); // an open step with no words is a row too
    // A rest day is one row whose note is the day's own text: without a length it is still a rest day.
    const restDay = !!orig && !orig.steps?.length && !g[0].duration.trim() && !g[0].pace.trim() && !g[0].reps;
    const real = (restDay ? g.slice(1) : g).filter((r) => r.duration.trim() || r.pace.trim() || r.notes.trim() || r.reps || kept.has(rowKey(r)));
    if (!real.length && !orig) continue; // an empty typed row is not a session
    const w: ParsedWorkout = { ...(orig ?? {}), dayOfWeek: g[0].day, name: g[0].name.trim() || `אימון יום ${DAY_HE[g[0].day]}`, steps: real.map((r, i) => rowToStep(r, i + 1)) } as ParsedWorkout;
    // A row shows less than its step holds: only what was changed in it is written on the stored step.
    const stored = src != null ? original[src]?.steps : undefined;
    if (stored?.length) w.steps = carrySteps(stored, loaded.filter((r) => r.src === src).map((r, i) => rowToStep(r, i + 1)), w.steps, real.map((r) => rowOrigin(r, stored)));
    if (restDay) { if (g[0].notes.trim()) w.description = g[0].notes.trim(); else delete w.description; }
    for (const k of DERIVED) delete (w as unknown as Record<string, unknown>)[k];
    if (orig && orig.dayOfWeek !== w.dayOfWeek) { delete w.workoutKey; delete w.partIndex; delete w.dayPlace; delete w.partCount; }
    if (orig && orig.name !== w.name) delete w.workoutName;
    if (src != null) used.add(src);
    out.push(w);
  }
  // Nothing was changed: the week keeps the order it is stored in.
  if (out.length === original.length && out.every((w, i) => w === original[i])) return out;
  return out.sort((a, b) => a.dayOfWeek - b.dayOfWeek);
}

// ── paste from Excel / Google Sheets ─────────────────────────────────────────

/** Tab-separated text as cells. Handles Sheets' quoted cells ("a\nb", "say ""hi"""). */
export function splitTsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); out.push(row); }
  return out.filter((r) => r.some((c) => clean(c)));
}

export type Column = 'day' | 'name' | 'type' | 'reps' | 'duration' | 'pace' | 'rest' | 'notes';
/** The order a header-less paste is read in — the table's own column order. */
export const DEFAULT_COLUMNS: Column[] = ['day', 'name', 'type', 'reps', 'duration', 'pace', 'rest', 'notes'];
const HEADER_ALIASES: Record<Column, RegExp> = {
  day: /^(יום|day|תאריך|date)$/,
  name: /^(אימון|שם|שם האימון|session|workout|name)$/,
  type: /^(סוג|type|שלב)$/,
  reps: /^(חזרות|reps|x|×)$/,
  duration: /^(משך|מרחק|זמן|duration|distance|time)$/,
  pace: /^(קצב|קצבים|pace|paces)$/,
  rest: /^(מנוחה|rest|התאוששות)$/,
  notes: /^(הערות|הערה|notes|note)$/,
};

function headerColumns(cells: string[]): Column[] | null {
  const cols = cells.map((c) => {
    const s = clean(c).toLowerCase().replace(/["'׳״]/g, '');
    return (Object.keys(HEADER_ALIASES) as Column[]).find((k) => HEADER_ALIASES[k].test(s)) ?? null;
  });
  return cols.filter(Boolean).length >= 2 ? (cols as Column[]) : null;
}

export interface PasteResult { rows: PlanRow[]; skipped: number[] }

/**
 * Pasted spreadsheet text → rows. A header row (יום / אימון / קצב …) maps the columns in any
 * order; without one the table's own order is used. A blank day or name repeats the row above
 * (merged cells come through blank). A row whose day can't be read is skipped and its 1-based
 * line returned. "10×400" in the duration cell fills reps when the reps cell is empty.
 */
export function parsePastedRows(text: string, weekStart?: string, startDay = 0): PasteResult {
  const lines = splitTsv(text);
  if (!lines.length) return { rows: [], skipped: [] };
  const header = headerColumns(lines[0]);
  const cols = header ?? DEFAULT_COLUMNS;
  const body = header ? lines.slice(1) : lines;
  const rows: PlanRow[] = [];
  const skipped: number[] = [];
  let day: number | null = startDay;
  let name = '';
  body.forEach((cells, i) => {
    const get = (c: Column) => { const j = cols.indexOf(c); return j >= 0 ? clean(cells[j]) : ''; };
    const dayCell = get('day');
    if (dayCell) {
      const d = parseDay(dayCell, weekStart);
      if (d === null) { skipped.push(i + 1 + (header ? 1 : 0)); return; }
      if (d !== day) name = '';
      day = d;
    }
    if (get('name')) name = get('name');
    let reps = parseReps(get('reps'));
    let duration = get('duration');
    const times = duration.match(/^(\d+)\s*[x×*]\s*(.+)$/i);
    if (times && !reps) { reps = parseReps(times[1]); duration = times[2].trim(); }
    rows.push({
      day: day ?? 0, name, type: parseStepType(get('type')) ?? (reps ? 'interval' : 'active'), reps,
      duration, pace: get('pace'), rest: reps ? get('rest') : '', notes: [get('notes'), !reps && get('rest') ? `מנוחה ${get('rest')}` : ''].filter(Boolean).join(' · '),
      src: null,
    });
  });
  return { rows, skipped };
}

/** A cell the table should flag (red border). unreadCells says which of them stop a save. */
export function rowProblems(r: PlanRow): ('duration' | 'pace' | 'rest')[] {
  const bad: ('duration' | 'pace' | 'rest')[] = [];
  if (parseDuration(r.duration) === null) bad.push('duration');
  if (r.pace.trim() && /\d:\d{2}/.test(r.pace) && !parsePaceCell(r.pace).g1) bad.push('pace');
  if (r.rest.trim() && r.rest.trim() !== 'פתוח' && parseDuration(r.rest) === null) bad.push('rest');
  return bad;
}

/**
 * The cells that stop a save, for its message. Saved, an unreadable duration would be a step with no length, and
 * the typed "1:75" can't go to the note: readers of notes take m:ss there as a pace. A pace stops it only for
 * impossible seconds; any other flagged pace ("(3:40)", no pack ❶) can come from a loaded week and still saves.
 */
export function unreadCells(rows: PlanRow[]): { name: string; field: 'duration' | 'pace' | 'rest'; text: string }[] {
  return rows.filter((r) => !r.locked).flatMap((r) => rowProblems(r)
    .filter((field) => field !== 'pace' || /\d:[6-9]\d/.test(r.pace))
    .map((field) => ({ name: r.name.trim(), field, text: r[field].trim() })));
}

/** A whole workout into the table, after what its day already has. It is kept as it came: the table's rows point at it in `original`. */
export function withWorkout(rows: PlanRow[], original: ParsedWorkout[], w: ParsedWorkout): { rows: PlanRow[]; original: ParsedWorkout[] } {
  const all = [...original, w];
  const mine = workoutsToRows(all).filter((r) => r.src === original.length);
  let at = rows.length;
  while (at > 0 && rows[at - 1].day > w.dayOfWeek) at -= 1;
  return { rows: [...rows.slice(0, at), ...mine, ...rows.slice(at)], original: all };
}
