import { createHash } from 'node:crypto';
import { errorFields, scrubString } from './log';
import { israelToday } from '@/lib/utils';
import type { NotedError } from '@/lib/sentry/route-report-hook';

/**
 * Sentry-style error grouping for the server's own logs (task 261, on top of #187).
 *
 * Every server error ends up as a console.error line somewhere in Vercel's log stream,
 * which is searchable but not countable: "the same Strava 429 a thousand times" and
 * "one new crash" look the same size. This module turns an error into a GROUP —
 *
 *   source     where it was raised: the log event (`cron.step_failed`), the route pattern
 *              (`/api/feed`), or the text before the first ':' of a console.error prefix;
 *   errorName  the Error's name (`TypeError`, `PostgrestError`, …);
 *   message    a TEMPLATE of the message: every uuid, URL, email, quoted string, long
 *              hex, and number replaced by a placeholder —
 *
 * and counts it per Israel day. The fingerprint is a hash of the three, so "athlete
 * 7f3… not found" and "athlete 9a1… not found" are one group.
 *
 * NO PII: the template is built from the already-scrubbed text (log.ts masks emails),
 * and the replacements remove every value that could name a person — ids, numbers,
 * quoted strings, Hebrew words. Only the shape of the message survives.
 */

export interface CapturedError {
  source: string;
  errorName: string;
  message: string;
  requestId?: string | null;
}

