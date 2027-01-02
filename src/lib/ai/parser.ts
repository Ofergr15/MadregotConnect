import { dropEmptyPacks } from './splitGroups';
import Anthropic from '@anthropic-ai/sdk';
import { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from './types';
import { numberSteps } from './step-order';
import { onePractice, onePracticeWeek } from '@/lib/plans/one-practice';
import { WORKOUT_PARSER_SYSTEM_PROMPT } from './prompt';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { settleDays } from '@/lib/plans/bad-day';
import type { LineReader } from '@/lib/academy/line-reader';
import { hasRunning, parseClubText, workoutTitle } from '@/lib/day-session/workout';
import { israelNow } from '@/lib/utils';
import { sdkMaxRetries } from '@/lib/http/retry';
import { readableType } from './media-type';
import { daysReader, type DaySoFar } from './finished-days';
import { asWritten, asWrittenPrompt, sayNotWritten } from './as-written';

// Re-exported from its old home: the normalizer moved to lib/plans so the READ
// paths (matching, adherence) can use it without pulling the Anthropic client in.
export { normalizeWorkoutParts };

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
  // Same as the SDK default (2); named so every service's retry count lives in lib/http/retry.ts.
  maxRetries: sdkMaxRetries('anthropic'),
});

/**
 * The model returned well-formed JSON with no workouts in it — the document was
 * unreadable, blank, or not a training plan. Carries a `code` so the API routes
 * can answer 422 with a real explanation rather than a generic 500.
 */
export class EmptyParseError extends Error {
  readonly code = 'empty_parse';
  constructor() {
    super('No workouts could be read from this plan.');
    this.name = 'EmptyParseError';
  }
}

/**
 * The read ran out of wall-clock before Vercel's 300 s function ceiling. Thrown
 * by our own deadline so the route can answer with a real explanation instead of
 * the platform killing the function mid-stream (a bare 504 with no body).
 */
export class ParseTimeoutError extends Error {
  readonly code = 'parse_timeout';
  constructor() {
    super('Reading this plan took too long. Try again, or split the PDF into fewer pages.');
    this.name = 'ParseTimeoutError';
  }
}

/** Whole-parse budget (both attempts), kept well inside maxDuration = 300 on the routes. */
export const PARSE_DEADLINE_MS = 270_000;
/** A retry with less than this left would just be killed by the deadline — skip it. */
export const MIN_RETRY_MS = 60_000;

// --- Claude AI parser (for images/PDFs, or complex text fallback) ---

