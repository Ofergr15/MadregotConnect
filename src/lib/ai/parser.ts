import { dropEmptyPacks } from './splitGroups';
import Anthropic from '@anthropic-ai/sdk';
import { ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from './types';
import { WORKOUT_PARSER_SYSTEM_PROMPT } from './prompt';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { israelNow } from '@/lib/utils';
import { sdkMaxRetries } from '@/lib/http/retry';
import { readableType } from './media-type';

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

function validatePlan(plan: ParsedWeeklyPlan): ParsedWeeklyPlan {
  const validated = {
    workouts: plan.workouts.map(workout => ({
      ...workout,
      steps: workout.steps.map(validateAndFixStep),
    })),
  };
  return normalizeWorkoutParts(validated);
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

async function parseWithClaude(content: Anthropic.MessageCreateParams['messages'][0]['content'], useVision = false): Promise<ParsedWeeklyPlan> {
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
      system: WORKOUT_PARSER_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: msgContent }],
    }, { signal: controller.signal });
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
    return validatePlan(parsed as ParsedWeeklyPlan);
  };

  try {
    return await call();
  } catch (err) {
    // A timeout is final, and so is a retry that could not finish in time.
    if (err instanceof ParseTimeoutError) throw err;
    if (deadline - Date.now() < MIN_RETRY_MS) throw err;
    // One retry — transient truncation or a stray non-JSON preamble. Nudge the
    // model to return only the JSON object this time.
    return call('Return ONLY the JSON object, with no other text or markdown fences.');
  }
}

// --- Regex parser (for simple text inputs, zero cost) ---

const DAY_MAP: Record<string, number> = {
  'ראשון': 0, 'יום ראשון': 0, 'sunday': 0,
  'שני': 1, 'יום שני': 1, 'monday': 1,
  'שלישי': 2, 'יום שלישי': 2, 'tuesday': 2,
  'רביעי': 3, 'יום רביעי': 3, 'wednesday': 3,
  'חמישי': 4, 'יום חמישי': 4, 'thursday': 4,
  'שישי': 5, 'יום שישי': 5, 'friday': 5,
  'שבת': 6, 'saturday': 6,
};

function parsePace(paceStr: string): number {
  const match = paceStr.match(/(\d+):(\d+)/);
  if (match) return parseInt(match[1]) * 60 + parseInt(match[2]);
  return 0;
}

function parsePaceRange(str: string): { min: number; max: number } | null {
  const rangeMatch = str.match(/(\d+:\d+)\s*[-–]\s*(\d+:\d+)/);
  if (rangeMatch) {
    return { min: parsePace(rangeMatch[1]), max: parsePace(rangeMatch[2]) };
  }
  const singleMatch = str.match(/(\d+:\d+)/);
  if (singleMatch) {
    const p = parsePace(singleMatch[1]);
    return { min: p - 5, max: p + 5 };
  }
  return null;
}

