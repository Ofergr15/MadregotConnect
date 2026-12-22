/**
 * Personal AI coach chat — the numbers every guardrail reads. One place, so a review can see the whole cost and
 * abuse envelope at a glance. Pure; no imports.
 *
 * Cost shape (per question, worst case): one topic check (~300 input / ≤8 output tokens) + one main call of at most
 * MAX_TOOL_ROUNDS model rounds, each round capped at MAX_OUTPUT_TOKENS, over at most HISTORY_MESSAGES of history and
 * tool results of at most TOOL_RESULT_MAX_CHARS each. DAILY_TOKEN_BUDGET stops a member who finds an expensive
 * question shape before PER_DAY does.
 */

export const AI_COACH_FEATURE = 'ai_personal_chat' as const;
export const AI_COACH_MESSAGES_TABLE = 'ai_coach_messages';
export const AI_COACH_CONSENT_TABLE = 'ai_coach_consent';
/**
 * Bump when the consent notice text changes; an older consent then asks again. 2: names Anthropic (Claude).
 * 3: the member also confirms being 18 or over. The route stores a row only with that confirmation, so a row at
 * version 3 or later IS the record of it (never lower this, and never write a row without it).
 */
export const AI_COACH_NOTICE_VERSION = 3;

/** A question is 1..TEXT_MAX characters after cleaning. */
export const TEXT_MAX = 500;
/** Questions per member per minute (the burst limit). */
export const PER_MINUTE = 4;
/** Questions per member per Israel calendar day, refused ones included (they still cost a check). */
export const PER_DAY = 25;
/** Input + output tokens per member per Israel day, all calls together. */
export const DAILY_TOKEN_BUDGET = 150_000;
/** Earlier answered messages sent with a question (refused and failed turns are never sent). */
export const HISTORY_MESSAGES = 10;
/** Output tokens per model round. */
export const MAX_OUTPUT_TOKENS = 700;
/** Model rounds per question (each tool call is a round). */
export const MAX_TOOL_ROUNDS = 4;
/** A tool result is cut to this many characters before the model sees it. */
export const TOOL_RESULT_MAX_CHARS = 6_000;
/** Any free text echoed back inside a tool result (only an unknown tool name today) is cut to this length. */
export const FREE_TEXT_MAX = 60;
/** An answer longer than this is cut. */
export const ANSWER_MAX = 2_000;
/** A pending question older than this no longer blocks the next one (a crashed turn must not lock the chat). */
export const PENDING_STALE_MS = 90_000;
/** Messages a thread read returns. */
export const THREAD_PAGE = 60;

/**
 * Who may use the chat (owner decision 15.12, Ori): only the owner and the people in AI_COACH_TESTER_IDS until
 * AI_COACH_FOR_EVERYONE is "true". The repo's feature flag (`ai_personal_chat`, default off) still adds people on top,
 * so the club can widen it pack by pack from the flags screen. Server-only variables, never NEXT_PUBLIC_.
 */
export const AI_COACH_ENV = {
  /**
   * "true" opens the chat to every member. Unset, "false" or anything else: only the people below. It never skips the
   * age check, the notice or the safety answers, and an explicit "off" row of the feature flag beats it.
   */
  forEveryone: 'AI_COACH_FOR_EVERYONE',
  /** Comma-separated athlete ids (athletes.id) who get it before everyone does. The owner never needs listing. */
  testerIds: 'AI_COACH_TESTER_IDS',
} as const;