// Time units the coach uses in notes (Hebrew + English). Presence of these is a
// strong signal that a duration is genuinely time-based, not a distance.
export const TIME_UNIT_RE = /דקות|דק['׳]|שנ['׳]|שניות|שעות|שעה|\bmin\b|minute|\bhour\b|\bhr\b/i;
// Distance units.
export const DIST_UNIT_RE = /ק["״']?\s*מ|קמ|קילומטר|\bkm\b|kilometer|מטר|מ['׳]/i;

/**
 * The coach's notes are the source of truth for pace (the prompt tells the model
 * to preserve them character-for-character). The model sometimes writes a
 * slightly-off NUMBER into targetPace* while keeping the right text in notes
 * (e.g. notes "4:40 – 5:30" but targetPaceMin 270 = 4:30). Re-derive the Group ❶
 * pace from the leading pace token in the notes so the chip matches the notes.
 *
 * Returns null when the notes have no explicit leading pace (walk/effort/All-out).
 */
export function paceFromNotes(notes: string | undefined): { min: number; max: number } | null {
  if (!notes) return null;
  // Only look at the Group ❶ segment — the text BEFORE any "(...)" bracket,
  // which holds the fastest group's pace in this coach's notation.
  const head = notes.split('(')[0];
  const toSec = (p: string) => {
    const m = p.match(/(\d+):(\d{2})/);
    return m && parseInt(m[2]) < 60 ? parseInt(m[1]) * 60 + parseInt(m[2]) : null;
  };
  const range = head.match(/(\d+:\d{2})\s*[-–]\s*(\d+:\d{2})/);
  if (range) {
    const a = toSec(range[1]);
    const b = toSec(range[2]);
    if (a == null || b == null) return null;
    // Normalize so min = faster (smaller sec/km), regardless of written order
    // (the coach writes recovery ranges high-to-low, e.g. "4:10-4:00").
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const single = head.match(/(\d+:\d{2})/);
  if (single) {
    const s = toSec(single[1]);
    if (s == null) return null;
    return { min: s, max: s };
  }
  return null;
}

export function validateAndFixStep(step: WorkoutStep): WorkoutStep {
  const fixed = dropEmptyPacks(step);

  // Skip duration validation for repeat parent steps — they don't need a duration
  if (fixed.repeatCount && fixed.repeatSteps) {
    fixed.repeatSteps = fixed.repeatSteps.map(validateAndFixStep);
    return fixed;
  }

  // Reconcile the Group ❶ pace with the notes (notes win). Only for steps that
  // ALREADY target a pace — never invent a target on walk/open/effort steps.
  if (fixed.targetType === 'pace' && fixed.targetPaceMinPerKm) {
    const fromNotes = paceFromNotes(fixed.notes);
    if (fromNotes && (fromNotes.min !== fixed.targetPaceMinPerKm || fromNotes.max !== (fixed.targetPaceMaxPerKm ?? fixed.targetPaceMinPerKm))) {
      fixed.targetPaceMinPerKm = fromNotes.min;
      fixed.targetPaceMaxPerKm = fromNotes.max;
    }
  }

  const notes = fixed.notes || '';
  const mentionsTime = TIME_UNIT_RE.test(notes);
  const mentionsDist = DIST_UNIT_RE.test(notes);

  // A "time" value that's really a distance (e.g. "3 ק״מ" mislabeled as time:3000).
  // Only reclassify when the notes clearly reference DISTANCE units and NOT time.
  // Previously this fired for ANY time value >= 1000, which wrongly turned legit
  // long runs like "50 דקות" (3000s) into 3000m. Guarding on units fixes that.
  if (fixed.durationType === 'time' && fixed.durationValue) {
    if (
      fixed.durationValue >= 1000 &&
      (fixed.type === 'warmup' || fixed.type === 'active' || fixed.type === 'interval') &&
      mentionsDist &&
      !mentionsTime
    ) {
      fixed.durationType = 'distance';
    }
  }

  // Classic track distances (200/400/800m) mislabeled as time — but not if the
  // note explicitly calls out seconds/minutes (e.g. a genuine 200s effort).
  if (fixed.durationType === 'time' && fixed.durationValue) {
    if ([200, 400, 800].includes(fixed.durationValue) && fixed.targetType === 'pace' && !mentionsTime) {
      fixed.durationType = 'distance';
    }
  }

  // An "open" (Lap Button) step that mistakenly carries a value: infer the real
  // unit from the notes rather than blindly assuming distance for large numbers.
  if (fixed.durationType === 'open' && fixed.durationValue) {
    if (mentionsTime && !mentionsDist) {
      fixed.durationType = 'time';
    } else if (mentionsDist && !mentionsTime) {
      fixed.durationType = 'distance';
    } else if (fixed.durationValue < 1000) {
      fixed.durationType = 'time';
    } else {
      // Ambiguous large value with no unit hint — keep it a true Lap Button step.
      fixed.durationValue = undefined;
    }
  }

  return fixed;
}

/** `entry_same_result` for one reading; null = as it always was. `text`: what was typed, when nothing else was read. `reader`: no model read it. */
type AsWritten = { text?: string; reader?: true } | null;

function validatePlan(plan: ParsedWeeklyPlan, own: AsWritten = null): ParsedWeeklyPlan {
  const validated = {
    workouts: plan.workouts.map(workout => ({
      ...workout,
      steps: numberSteps(workout.steps.map(validateAndFixStep)),
    })),
  };
  if (!own) return normalizeWorkoutParts(onePracticeWeek(validated));
  const typed = typedFor(own.text, validated.workouts);
  return sayNotWritten(normalizeWorkoutParts({ workouts: asWritten(onePractice(validated.workouts), dayName, typed) }),
    (w) => (own.reader ? { by: 'reader' } : own.text === undefined ? { by: 'page' } : { by: 'text', text: typed(w) }));
}

/** What was typed for a workout's day. Without a day's name in the text only a text of one workout is known to be its own. */
function typedFor(text: string | undefined, workouts: ParsedWorkout[]): (w: ParsedWorkout) => string | undefined {
  if (!text?.trim()) return () => undefined;
  const { days } = readDays(text);
  if (!days.length) return () => (workouts.length === 1 ? text : undefined);
  return (w) => days.filter((d) => d.day === w.dayOfWeek).map((d) => d.content).join('\n') || undefined;
}

/**
 * Extract the JSON object from the model's reply. The model is told to return
 * only JSON, but it can wrap it in ```json fences or (rarely) add a stray
 * sentence. Strip fences, then slice from the first "{" to its matching close
 * brace (brace-counting, string-aware) so trailing prose can't break JSON.parse.
 */
export function extractJson(text: string): string {
  let s = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
  const start = s.indexOf('{');
  if (start === -1) return s;
  s = s.slice(start);

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return s.slice(0, i + 1);
    }
  }
  return s; // unbalanced — let JSON.parse throw so the caller can retry
}