function parseDistance(str: string): number | null {
  const kmMatch = str.match(/(\d+(?:\.\d+)?)\s*(?:km|קמ|ק"מ|ק״מ|קילומטר)/i);
  if (kmMatch) return parseFloat(kmMatch[1]) * 1000;
  const mMatch = str.match(/(\d+)\s*(?:m(?=[^a-z]|$)|מטר|מ'|מ(?=\s|$))/i);
  if (mMatch) {
    const val = parseInt(mMatch[1]);
    if (val >= 100) return val;
  }
  return null;
}

function parseTime(str: string): number | null {
  const minMatch = str.match(/(\d+)\s*(?:דקות|דק|min|minutes)/i);
  if (minMatch) return parseInt(minMatch[1]) * 60;
  const secMatch = str.match(/(\d+)\s*(?:שניות|שנ|sec|seconds|s\b)/i);
  if (secMatch) return parseInt(secMatch[1]);
  const mmssMatch = str.match(/^(\d+):(\d+)$/);
  if (mmssMatch) return parseInt(mmssMatch[1]) * 60 + parseInt(mmssMatch[2]);
  return null;
}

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

function stripBracketPaces(str: string): string {
  return str.replace(/\(\(.*?\)\)/g, '').replace(/\([\d:]+\)/g, '').trim();
}

function parseSegment(segment: string, orderStart: number): WorkoutStep[] {
  const steps: WorkoutStep[] = [];
  let order = orderStart;
  const cleaned = stripBracketPaces(segment.trim());

  const repeatMatch = cleaned.match(/(\d+)\s*(?:x|פעמים|×)\s*[\(]?(.+?)[\)]?\s*$/i);
  if (repeatMatch) {
    const count = parseInt(repeatMatch[1]);
    const inner = repeatMatch[2];
    const parts = inner.split(/\s*[+,]\s*/).filter(Boolean);
    const repeatSteps: WorkoutStep[] = [];
    let subOrder = 1;

    for (const part of parts) {
      const pace = parsePaceRange(part);
      const dist = parseDistance(part);
      const time = parseTime(part);
      const isRest = /מנוחה|rest|הליכה|walk|recovery/.test(part);

      repeatSteps.push({
        order: subOrder++,
        type: isRest ? 'rest' : 'interval',
        durationType: dist ? 'distance' : time ? 'time' : 'open',
        durationValue: dist || time || undefined,
        targetType: pace ? 'pace' : 'no_target',
        targetPaceMinPerKm: pace?.min,
        targetPaceMaxPerKm: pace?.max,
      });
    }

    if (repeatSteps.length === 1 && repeatSteps[0].type === 'interval') {
      repeatSteps.push({
        order: subOrder,
        type: 'rest',
        durationType: 'time',
        durationValue: 90,
        targetType: 'no_target',
      });
    }

    steps.push({
      order: order++,
      type: 'interval',
      durationType: repeatSteps[0]?.durationType || 'open',
      durationValue: repeatSteps[0]?.durationValue,
      targetType: 'pace',
      repeatCount: count,
      repeatSteps,
    });

    return steps;
  }

  const isWarmup = /חימום|warmup|warm up|wu|ווארם/i.test(cleaned);
  const isCooldown = /צינון|cooldown|cool down|cd|קולדאון/i.test(cleaned);
  const isRest = /מנוחה|rest|הליכה|walk/i.test(cleaned);
  const isEasy = /שחרור|easy|קלה|recovery/i.test(cleaned);

  const pace = parsePaceRange(cleaned);
  const dist = parseDistance(cleaned);
  const time = parseTime(cleaned);

  let type: WorkoutStep['type'] = 'active';
  if (isWarmup) type = 'warmup';
  else if (isCooldown) type = 'cooldown';
  else if (isRest) type = 'rest';

  let targetZone: string | undefined;
  if (isEasy || isWarmup || isCooldown) targetZone = 'easy';
  if (/טמפו|tempo/.test(cleaned)) targetZone = 'tempo';
  if (/סף|threshold/.test(cleaned)) targetZone = 'threshold';
  if (/מרתון|marathon|mp/.test(cleaned)) targetZone = 'marathon_pace';

  steps.push({
    order,
    type,
    durationType: dist ? 'distance' : time ? 'time' : 'open',
    durationValue: dist || time || undefined,
    targetType: pace ? 'pace' : targetZone ? 'pace' : 'no_target',
    targetZone: !pace ? targetZone : undefined,
    targetPaceMinPerKm: pace?.min,
    targetPaceMaxPerKm: pace?.max,
  });

  return steps;
}

function parseDayWorkout(dayText: string, dayOfWeek: number): ParsedWorkout {
  const segments = dayText.split(/,\s*(?![^(]*\))/).map(s => s.trim()).filter(Boolean);
  const steps: WorkoutStep[] = [];
  let order = 1;

  for (const seg of segments) {
    const parsed = parseSegment(seg, order);
    for (const s of parsed) {
      s.order = order++;
      steps.push(s);
    }
  }

  const hasWarmup = steps.some(s => s.type === 'warmup');
  const hasCooldown = steps.some(s => s.type === 'cooldown');
  const hasInterval = steps.some(s => s.repeatCount || s.type === 'interval');

  if (hasInterval && !hasWarmup) {
    steps.unshift({ order: 0, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'pace', targetZone: 'easy' });
  }
  if (hasInterval && !hasCooldown) {
    steps.push({ order: steps.length + 1, type: 'cooldown', durationType: 'distance', durationValue: 1500, targetType: 'pace', targetZone: 'easy' });
  }

  steps.forEach((s, i) => { s.order = i + 1; });
  return { dayOfWeek, name: detectWorkoutType(dayText), steps };
}

export function splitIntoDays(text: string, now: Date = new Date()): { day: number; content: string }[] {
  const results: { day: number; content: string }[] = [];
  // The separator after a day name is either an explicit dash/colon ("יום
  // שני:", "יום שני -") OR just a line break — a coach writing the day name
  // on its own line with the workout below is at least as common as the
  // punctuated form, and previously matched nothing at all, silently
  // collapsing the whole multi-day text into a single fallback "workout".
  const dayPattern = new RegExp(`(${Object.keys(DAY_MAP).join('|')})[ \\t]*(?:[-–:][ \\t]*|\\r?\\n+)`, 'gi');
  const parts = text.split(dayPattern).filter(Boolean);

  for (let i = 0; i < parts.length; i++) {
    const normalized = parts[i].trim().replace(/^יום\s*/, '');
    const dayNum = DAY_MAP[normalized] ?? DAY_MAP[normalized.toLowerCase()];
    if (dayNum !== undefined && i + 1 < parts.length) {
      results.push({ day: dayNum, content: parts[i + 1].trim() });
      i++;
    }
  }

  if (results.length === 0 && text.trim()) {
    // Default to today's day (0=Sunday, 1=Monday, etc.) — ISRAEL's today. The server
    // clock is UTC, so a raw getDay() put a plan typed 00:00–03:00 Israel on yesterday.
    const dayOfWeek = israelNow(now).weekday;
    results.push({ day: dayOfWeek, content: text.trim() });
  }

  return results;
}

function parseWithRegex(text: string): ParsedWeeklyPlan | null {
  try {
    const days = splitIntoDays(text);
    if (days.length === 0) return null;

    const workouts: ParsedWorkout[] = [];
    for (const { day, content } of days) {
      if (content.trim()) {
        const workout = parseDayWorkout(content, day);
        if (workout.steps.length > 0) workouts.push(workout);
      }
    }
    if (workouts.length === 0) return null;

    // Safety net: if the text visibly mentions more distinct days than we
    // actually split out, the separator/format didn't match well enough to
    // trust — a silently incomplete plan (e.g. 1 of 7 days) is worse than
    // paying for the Claude fallback, so bail out to it instead.
    const distinctDayNames = new Set(
      (text.match(new RegExp(`(${Object.keys(DAY_MAP).join('|')})`, 'gi')) || [])
        .map((s) => s.trim().replace(/^יום\s*/i, '').toLowerCase()),
    );
    if (distinctDayNames.size > workouts.length) return null;

    return validatePlan({ workouts });
  } catch {
    return null;
  }
}

// --- Main entry point ---

export async function parseWorkoutPlan(input: {
  text?: string;
  imageBase64?: string;
  imageMediaType?: string;
}): Promise<ParsedWeeklyPlan> {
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

    return parseWithClaude(content, true);
  }

  // Text: try regex first (free), fall back to Claude Haiku if regex fails
  if (input.text?.trim()) {
    const regexResult = parseWithRegex(input.text);
    if (regexResult) return regexResult;

    // Regex couldn't handle it — use Claude Haiku
    return parseWithClaude([{ type: 'text', text: `Parse this training plan:\n\n${input.text}` }], false);
  }

  throw new Error('Either text or image must be provided');
}
