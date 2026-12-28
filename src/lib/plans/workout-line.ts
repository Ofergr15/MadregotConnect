import type { WorkoutStep } from '@/lib/ai/types';
import { ltr } from '@/lib/bidi';
import { joinGroupPaces, stepPaceTokens } from '@/lib/garmin/pace';
import { durationRangeFromNotes } from '@/lib/workout-duration';
import { isProseStep, isRestStep, stepQualifier, type StepUnits } from './step-display';
import { sessionFrame, sessionHeadline, sessionMainItem, type FrameLabels } from './session-summary';
import { sessionTitleParts } from './week-summary';
import { ladderPaces, type ShapeItem } from './workout-shape';

/**
 * A workout's steps in words, for every page that only READS them. The twin of the app's
 * Core/Club/WorkoutLine.swift: same rules, same words, same five examples in both test files.
 *
 * Not for a name that is saved, a text that is sent, or what a watch shows: those keep
 * `stepMetric` / `sessionHeadline` / `workoutSummary`, because they are compared with what is stored.
 */

export interface LineWords extends StepUnits {
  warmup: string; cooldown: string; rest: string; recovery: string; run: string;
  /** An interval with no length. */
  rep: string;
  /** How an open step ends, after its word: "התאוששות עד לחיצה על הקפה". */
  open: string;
  /** The same alone, beside the step's name. */
  openAlone: string;
  /** Alone, for a distance or a time whose number is missing. That is not an open step. */
  noAmount: string;
  /** "4:20" → "4:20 לק״מ". */
  pace: (clock: string) => string;
}

type T = (key: string, values?: Record<string, string>) => string;

/** `t` = workoutEditor: the words the editor itself writes. */
export function lineWords(t: T, units: StepUnits): LineWords {
  return {
    ...units,
    warmup: t('stepWarmup'), cooldown: t('stepCooldown'), rest: t('stepRest'), recovery: t('stepRecovery'),
    run: t('stepActive'), rep: t('stepRep'), open: t('lineOpen'), openAlone: t('stepOpen'), noAmount: t('stepNoAmount'), pace: (p) => t('linePace', { p }),
  };
}

