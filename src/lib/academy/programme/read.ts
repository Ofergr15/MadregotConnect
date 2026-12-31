/** Reads one programme (drawing 156): a photo is copied into text first, and every text is taken apart by level and by day. */
import { EmptyParseError, ParseTimeoutError, REST_DAY_RE, parseWorkoutPlan, readDays } from '@/lib/ai/parser';
import { transcribeLevels } from '@/lib/ai/transcribe';
import { unreadableFile } from '@/lib/ai/media-type';
import type { ParsedWorkout } from '@/lib/ai/types';
import { errorCode } from '@/lib/errors/swallowed';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { TimeoutError, withTimeout } from '@/lib/with-timeout';
import type { LineReader } from '../line-reader';
import { saveDraftDoc, type Db, type DraftRow, type LevelDraft, type ProgrammeDoc } from './draft';
import { groupDays, withGroupMarks } from './group-marks';
import { onePace, questionsOf, withoutUnreadKm } from './questions';
import { UNREAD_KM, daysToRead, forAllLevels, oneDayALine, splitLevels, type DayText } from './text';

/** A plan was read, and no level is named in it: it is not known whose it is. */
export class NoLevelsError extends Error { constructor() { super('no levels in the plan'); this.name = 'NoLevelsError'; } }

/** Days that need the model at the same time. */
const AT_ONCE = 6;
/** All of it, inside the route's 300 s. */
const ALL_MS = 280_000;

type DayRead = { workouts: ParsedWorkout[]; questions: LevelDraft['questions']; marks: LevelDraft['marks'] } | null;

/** One day of one level. null = nothing was read in it. */
async function readDay(day: DayText, reader?: LineReader): Promise<DayRead> {
  let plan;
  try { plan = await parseWorkoutPlan({ text: day.text, asWritten: true }, undefined, reader); }
  catch (e) { if (e instanceof EmptyParseError) return null; throw e; }
  const out: NonNullable<DayRead> = { workouts: [], questions: [], marks: [] };
  for (const [i, read] of plan.workouts.entries()) {
    const was = read.partIndex ?? i + 1, partIndex = i + 1;
    const { workoutKey: _k, partCount: _c, dayUnsure: _u, ...kept } = read;
    void _k; void _c; void _u;
    const w: ParsedWorkout = { ...kept, dayOfWeek: day.day, partIndex, steps: onePace(kept.steps ?? []) };
    const mine = <T extends { dayOfWeek: number; partIndex: number }>(list: T[] | undefined) => (list ?? []).filter((x) => x.dayOfWeek === read.dayOfWeek && x.partIndex === was);
    out.workouts.push(w);
    out.questions.push(...questionsOf(w, { rests: mine(plan.restsNotWritten), text: day.text }));
    out.marks.push(...mine(plan.notWritten).flatMap((n) => n.parts.map((kind) => ({ kind, dayOfWeek: day.day, partIndex }))));
  }
  if (day.said === null) return out;
  // The number that is not legible: exactly one step stands for it, or the day is not taken as read.
  const at = out.workouts.map(withoutUnreadKm);
  const hit = at.findIndex(Boolean);
  if (hit < 0 || at.filter(Boolean).length > 1) return null;
  const w = at[hit]!;
  out.workouts[hit] = w;
  out.questions = [...out.questions.filter((q) => q.partIndex !== w.partIndex), ...questionsOf(w, { rests: [], text: day.text, said: day.said }),
    ...out.questions.filter((q) => q.partIndex === w.partIndex && q.kind === 'rest' && !q.inSet)];
  return out;
}

/** The days of one level together. Two texts of one day are its first and second workout, and what is asked of them moves along. */
function joined(days: DayRead[]): Pick<LevelDraft, 'base' | 'questions' | 'marks'> {
  const base: ParsedWorkout[] = [], questions: LevelDraft['questions'] = [], marks: LevelDraft['marks'] = [];
  for (const d of days) {
    if (!d?.workouts.length) continue;
    const by = base.filter((w) => w.dayOfWeek === d.workouts[0].dayOfWeek).length;
    const moved = <T extends { partIndex?: number }>(x: T): T & { partIndex: number } => ({ ...x, partIndex: (x.partIndex ?? 1) + by });
    base.push(...d.workouts.map(moved));
    questions.push(...d.questions.map(moved).map((q) => ({ ...q, id: q.id.replace(/^(\w+\.\d)\.\d+\./, `$1.${q.partIndex}.`) })));
    marks.push(...d.marks.map(moved));
  }
  return { base: normalizeWorkoutParts({ workouts: base.sort((a, b) => a.dayOfWeek - b.dayOfWeek) }).workouts, questions, marks };
}

