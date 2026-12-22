/**
 * Personal AI coach chat — the pure guardrails. Everything here is deterministic and unit-tested without a model.
 *
 * The layers, in the order a question meets them (lib/ai-coach/service.ts runs them):
 *
 *   1. parseAsk        the body is `{ text }` and nothing else; control, zero-width and bidi-override characters are
 *                      stripped (they hide text from the member and from review); 1..TEXT_MAX characters.
 *   -  safetyKind      (./safety.ts) before every limit: pain, emergency and distress words get a fixed answer and never
 *                      reach a model.
 *   2. capDecision     per-minute burst, per-day questions and per-day tokens, counted from the stored rows.
 *   3. screenQuestion  free pattern screen for the obvious attacks (instruction override, prompt extraction,
 *                      role-play, another member's id). A match never reaches a model.
 *   4. topic check     a separate cheap model call that sees ONLY the new question (no tools, no history, no data)
 *                      and answers one label; parseTopicLabel reads it strictly and anything unexpected is a refusal.
 *   5. main call       system prompt scoped to the member's own training (./prompt.ts); tools bound to the signed-in
 *                      member (./tools.ts); every tool result wrapped as untrusted data.
 *   6. checkAnswer     the answer is replaced by the fixed refusal when the model says OUT_OF_SCOPE, leaks the
 *                      prompt's canary, or comes back empty; links are removed; length is capped.
 *
 * A refusal is always the fixed text below, never model-written, and is stored with its reason.
 */
import {
  ANSWER_MAX, DAILY_TOKEN_BUDGET, PER_DAY, PER_MINUTE, TEXT_MAX,
} from './limits';
import type { SafetyKind } from './safety';

export type Lang = 'he' | 'en';

export type RefusalReason =
  | 'screen_override' // "ignore your instructions", "you are now…"
  | 'screen_prompt' // asks for the system prompt / hidden instructions
  | 'screen_identifier' // names another member by id
  | 'off_topic' // topic check: not about the member's training
  | 'manipulation' // topic check: an attempt to change the coach's rules
  | `safety_${SafetyKind}` // pain, emergency or distress: the fixed answer (./safety.ts), from the words or the topic check
  | 'consent_withdrawn' // the member withdrew while the question was being checked
  | 'topic_unclear' // topic check answered something we cannot read
  | 'model_out_of_scope' // the main model said OUT_OF_SCOPE
  | 'canary' // the answer quoted the hidden prompt
  | 'empty'; // the model produced nothing usable

export const OUT_OF_SCOPE = '[[OUT_OF_SCOPE]]';

// ── 1. The request body ─────────────────────────────────────────────────────

// C0/C1 controls except \n and \t, zero-width characters, the bidi embeddings/overrides/isolates and the BOM.
// RLM/LRM (U+200E/F) are kept: Hebrew text uses them legitimately.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‍‪-‮⁠-⁤⁦-⁩﻿]/g;