export interface LineStep {
  kind?: string;
  metres?: number;
  seconds?: number;
  /** The far end of a time that is a range. */
  top?: number;
  /** It ends at the lap button, and the line says so. A length that is missing is not that. */
  isOpen?: boolean;
  /** A word of its own in place of the kind's. */
  name?: string;
  /** The coach's words after the length. */
  said?: string;
  /** Without its unit: "4:20", "3:50-4:00", "3:30 (3:40) ((3:50))". */
  pace?: string;
  times?: number;
  inner?: LineStep[];
  /** What the line does not show. Steps that read the same and differ here are never one "2 ×". */
  aim?: string;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const minutes = (sec: number) => (sec % 60 === 0 ? String(sec / 60) : clock(sec));
const as = (n: string, apart: boolean) => (apart ? ltr(n) : n);

/** "400 מ׳", "1 ק״מ", "1.5 ק״מ", "1550 מ׳"; from 10 km up, to a tenth ("21.1 ק״מ"). */
export function metresText(v: number, u: StepUnits, apart = false): string {
  const m = Math.round(v);
  const far = m >= 1000 && (m % 100 === 0 || m >= 10_000);
  return far ? `${as(String(Math.round(m / 100) / 10), apart)} ${u.km}` : `${as(String(m), apart)} ${u.m}`;
}

/** "45 שנ׳", "1:30 דק׳", "40–50 דק׳". */
export function timeText(v: number, u: StepUnits, to?: number, apart = false): string {
  const sec = Math.round(v);
  const top = to === undefined ? 0 : Math.round(to);
  if (top <= sec) return sec < 60 ? `${as(String(sec), apart)} ${u.sec}` : `${as(minutes(sec), apart)} ${u.min}`;
  if (sec < 60 && top >= 60) return `${timeText(sec, u)} – ${timeText(top, u)}`;
  if (top < 60) return `${ltr(`${sec}–${top}`)} ${u.sec}`;
  const [a, b] = [minutes(sec), minutes(top)];
  return `${ltr(`${a}${/:/.test(a + b) ? '-' : '–'}${b}`)} ${u.min}`;
}

/** '' = the step has no length. */
export function lengthText(s: LineStep, u: StepUnits, apart = false): string {
  if (s.metres) return metresText(s.metres, u, apart);
  if (s.seconds) return timeText(s.seconds, u, s.top, apart);
  return '';
}

function kindWord(kind: string | undefined, w: LineWords): string {
  switch (kind) {
    case 'warmup': return w.warmup;
    case 'cooldown': return w.cooldown;
    case 'interval': return w.rep;
    case 'rest': return w.rest;
    case 'recovery': return w.recovery;
    default: return w.run;
  }
}

/** One step, or a whole repeat, in one line. Without `pace` the page draws the paces by itself. */
export function workoutLine(s: LineStep, w: LineWords, opts: { pace?: boolean } = {}): string {
  if (s.inner?.length) {
    const times = s.times ?? 1;
    const each = s.inner.map((x) => workoutLine(x, w, opts)).join(' + ');
    if (times <= 1) return each;
    const only = s.inner.length === 1 ? s.inner[0] : null;
    if (only && isBare(only, !!opts.pace)) {
      const size = lengthText(only, w, true);
      if (size) return `${times} × ${size}`;
    }
    return `${times} × (${each})`;
  }
  const size = lengthText(s, w);
  return [
    s.name ?? (!size || s.kind !== 'interval' ? kindWord(s.kind, w) : ''),
    size || (s.isOpen ? w.open : ''),
    s.said,
    opts.pace && s.pace ? w.pace(ltr(s.pace)) : '',
  ].filter(Boolean).join(' ');
}

/** The work alone, with nothing said about it, needs no brackets: "6 × 1 ק״מ". */
function isBare(s: LineStep, pace: boolean): boolean {
  return !['warmup', 'cooldown', 'rest', 'recovery'].includes(s.kind ?? '')
    && !s.name && !s.said && !(pace && s.pace) && !s.inner?.length;
}

interface Block { times: number; parts: LineStep[]; aim: string }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isLoose = (b: Block) => b.times === 1 && b.parts.length === 1 && !b.aim;

/** A block that comes again and again is one repeat, also when its two steps are written out each time. */
export function mergedSteps(steps: LineStep[]): LineStep[] {
  const out: Block[] = [];
  for (const s of steps) {
    add(s.inner?.length
      ? { times: Math.max(1, s.times ?? 1), parts: mergedSteps(s.inner), aim: s.aim ?? '' }
      : { times: 1, parts: [s], aim: '' }, out);
  }
  return out.map((b) => (b.times === 1 && b.parts.length === 1 ? b.parts[0] : { times: b.times, inner: b.parts, aim: b.aim }));
}

function add(b: Block, out: Block[]) {
  const last = out.at(-1);
  if (last && last.aim === b.aim && same(last.parts, b.parts)) { last.times += b.times; return; }
  out.push(b);
  if (out.length < 3 || !isLoose(b)) return;
  const first = out[out.length - 2];
  const before = out[out.length - 3];
  if (!isLoose(first)) return;
  const pair = [...first.parts, ...b.parts];
  if (!before.aim && same(before.parts, pair)) {
    out.splice(-2);
    before.times += 1;
  } else if (out.length >= 4 && isLoose(before)) {
    const start = out[out.length - 4];
    if (isLoose(start) && same([...start.parts, ...before.parts], pair)) out.splice(-4, 4, { times: 2, parts: pair, aim: '' });
  }
}

// ── A plan's step ───────────────────────────────────────────────────────────────────

/** Ends at the lap button: `open`, or `lap_button` as some stored steps have it. */
const isOpenStep = (s: WorkoutStep): boolean => ['open', 'lap_button'].includes(s.durationType);

const ONLY_CLOCKS = /^\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?$/;
/** Nobody runs a kilometre faster than 2:30: "1:20" beside 400 m is the time of the rep. */
const FASTEST_PACE_SEC = 150;
const isPaceNote = (note: string): boolean => ONLY_CLOCKS.test(note)
  && note.split(/\s*[-–]\s*/).every((c) => { const [m, s] = c.split(':').map(Number); return m * 60 + s >= FASTEST_PACE_SEC; });

/** A stored step for `workoutLine`. The note is said only where it adds to the length and the pace. */
export function toLineStep(s: WorkoutStep): LineStep {
  const aim = JSON.stringify([s.targetType, s.targetZone, s.targetPaceMinPerKm, s.targetPaceMaxPerKm, s.group2Pace, s.group3Pace,
    s.targetHrMinPct, s.targetHrMaxPct, s.group2HeartRate, s.group3HeartRate, s.notes ?? '']);
  if (s.repeatSteps?.length) return { kind: s.type, times: Math.max(1, s.repeatCount ?? 1), inner: s.repeatSteps.map(toLineStep), aim };
  const note = stepQualifier(s);
  const own = joinGroupPaces(stepPaceTokens(s));
  // With a pace of its own, a clock left in the note is something else, and is said.
  const written = !own && !isRestStep(s) && isPaceNote(note);
  const pace = (own || (written ? note : '')).replace(/\s*–\s*/g, '-');
  const range = s.durationType === 'time' && s.durationValue
    ? (s.durationMaxValue && s.durationMaxValue > s.durationValue ? { min: s.durationValue, max: s.durationMaxValue } : durationRangeFromNotes(s.notes))
    : null;
  const prose = isProseStep(s);
  const one: LineStep = {
    kind: s.type, aim,
    ...(prose
      // "70-80 דק׳ קל" is the whole step; "הליכה" is not, and its end is still the lap button.
      ? (note && !written && (/\d/.test(note) || !isOpenStep(s)) ? { name: note } : { isOpen: isOpenStep(s), ...(note && !written ? { said: note } : {}) })
      : { ...(s.durationType === 'distance' ? { metres: s.durationValue } : range && range.min !== range.max ? { seconds: range.min, top: range.max } : { seconds: s.durationValue }),
        ...(note && !written ? { said: note } : {}) }),
    ...(pace ? { pace } : {}),
  };
  return (s.repeatCount ?? 1) > 1 ? { kind: s.type, times: s.repeatCount, inner: [one] } : one;
}

/** The step's length alone, beside its name: "1 ק״מ", "עד לחיצה על הקפה", "חסרה כמות" (not where the note holds the amount). */
export function stepLength(s: WorkoutStep, u: StepUnits & { openAlone?: string; noAmount?: string }): string {
  const size = lengthText(toLineStep({ ...s, repeatCount: undefined, repeatSteps: undefined }), u);
  if (size) return size;
  return (isOpenStep(s) ? u.openAlone : /\d/.test(s.notes ?? '') ? '' : u.noAmount) ?? '';
}

/** For a row that does not print the step's name: with no length it says that name ("התאוששות עד לחיצה על הקפה", "מנוחה"), if no note does. */
export function rowLength(s: WorkoutStep, w: LineWords): string {
  const one = toLineStep({ ...s, repeatCount: undefined, repeatSteps: undefined });
  return lengthText(one, w) || (one.isOpen || !stepQualifier(s) ? workoutLine({ kind: one.kind, isOpen: one.isOpen }, w) : '');
}
const onlyLength = (s: WorkoutStep, { km, m, sec, min }: StepUnits) => stepLength(s, { km, m, sec, min });

/** A line of several Hebrew parts reads from the right wherever it stands, also in a cell that is kept left to right. */
function together(parts: string[], w: LineWords): string {
  const text = parts.filter(Boolean).join(' · ');
  return parts.length > 1 && /[\u0590-\u05FF]/.test(w.km) ? `\u2067${text}\u2069` : text;
}

/** The whole session: every step with its pace. */
export function sessionLine(steps: WorkoutStep[], w: LineWords): string {
  return together(steps.map((s) => workoutLine(toLineStep(s), w, { pace: true })), w);
}

function worked(s: LineStep): LineStep | null {
  if (s.kind === 'rest' || s.kind === 'recovery') return null;
  if (!s.inner?.length) return s.metres || s.seconds || s.isOpen || s.name ? s : null;
  const inner = s.inner.map(worked).filter((x): x is LineStep => !!x);
  return inner.length ? { ...s, inner, aim: '' } : null;
}

/** The session with its rests left out. Lines that read the same and are not (three times 1 km at rising paces) each say their pace. */
export function foldedLine(steps: WorkoutStep[], w: LineWords): string {
  const blocks = mergedSteps(steps.map(toLineStep).map(worked).filter((x): x is LineStep => !!x));
  const bare = blocks.map((b) => workoutLine(b, w));
  return together(blocks.map((b, i) => (bare.filter((x) => x === bare[i]).length > 1 ? workoutLine(b, w, { pace: true }) : bare[i])), w);
}

/**
 * One block of a session, to read. `sessionHeadline` counts sets that differ only in pace as one ("3 × 1 ק״מ"), and it is
 * the name that is saved, so it stays; here such sets are each said with their pace.
 */
function readItem(item: ShapeItem, w: LineWords): string {
  if (item.kind === 'step') return sessionHeadline([item.step], w, onlyLength);
  const paces = ladderPaces(item.steps);
  if (new Set(paces).size < 2) return sessionHeadline(item.steps, w, onlyLength);
  return together(item.steps.map((s, i) =>
    [sessionHeadline([s], w, onlyLength), paces[i] && w.pace(ltr(paces[i].replace(/–/g, '-')))].filter(Boolean).join(' ')), w);
}

/** The block the session is built on. */
export function readHeadline(steps: WorkoutStep[], w: LineWords): string {
  const item = sessionMainItem(steps);
  return item ? readItem(item, w) : '';
}

/** What frames it, in the small line under it. */
export const readFrame = (steps: WorkoutStep[], labels: FrameLabels, w: LineWords): string => sessionFrame(steps, labels, (item) => readItem(item, w));

/** The headline and what the coach's name adds. That name may be the saved headline itself, so it is compared as saved. */
export function readTitle(steps: WorkoutStep[], name: string, dayNames: string[], w: LineWords): string {
  const saved = sessionHeadline(steps, w);
  const title = sessionTitleParts(saved, name, dayNames);
  return saved ? readHeadline(steps, w) + title.slice(saved.length) : title;
}