// Vision/PDF parsing of the coach's dense Hebrew RTL tables is the accuracy-
// critical path. Use Opus 4.8 (high-resolution vision, strongest table
// extraction) with adaptive thinking so paces/durations are read correctly —
// Haiku 4.5 mis-read descending pace ladders (e.g. 4:10→3:30 shifted to
// 4:00→3:30). Plain-text fallback (rare) stays on the cheaper Haiku tier.
const VISION_MODEL = 'claude-opus-4-8';
const TEXT_MODEL = 'claude-haiku-4-5-20251001';

// Adaptive thinking at the default `high` effort made dense 3-column plans run
// past Vercel's 300s function ceiling (hard 504). `effort` is the primary
// latency lever on Opus 4.8: `low` keeps adaptive thinking (so pace ladders are
// still read correctly) but bounds how much it deliberates, cutting wall-clock
// dramatically. Bump to 'medium' if a ladder is ever misread.
const VISION_EFFORT: 'low' | 'medium' | 'high' = 'low';

async function parseWithClaude(content: Anthropic.MessageCreateParams['messages'][0]['content'], useVision = false, onDays?: (days: DaySoFar[]) => void, own: AsWritten = null): Promise<ParsedWeeklyPlan> {
  const deadline = Date.now() + PARSE_DEADLINE_MS;
  const call = async (extra?: string): Promise<ParsedWeeklyPlan> => {
    // Abort the stream at the deadline: an aborted request stops billing and
    // returns control to us while there is still time to answer the coach.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
    const msgContent = extra
      ? ([...(Array.isArray(content) ? content : [{ type: 'text', text: String(content) }]),
          { type: 'text', text: extra }] as typeof content)
      : content;
    // Streamed, not create() — the SDK refuses a non-streaming call outright
    // ("Streaming is required for operations that may take longer than 10
    // minutes") once vision + adaptive thinking + a 24k max_tokens budget push
    // its own worst-case-duration estimate past that threshold. finalMessage()
    // still hands back the ordinary accumulated Message, so nothing below
    // this call needs to change.
    const stream = anthropic.messages.stream({
      model: useVision ? VISION_MODEL : TEXT_MODEL,
      // Thinking shares this budget with the JSON output; give vision headroom
      // so extensive thinking can't truncate the JSON (which would fail parsing
      // and trigger a second slow call).
      max_tokens: useVision ? 24000 : 16000,
      ...(useVision
        ? {
            thinking: { type: 'adaptive' as const },
            output_config: { effort: VISION_EFFORT },
          }
        : {}),
      system: own ? asWrittenPrompt() : WORKOUT_PARSER_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: msgContent }],
    }, { signal: controller.signal });
    if (onDays) {
      const read = daysReader();
      stream.on('text', (piece) => { const days = read(piece); if (days) onDays(days); });
    }
    let response: Anthropic.Message;
    try {
      response = await stream.finalMessage();
    } catch (err) {
      if (controller.signal.aborted) throw new ParseTimeoutError();
      throw err;
    } finally {
      clearTimeout(timer);
    }

    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('');

    let parsed;
    try {
      parsed = JSON.parse(extractJson(text));
    } catch {
      throw new Error('The answer is not JSON');   // the built-in message quotes the answer: never logged or stored
    }
    if (!parsed.workouts || !Array.isArray(parsed.workouts)) {
      throw new Error('Invalid response structure');
    }
    // An empty array is structurally valid JSON and used to sail straight
    // through: the route answered 200, the planner saved a plan with zero
    // workouts, and nothing anywhere said the read had failed. Treat "read
    // nothing" as the failure it is — the retry below gets one more attempt,
    // and a second empty result surfaces to the coach instead of being saved.
    if (parsed.workouts.length === 0) {
      throw new EmptyParseError();
    }
    return validatePlan({ workouts: settleDays((parsed as ParsedWeeklyPlan).workouts) }, own);
  };

  try {
    return await call();
  } catch (err) {
    // A timeout is final, and so is a retry that could not finish in time.
    if (err instanceof ParseTimeoutError) throw err;
    if (deadline - Date.now() < MIN_RETRY_MS) throw err;
    onDays?.([]);   // the second try reads from the start
    // One retry — transient truncation or a stray non-JSON preamble. Nudge the
    // model to return only the JSON object this time.
    return call('Return ONLY the JSON object, with no other text or markdown fences.');
  }
}

