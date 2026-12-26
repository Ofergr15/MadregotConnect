/**
 * Data retention windows (task 168). One table per rule; docs/data-retention.md is
 * the human copy and src/__tests__/retention.test.ts pins the two together.
 *
 * Every rule is conservative on purpose:
 *  - a window is several times longer than the longest read of that table in the app,
 *  - rows that carry meaning beyond their age are kept (idempotency ledgers, bounces,
 *    recurring schedules),
 *  - the job runs DRY by default (counts only) — it deletes only with RETENTION_PURGE=on.
 */

/** A filter step, applied to a Supabase query builder. Kept structural so tests can record calls. */
export type FilterStep =
  | { op: 'lt'; column: string; value: string }
  | { op: 'in'; column: string; values: string[] }
  | { op: 'notIn'; column: string; values: string[] }
  | { op: 'neq'; column: string; value: string }
  | { op: 'or'; expr: string };

export interface RetentionRule {
  /** Stable id for logs and the report. */
  id: string;
  table: string;
  /** The timestamp column the window is measured on. */
  column: string;
  days: number;
  /** Extra conditions a row must ALSO meet to go. */
  extra: FilterStep[];
  /** A rule that waits for its own decision: it deletes only when this env var is `on` too. Until then it only counts. */
  ownSwitch?: string;
  /** One line: why this window, and what is kept. */
  why: string;
}

export const DAY_MS = 86_400_000;

export const RETENTION_RULES: readonly RetentionRule[] = [
  {
    id: 'notifications',
    table: 'scheduled_notifications',
    column: 'updated_at',
    days: 400,
    extra: [
      { op: 'in', column: 'status', values: ['sent', 'cancelled'] },
      { op: 'neq', column: 'schedule_type', value: 'recurring' },
      // Idempotency ledgers ('#ledger:…' urls) are how a reminder knows it already went: never purged.
      // NULL-safe: `url NOT LIKE` alone would also keep every row with no url.
      { op: 'or', expr: 'url.is.null,url.not.like."#ledger:*"' },
    ],
    why: 'Inbox shows the newest 150; 400 days keeps a full year for anything deduped by year (birthdays). Ledger rows, recurring schedules and drafts/scheduled rows are kept.',
  },
  {
    id: 'push_deliveries',
    table: 'push_deliveries',
    column: 'sent_at',
    days: 90,
    extra: [],
    why: 'Push health drills into one notification’s deliveries (by nid); after 90 days that detail is no longer actionable.',
  },
  {
    id: 'ai_coach_messages',
    table: 'ai_coach_messages',
    column: 'created_at',
    days: 90,
    extra: [],
    why: 'Personal AI coach questions can carry pain/health details. Owner decision 17.12: keep at most 90 days. Caps are per day, so 90 days never touches today\'s usage rows.',
  },
  {
    id: 'client_events',
    table: 'client_events',
    column: 'created_at',
    days: 90,
    extra: [],
    why: 'Client logs/boots: the bug detector reads 7 days, the people screen 30. 90 days keeps a margin for investigations.',
  },
  {
    id: 'email_log',
    table: 'email_log',
    column: 'created_at',
    days: 365,
    extra: [{ op: 'notIn', column: 'status', values: ['bounced', 'complained'] }],
    why: 'Delivery history for a year. Bounces and complaints are kept: they are the record of an address that must not be mailed again.',
  },
  {
    id: 'race_positions',
    table: 'race_positions',
    column: 'at',
    days: 2,
    extra: [],
    why: 'Backstop to the race-live purge (24 h after poll_to), which only runs for races still marked active. Location data never outlives 2 days.',
  },
  {
    id: 'login_codes',
    table: 'login_codes',
    column: 'expires_at',
    days: 7,
    extra: [],
    why: 'One-time sign-in codes; useless after they expire. A week of history for support.',
  },
  {
    id: 'login_handoffs',
    table: 'login_handoffs',
    column: 'expires_at',
    days: 7,
    extra: [],
    why: 'One-time PWA sign-in handoffs; same as login codes.',
  },
  {
    id: 'sign_in_sessions',
    table: 'sign_in_sessions',
    column: 'created_at',
    days: 90,
    // An approved phone that was not ended stays: without its row it would wait again.
    extra: [{ op: 'or', expr: 'approved_at.is.null,ended_at.not.is.null' }],
    ownSwitch: 'SIGN_IN_RECORDS_PURGE',
    why: 'Which way and when somebody signed in. 90 days is a proposal: the owner decides, so it has its own switch. Decide again before anything asks these rows whether a session is known.',
  },
];

/**
 * The sign-up's private answers (lib/join-flow/erase). Not RETENTION_RULES: something is taken OUT of a row,
 * and it always runs, because these answers exist only since this promise does. Days are a proposal: Ofer decides.
 */
export const JOIN_RETENTION = {
  /** The birth date and the parent's phone, after a "no". */
  declinedDays: 30,
  /** The same, on a request nobody answered. */
  unansweredDays: 90,
  /** Rows that only count codes (keyed hashes). */
  limitRowDays: 2,
} as const;

/** The cutoff instant for a rule: rows whose `column` is strictly before it are due. */
export function cutoffFor(rule: RetentionRule, nowMs: number): string {
  return new Date(nowMs - rule.days * DAY_MS).toISOString();
}

/** The full filter for a rule at `nowMs`: the age condition first, then the rule's extras. */
export function filtersFor(rule: RetentionRule, nowMs: number): FilterStep[] {
  return [{ op: 'lt', column: rule.column, value: cutoffFor(rule, nowMs) }, ...rule.extra];
}