export async function readProgramme(text: string, levels: number[], reader?: LineReader): Promise<Pick<ProgrammeDoc, 'levels' | 'unknown'>> {
  const { parts, common } = splitLevels(text);
  if (!parts.length) throw new NoLevelsError();
  const all = forAllLevels(common);
  // One text for several levels is read once.
  const texts = parts.map((p) => {
    const { days, before } = readDays(oneDayALine(p.text));
    return { levels: p.levels, text: p.text, ...daysToRead(days, before, all, (t) => REST_DAY_RE.test(t)) };
  });
  const jobs = texts.flatMap((t, i) => t.read.map((day, n) => ({ i, n, day })));
  const got: DayRead[][] = texts.map(() => []);
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) got[j.i][j.n] = await readDay(j.day, reader);
  }));
  const read = texts.map((t, i): LevelDraft => {
    const days = got[i];
    return {
      ...joined(days), answers: {},
      notRead: [...all.notRead, ...t.notRead, ...t.read.filter((_, n) => !days[n]).map((d) => (d.said === null ? d.text : d.text.replace(`${UNREAD_KM} ק״מ`, d.said)))],
    };
  });
  if (!read.some((l) => l.base.length)) throw new EmptyParseError();
  const out: Pick<ProgrammeDoc, 'levels' | 'unknown'> = { levels: {}, unknown: [] };
  texts.forEach((t, i) => t.levels.forEach((level) => {
    const copy = structuredClone(read[i]);
    // A level that is named twice: neither is chosen over the other, the second is asked about.
    if (levels.includes(level) && !out.levels[level]) out.levels[level] = copy;
    else out.unknown.push({ id: `u${out.unknown.length + 1}`, name: String(level), text: t.text, plan: copy, placedIn: null, leftOut: false });
  }));
  return out;
}

const codeOf = (err: unknown): string => {
  const e = err as { status?: number; message?: string } | null;
  return err instanceof NoLevelsError ? 'no_levels' : err instanceof EmptyParseError ? 'empty_parse' : err instanceof ParseTimeoutError ? 'parse_timeout'
    : unreadableFile(err)?.code ?? (/credit balance/i.test(e?.message ?? '') ? 'insufficient_credits' : e?.status === 429 || e?.status === 529 ? 'rate_limited' : 'parse_failed');
};

/** Runs after the reply. Never throws: what went wrong is in the row. A draft that was started over meanwhile stays as it is. */
export async function runReading(db: Db, row: DraftRow, input: { text?: string; image?: string }, levels: number[], reader?: LineReader): Promise<void> {
  let source = row.result.source;
  try {
    const work = (async () => {
      const text = input.image ? await transcribeLevels(input.image) : input.text ?? '';
      source = { ...source, text };
      return readProgramme(text, levels, reader);
    })();
    const read = await withTimeout(work, ALL_MS, 'academy programme').catch((e) => { throw e instanceof TimeoutError ? new ParseTimeoutError() : e; });
    const days = await groupDays(db);
    const mark = (l: LevelDraft): LevelDraft => ({ ...l, base: withGroupMarks(l.base, days) });
    await saveDraftDoc(db, row, {
      ...row.result, source, groupDays: days,
      levels: Object.fromEntries(Object.entries(read.levels).map(([n, l]) => [n, mark(l)])), unknown: read.unknown.map((u) => ({ ...u, plan: mark(u.plan) })),
    }, 'done');
  } catch (err) {
    const code = codeOf(err);
    if (code === 'parse_failed') reportRouteError('academy-programme', err, { code: errorCode(err) }, 500);
    await saveDraftDoc(db, row, { ...row.result, source }, 'failed', code).catch((e) => console.error('[academy/programme] a failed reading is not written down:', errorCode(e)));
  }
}