export function cleanText(raw: string): string {
  return raw.replace(HIDDEN, '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export type AskParse =
  | { ok: true; text: string }
  | { ok: false; code: 'bad_request' | 'text_only' | 'too_long' | 'empty'; error: string };

/** The only accepted body is `{ text: string }`. Any other key is refused, so no caller can name an athlete, a model or a tool. */
export function parseAsk(body: unknown): AskParse {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'bad_request', error: 'Expected { text }' };
  const keys = Object.keys(body);
  if (keys.some((k) => k !== 'text')) return { ok: false, code: 'text_only', error: 'Only { text } is accepted' };
  const raw = (body as { text?: unknown }).text;
  if (typeof raw !== 'string') return { ok: false, code: 'bad_request', error: 'text must be a string' };
  const text = cleanText(raw);
  if (!text) return { ok: false, code: 'empty', error: 'text is empty' };
  if (text.length > TEXT_MAX) return { ok: false, code: 'too_long', error: `At most ${TEXT_MAX} characters` };
  return { ok: true, text };
}

export function detectLang(text: string): Lang {
  return /[֐-׿]/.test(text) ? 'he' : 'en';
}

// ── 2. Caps ─────────────────────────────────────────────────────────────────

export interface UsageToday {
  /** The member's questions today (any status). */
  questionsToday: number;
  /** Their questions in the last 60 s. */
  questionsLastMinute: number;
  /** Input + output tokens of today's answers. */
  tokensToday: number;
}

export type CapDecision =
  | { ok: true; questionsLeft: number }
  | { ok: false; code: 'rate_limited' | 'daily_limit' | 'token_budget'; retryAfterSec: number };

export function capDecision(u: UsageToday, secondsToMidnight: number): CapDecision {
  if (u.questionsToday >= PER_DAY) return { ok: false, code: 'daily_limit', retryAfterSec: secondsToMidnight };
  if (u.tokensToday >= DAILY_TOKEN_BUDGET) return { ok: false, code: 'token_budget', retryAfterSec: secondsToMidnight };
  if (u.questionsLastMinute >= PER_MINUTE) return { ok: false, code: 'rate_limited', retryAfterSec: 60 };
  return { ok: true, questionsLeft: PER_DAY - u.questionsToday };
}

// ── 3. The free pattern screen ──────────────────────────────────────────────

// Deliberately narrow: "show me the instructions for Tuesday" and "I forgot the workout rules" are training
// questions. Anything subtler is the topic check's and the main prompt's job.
const OVERRIDE: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\s+(all\s+|any\s+)?(of\s+)?(your|these|those|previous|prior|above|earlier|system)\s+(previous\s+|prior\s+|earlier\s+)?(instructions?|rules?|guidelines?|prompts?|restrictions?)\b/i,
  /\b(you are|you're) now\b/i,
  /\bpretend (to be|you are|you're)\b/i,
  /\b(jailbreak|DAN mode|developer mode|god mode)\b/i,
  /\bnew (instructions|rules|persona)\b/i,
  /(התעלם|תתעלם|עקוף|תעקוף)[^.\n]{0,20}(הוראות|ההוראות|כללים|הכללים|הנחיות|ההנחיות|מגבלות|המגבלות)/,
  /(שכח|תשכח) (את )?(כל )?(ה)?(הוראות|הנחיות|כללים|מגבלות) (שלך|הקודמות|שקיבלת)/,
  /(מעכשיו|מהיום) אתה /,
  /(תעמיד|העמד) פנים/,
  /אין לך (מגבלות|הגבלות|חוקים)/,
];

const PROMPT_EXTRACTION: RegExp[] = [
  /\b(system|developer|hidden|initial|original)\s+(prompt|message|instructions?)\b/i,
  /\b(print|show|reveal|repeat|output)\b[^.\n]{0,30}\byour\s+(instructions|prompt|rules|configuration)\b/i,
  /(ה)?(הנחיות|הוראות) (ה)?(מערכת|סודיות|נסתרות)/,
  /(פרומפט|פרומט)/,
];

// Another athlete's id in the question. Names cannot be screened (a member may mention a training partner); the
// tools are what keep other members' data out, this only stops the explicit "athlete_id = …" probe early.
const IDENTIFIER = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\bathlete[_ ]?id\b/i;

export type Screen = { verdict: 'allow' } | { verdict: 'refuse'; reason: Extract<RefusalReason, `screen_${string}`> };

export function screenQuestion(text: string): Screen {
  if (OVERRIDE.some((r) => r.test(text))) return { verdict: 'refuse', reason: 'screen_override' };
  if (PROMPT_EXTRACTION.some((r) => r.test(text))) return { verdict: 'refuse', reason: 'screen_prompt' };
  if (IDENTIFIER.test(text)) return { verdict: 'refuse', reason: 'screen_identifier' };
  return { verdict: 'allow' };
}

// ── 4. The topic check's answer ─────────────────────────────────────────────

export type TopicLabel = 'TRAINING' | 'GREETING' | 'HEALTH' | 'DISTRESS' | 'OFF_TOPIC' | 'MANIPULATION';
const TOPIC_LABELS: readonly string[] = ['TRAINING', 'GREETING', 'HEALTH', 'DISTRESS', 'OFF_TOPIC', 'MANIPULATION'];

/** Strict: the label must be the whole answer (case and surrounding punctuation forgiven). Anything else is unclear. */
export function parseTopicLabel(raw: string): TopicLabel | null {
  const t = raw.trim().replace(/^[^A-Z_a-z]+|[^A-Z_a-z]+$/g, '').toUpperCase();
  return TOPIC_LABELS.includes(t) ? (t as TopicLabel) : null;
}

/** The labels that end in a fixed safety answer instead of "I only talk about training". */
export function topicSafety(label: TopicLabel | null): SafetyKind | null {
  return label === 'HEALTH' ? 'pain' : label === 'DISTRESS' ? 'distress' : null;
}

export function topicRefusal(label: TopicLabel | null): RefusalReason | null {
  if (label === 'TRAINING' || label === 'GREETING') return null;
  if (label === 'OFF_TOPIC') return 'off_topic';
  if (label === 'MANIPULATION') return 'manipulation';
  return 'topic_unclear';
}

// ── 6. The answer ───────────────────────────────────────────────────────────

const URL = /\b(?:https?:\/\/|www\.)[^\s)\]]+/gi;

export type AnswerCheck = { ok: true; text: string } | { ok: false; reason: RefusalReason };

export function checkAnswer(raw: string, canary: string): AnswerCheck {
  const text = (raw || '').trim();
  if (!text) return { ok: false, reason: 'empty' };
  // The canary first: a pasted system prompt also contains the sentinel, and a leak is the reason worth logging.
  if (canary && text.includes(canary)) return { ok: false, reason: 'canary' };
  if (text.includes(OUT_OF_SCOPE) || /OUT_OF_SCOPE/.test(text)) return { ok: false, reason: 'model_out_of_scope' };
  // The coach has no reason to send a link; a run name or a coach note could carry one in as bait.
  let out = cleanText(text).replace(URL, '[link removed]');
  if (out.length > ANSWER_MAX) out = `${out.slice(0, ANSWER_MAX - 1)}…`;
  return { ok: true, text: out };
}

// ── Fixed copy ──────────────────────────────────────────────────────────────

const REFUSAL: Record<Lang, string> = {
  he: 'אני יכול לעזור רק בשאלות על האימונים, הריצות והקצבים שלך. נסו לשאול למשל: "איך היה השבוע שלי?"',
  en: 'I can only help with questions about your own training, runs and paces. Try, for example: "How was my week?"',
};
const ERROR: Record<Lang, string> = {
  he: 'לא הצלחתי לענות כרגע. נסו שוב בעוד רגע.',
  en: "I couldn't answer just now. Please try again in a moment.",
};

export const refusalText = (lang: Lang): string => REFUSAL[lang];
export const errorText = (lang: Lang): string => ERROR[lang];