// --- Regex parser (for simple text inputs, zero cost) ---

const DAY_MAP: Record<string, number> = {
  'ראשון': 0, 'sunday': 0, "א'": 0,
  'שני': 1, 'monday': 1, "ב'": 1,
  'שלישי': 2, 'tuesday': 2, "ג'": 2,
  'רביעי': 3, 'wednesday': 3, "ד'": 3,
  'חמישי': 4, 'thursday': 4, "ה'": 4,
  'שישי': 5, 'friday': 5, "ו'": 5,
  'שבת': 6, 'saturday': 6, "ש'": 6,
};

export function detectWorkoutType(text: string): string {
  const lower = text.toLowerCase();
  if (/אינטרוול|interval|x\s*\(|פעמים/.test(lower)) return 'Interval Session';
  if (/ארוכה|long run/.test(lower)) return 'Long Run';
  if (/טמפו|tempo/.test(lower)) return 'Tempo Run';
  if (/שחרור|easy|קלה/.test(lower)) return 'Easy Run';
  if (/מתגברת|progressive/.test(lower)) return 'Progressive Run';
  // Both Hebrew spellings: פארטלק is canonical (docs/he-glossary.md), coaches also write פרטלק.
  if (/fartlek|פא?רטלק/.test(lower)) return 'Fartlek';
  return 'Workout';
}

const NAMES: Record<string, string> = {
  'Interval Session': 'אינטרוולים', 'Long Run': 'ריצה ארוכה', 'Tempo Run': 'טמפו', 'Easy Run': 'ריצה קלה',
  'Progressive Run': 'ריצה מתגברת', Fartlek: 'פארטלק', Workout: 'אימון',
};
const ZONE_NAMES: Record<string, string> = { threshold: 'סף', marathon_pace: 'קצב מרתון', tempo: 'טמפו' };
/** The day's name, in Hebrew: its set, or the word the coach used for the main part. */
function dayName(content: string, steps: WorkoutStep[]): string {
  if (steps.some((s) => s.repeatCount) && !/פא?רטלק|fartlek/i.test(content)) return workoutTitle(steps) || NAMES['Interval Session'];
  // "10 ק״מ" alone: an easy run, with no word that says it.
  if (steps.length === 1 && steps[0].targetZone === 'easy' && detectWorkoutType(content) === 'Workout') return NAMES['Easy Run'];
  const main = content.replace(/[^,;+\n]*(?:חימום|שחרור|צינון|warm|cool)[^,;+\n]*/gi, ' ');
  const said = main.trim() ? main : content;
  const type = detectWorkoutType(said);
  if (type === 'Workout') {
    // "20 דקות סף": the effort is the only thing that names it.
    const zone = steps.find((s) => s.type === 'active' && ZONE_NAMES[s.targetZone ?? ''])?.targetZone;
    if (zone) return ZONE_NAMES[zone];
  }
  return NAMES[type === 'Workout' && /(?<![\u0590-\u05FF])(?:קל|קלות|התאוששות)(?![\u0590-\u05FF])/.test(said) ? 'Easy Run' : type];
}

const DAY_NAMES = String.raw`ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|[א-וש]['׳’]|sunday|monday|tuesday|wednesday|thursday|friday|saturday`;
const DAY_DATE = String.raw`(?:[ \t]*,?[ \t]*\(?\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\)?(?!\d))?`;
/**
 * A day's name and what ends it: a dash, a colon or a line break anywhere, a space only at the start of a line. Not `שני ק"מ`,
 * which is two kilometres.
 */
const DAY_RE = new RegExp(
  String.raw`(?<![\u0590-\u05FFa-z])(?:יום[ \t]+)?(${DAY_NAMES})(?![\u0590-\u05FFa-z])${DAY_DATE}[ \t]*(?:[-–—:][ \t]*|\r?\n+)`
  + String.raw`|^[ \t]*(?:יום[ \t]+)?(${DAY_NAMES})(?![\u0590-\u05FFa-z])${DAY_DATE}[ \t,]+(?=\S)(?!(?:ק["״']?מ|קמ|קילומטר|דק|סטים|סדרות))`, 'gim');

export function readDays(text: string): { days: { day: number; content: string }[]; before: string } {
  const found = [...text.matchAll(DAY_RE)];
  return {
    days: found.map((m, i) => ({
      day: DAY_MAP[(m[1] ?? m[2]).toLowerCase().replace(/[׳’]/g, "'")],
      content: text.slice(m.index! + m[0].length, found[i + 1]?.index).trim(),
    })),
    before: found.length ? text.slice(0, found[0].index).trim() : '',
  };
}

export function splitIntoDays(text: string, now: Date = new Date()): { day: number; content: string }[] {
  const { days } = readDays(text);
  if (days.length || !text.trim()) return days;
  // Default to today's day (0=Sunday, 1=Monday, etc.) — ISRAEL's today. The server
  // clock is UTC, so a raw getDay() put a plan typed 00:00–03:00 Israel on yesterday.
  return [{ day: israelNow(now).weekday, content: text.trim() }];
}

export const REST_DAY_RE = /^(?:יום\s+)?(?:מנוחה|חופש|rest(?:\s+day)?|off)(?:\s+(?:מוחלטת|מלאה))?[.!]?$/i;

/** 200, 400 and 800 seconds with a pace: `validateAndFixStep` takes them for the track distances unless the note says a time. */
const sayTime = (s: WorkoutStep): WorkoutStep => ({
  ...s,
  ...(s.repeatSteps ? { repeatSteps: s.repeatSteps.map(sayTime) } : {}),
  ...(!s.notes && !s.repeatSteps && s.durationType === 'time' && s.targetType === 'pace' && [200, 400, 800].includes(s.durationValue ?? 0) ? { notes: `${s.durationValue} שניות` } : {}),
});

/**
 * The typed plan, read by the same reader as every other sentence of a coach (parseClubText). Only when all of it was understood:
 * a word nobody read, a set with no length or a doubtful reading is null, and the model reads the text. Nothing is added here:
 * no warm-up, cool-down or rest the coach did not write.
 */
function parseWithRegex(text: string, reader?: LineReader, own: AsWritten = null): ParsedWeeklyPlan | null {
  try {
    // A heading over the days is fine; a workout there belongs to no day.
    if (/\d/.test(readDays(text).before.replace(/\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?|(?:שבוע|week)\s*\d{1,2}/gi, ''))) return null;
    const workouts: ParsedWorkout[] = [];
    const restDays: number[] = [];
    for (const { day, content } of splitIntoDays(text)) {
      if (!content) return null;
      if (REST_DAY_RE.test(content)) { restDays.push(day); continue; }
      const read = parseClubText(content, reader);
      if (!read.steps.length || !hasRunning(read.steps) || read.unknown.length || read.noLength.length || read.looks.length || read.ask) return null;
      workouts.push({ dayOfWeek: day, name: dayName(content, read.steps), steps: read.steps.map(sayTime) });
    }
    return workouts.length ? { ...validatePlan({ workouts }, own && { ...own, reader: true }), ...(restDays.length ? { restDays } : {}) } : null;
  } catch {
    return null;
  }
}

// --- Main entry point ---

/** `asWritten`: a reading for one trainee with `entry_same_result` (./as-written.ts). `onDays`: told, while the model writes, which days it has finished: the whole list each time, empty when it starts over. Never final. */
export async function parseWorkoutPlan(input: {
  text?: string;
  imageBase64?: string;
  imageMediaType?: string;
  asWritten?: boolean;
}, onDays?: (days: DaySoFar[]) => void, reader?: LineReader): Promise<ParsedWeeklyPlan> {
  // Images/PDFs always go to Claude (vision needed)
  if (input.imageBase64 && input.imageMediaType) {
    const mediaType = readableType(input.imageBase64);   // from the bytes, never the label
    const content: Anthropic.MessageCreateParams['messages'][0]['content'] = [];

    if (mediaType === 'application/pdf') {
      content.push({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: input.imageBase64 },
      } as any);
    } else {
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: mediaType,
          data: input.imageBase64,
        },
      });
    }

    content.push({
      type: 'text',
      text: input.text
        ? `Here is the training plan document/image. Also, the coach provided this text:\n\n${input.text}\n\nParse all workouts from both the document and the text.`
        : 'Parse this training plan into structured workouts. Extract every day and every workout detail.',
    });

    return parseWithClaude(content, true, onDays, input.asWritten ? {} : null);
  }

  // Text: try regex first (free), fall back to Claude Haiku if regex fails
  if (input.text?.trim()) {
    const own = input.asWritten ? { text: input.text } : null;
    const regexResult = parseWithRegex(input.text, reader, own);
    if (regexResult) return regexResult;

    // Regex couldn't handle it — use Claude Haiku
    return parseWithClaude([{ type: 'text', text: `Parse this training plan:\n\n${input.text}` }], false, onDays, own);
  }

  throw new Error('Either text or image must be provided');
}