export interface ErrorGroupRow {
  fingerprint: string;
  day: string;
  source: string;
  error_name: string;
  message: string;
  count: number;
  first_seen: string;
  last_seen: string;
  request_id: string | null;
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const URL_RE = /\b(?:https?|wss?):\/\/[^\s'"<>)]+/gi;
const QUOTED = /"[^"\n]{0,200}"|'[^'\n]{0,200}'|`[^`\n]{0,200}`|«[^»\n]{0,200}»|“[^”\n]{0,200}”/g;
const LONG_HEX = /\b(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi;
const TOKENISH = /\b[A-Za-z0-9_-]{32,}\b/g;
const NUMBER = /\d+(?:[.,:]\d+)*/g;
const HEBREW = /[\u0590-\u05FF]+(?:[\s'"\u05F3\u05F4-]+[\u0590-\u05FF]+)*/g;
const MAX_SOURCE = 80;
const MAX_MESSAGE = 200;

/** The message with every value replaced by a placeholder — what's left is the error's shape. */
export function messageTemplate(raw: string): string {
  const t = scrubString(String(raw ?? ''))
    .replace(URL_RE, '<url>')
    .replace(QUOTED, '<str>')
    .replace(UUID, '<id>')
    .replace(TOKENISH, '<token>')
    .replace(LONG_HEX, '<hex>')
    .replace(NUMBER, '<n>')
    .replace(HEBREW, '<he>')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > MAX_MESSAGE ? `${t.slice(0, MAX_MESSAGE)}…` : t;
}

function sourceTemplate(raw: string): string {
  const t = messageTemplate(raw).replace(/[:\s.…]+$/, '');
  return (t.length > MAX_SOURCE ? t.slice(0, MAX_SOURCE) : t) || 'unknown';
}

export function fingerprint(source: string, errorName: string, message: string): string {
  return createHash('sha1').update(`${source}\u0000${errorName}\u0000${message}`).digest('hex').slice(0, 16);
}

const isErrorLike = (v: unknown): boolean =>
  v instanceof Error || (!!v && typeof v === 'object' && typeof (v as { message?: unknown }).message === 'string');

/** A JSON line written by log.ts at level error: `{ level, event, errorName?, message?, requestId? }`. */
function fromLogLine(s: string): CapturedError | null {
  if (!s.startsWith('{"level":"error"')) return null;
  try {
    const o = JSON.parse(s) as Record<string, unknown>;
    const nested = (o.error && typeof o.error === 'object' ? o.error : o.err && typeof o.err === 'object' ? o.err : null) as Record<string, unknown> | null;
    const pick = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : typeof nested?.[k] === 'string' ? (nested[k] as string) : undefined);
    return {
      source: typeof o.event === 'string' ? o.event : 'log',
      errorName: pick('errorName') ?? 'Error',
      message: pick('message') ?? '',
      requestId: typeof o.requestId === 'string' ? o.requestId : null,
    };
  } catch {
    return null;
  }
}

/**
 * The group-able part of one console.error call. The usual shapes in this codebase:
 *   console.error('Error fetching plans:', error)      → source = "Error fetching plans", the error's name + message
 *   console.error(`push failed for ${id}: ${e.message}`) → source = text before ':', message = the rest
 *   console.error(log.ts JSON line)                     → source = the event
 *   console.error('Error fetching plans:', errorCode(e)) → as the first one; `behind` is the error the code came from
 */
export function fromConsoleArgs(args: unknown[], behind?: NotedError): CapturedError | null {
  if (args.length === 0) return null;
  const first = args[0];
  if (typeof first === 'string') {
    const line = fromLogLine(first);
    if (line) return line;
  }
  let err = args.find(isErrorLike);
  let text = args.filter((a) => typeof a === 'string').join(' ').trim();
  if (!err && behind && (isErrorLike(behind.err) || typeof behind.err === 'string')) {
    err = behind.err;
    const at = text.lastIndexOf(behind.code);
    if (at >= 0) text = (text.slice(0, at) + text.slice(at + behind.code.length)).trim();
  }
  if (err) {
    const f = errorFields(err);
    return { source: text || f.errorName, errorName: f.errorName, message: f.message };
  }
  if (!text) return null;
  const colon = text.indexOf(':');
  if (colon > 0 && colon <= MAX_SOURCE) return { source: text.slice(0, colon), errorName: 'Error', message: text.slice(colon + 1) };
  return { source: text, errorName: 'Error', message: '' };
}

/** One captured error as its group's row for today (count 1). */
export function toGroupRow(e: CapturedError, at: Date = new Date()): ErrorGroupRow {
  const source = sourceTemplate(e.source);
  const errorName = (e.errorName || 'Error').replace(/[^\w.$-]/g, '').slice(0, 60) || 'Error';
  const message = messageTemplate(e.message);
  const iso = at.toISOString();
  return {
    fingerprint: fingerprint(source, errorName, message),
    day: israelToday(at),
    source, error_name: errorName, message,
    count: 1, first_seen: iso, last_seen: iso,
    request_id: typeof e.requestId === 'string' && /^[\w-]{1,64}$/.test(e.requestId) ? e.requestId : null,
  };
}

export type WriteResult = 'ok' | 'missing' | 'failed';
export type ErrorGroupWriter = (rows: ErrorGroupRow[]) => Promise<WriteResult>;

const MAX_PENDING = 200;
const PAUSE_MS = 60_000;

/**
 * Collects groups in memory and writes them in batches — at most one write in flight
 * per server instance, so an error storm turns into a few upserts, not one per line.
 * A table that isn't there yet ('missing') switches the grouper off for this instance;
 * a failed write drops that batch and pauses writing for a minute (no retry loop
 * against a database that is the thing failing — and no loop if the failed write
 * itself logs an error). Counts are therefore a floor, not exact — good enough for
 * "what's on top".
 */
export function createErrorGrouper(write: ErrorGroupWriter, now: () => Date = () => new Date()) {
  const pending = new Map<string, ErrorGroupRow>();
  let inFlight: Promise<void> | null = null;
  let disabled = false;
  let pausedUntil = 0;

  function capture(e: CapturedError | null): void {
    if (!e || disabled) return;
    const row = toGroupRow(e, now());
    const key = `${row.fingerprint}|${row.day}`;
    const prev = pending.get(key);
    if (prev) {
      prev.count += 1;
      prev.last_seen = row.last_seen;
      prev.request_id = row.request_id ?? prev.request_id;
    } else if (pending.size < MAX_PENDING) {
      pending.set(key, row);
    }
    void flush();
  }

  function flush(): Promise<void> {
    if (inFlight) return inFlight;
    if (disabled || pending.size === 0 || now().getTime() < pausedUntil) return Promise.resolve();
    const rows = [...pending.values()];
    pending.clear();
    inFlight = (async () => {
      try {
        const r = await write(rows);
        if (r === 'missing') disabled = true;
        else if (r === 'failed') pausedUntil = now().getTime() + PAUSE_MS;
      } catch {
        pausedUntil = now().getTime() + PAUSE_MS; // dropped — see above
      } finally {
        inFlight = null;
      }
      if (pending.size && !disabled) await flush();
    })();
    return inFlight;
  }

  return { capture, flush, isDisabled: () => disabled, pendingCount: () => pending.size };
}

// ─── reading: "top errors this week" ──────────────────────────────────────────

export interface StoredGroupRow {
  fingerprint: string; day: string; source: string; error_name: string; message: string;
  count: number; first_seen: string; last_seen: string; sample_request_id: string | null;
}

export interface TopError {
  fingerprint: string;
  source: string;
  errorName: string;
  message: string;
  total: number;
  /** One count per day of the window, oldest first. */
  byDay: number[];
  firstSeen: string;
  lastSeen: string;
  /** True when the group's first sighting is inside the window — a new error. */
  isNew: boolean;
  sampleRequestId: string | null;
}

/** The Israel days of the window ending today, oldest first. */
export function windowDays(days: number, today: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(israelToday(new Date(today.getTime() - i * 86_400_000)));
  return [...new Set(out)];
}

/**
 * Per-day rows → one entry per group, most frequent first. `seenBefore` holds the
 * fingerprints that also have a row from before the window; every other group is new.
 */
export function topErrors(rows: StoredGroupRow[], days: string[], seenBefore: Set<string> = new Set(), limit = 30): TopError[] {
  const idx = new Map(days.map((d, i) => [d, i]));
  const groups = new Map<string, TopError>();
  for (const r of rows) {
    const i = idx.get(r.day);
    if (i === undefined) continue;
    let g = groups.get(r.fingerprint);
    if (!g) {
      g = {
        fingerprint: r.fingerprint, source: r.source, errorName: r.error_name, message: r.message,
        total: 0, byDay: days.map(() => 0), firstSeen: r.first_seen, lastSeen: r.last_seen, isNew: false,
        sampleRequestId: r.sample_request_id,
      };
      groups.set(r.fingerprint, g);
    }
    const n = Number(r.count) || 0;
    g.total += n;
    g.byDay[i] += n;
    if (r.first_seen < g.firstSeen) g.firstSeen = r.first_seen;
    if (r.last_seen > g.lastSeen) { g.lastSeen = r.last_seen; g.sampleRequestId = r.sample_request_id ?? g.sampleRequestId; }
  }
  for (const g of groups.values()) g.isNew = !seenBefore.has(g.fingerprint);
  return [...groups.values()].sort((a, b) => b.total - a.total || (a.lastSeen < b.lastSeen ? 1 : -1)).slice(0, limit);
}
