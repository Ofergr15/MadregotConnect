import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac } from 'node:crypto';
import { safePath } from '@/lib/garmin/auth-guard';
import { looksLikeTimeout } from '@/lib/http/timeout';

/**
 * Outbound gateway — PR 1 of the Garmin/Strava gateway plan (Q-188, design/api-gateway-18-12.md):
 * OBSERVE ONLY. Every Garmin and Strava HTTP call goes through `outboundCall`, which runs the call
 * unchanged — same value back, same error thrown, no retry, no limit, no wait — and writes one
 * structured line per call plus a per-run tally.
 *
 * Where it sits relative to the existing retry logic: INSIDE it. `withRetry` (Strava) and
 * `retryOn429` (Garmin OAuth) call the gateway once per attempt, so a count is a real HTTP
 * request and a retried 429 shows up as two lines.
 *
 * The log line never carries a token, a query string, an email or a raw athlete id:
 *   - endpoint: the URL's pathname only (safePath), with id-like segments replaced by `:id`;
 *   - athlete: an HMAC of whatever account reference the caller had, 10 hex chars;
 *   - status: read from the response (`status` on a fetch Response / axios response) or from the
 *     error (`response.status`, `status`, or garmin-connect's "ERROR: (429)" message) — the
 *     error's message and body are never logged.
 *
 * Counters live in memory: per run (an AsyncLocalStorage scope opened by `withOutboundRun`,
 * which monitorCron does for every cron) and nothing else. No DB, no migration.
 */

export type OutboundProvider = 'garmin' | 'strava';

export type OutboundOutcome = 'ok' | 'http_error' | 'timeout' | 'error';

export interface OutboundMeta {
  provider: OutboundProvider;
  /** Short stable name of the operation, e.g. `activities_list`, `oauth_exchange`. */
  op: string;
  /** URL or path of the call. Reduced to a pathname with ids masked before it is logged. */
  endpoint?: string;
  /** Any account reference (athlete id, email). Only its HMAC is logged. */
  account?: string | null;
  /** Extra booleans/numbers to add to the line, read after the call (e.g. "oauth2 refreshed"). */
  annotate?: () => Record<string, boolean | number>;
}

export interface OutboundRecord {
  provider: OutboundProvider;
  op: string;
  endpoint: string;
  status: number | null;
  outcome: OutboundOutcome;
  ms: number;
  is429: boolean;
  athlete?: string;
  run?: string;
  [extra: string]: string | number | boolean | null | undefined;
}

export interface OutboundOpTally {
  calls: number;
  r429: number;
  failed: number;
  ms: number;
  statuses: Record<string, number>;
}

export interface OutboundRun {
  name: string;
  startedAt: number;
  calls: number;
  r429: number;
  /** Keyed `provider:op`. */
  ops: Record<string, OutboundOpTally>;
}

export interface OutboundRunSummary {
  run: string;
  calls: number;
  r429: number;
  ms: number;
  providers: Partial<Record<OutboundProvider, { calls: number; r429: number; failed: number }>>;
  ops: Record<string, OutboundOpTally>;
}

// ── sink ────────────────────────────────────────────────────────────────────

type Sink = (kind: 'call' | 'run', payload: OutboundRecord | OutboundRunSummary) => void;

/** Vercel runtime log. Silent under vitest so thousands of mocked calls don't flood the output. */
const defaultSink: Sink = (kind, payload) => {
  if (process.env.VITEST) return;
  console.info(kind === 'call' ? '[outbound]' : '[outbound-run]', JSON.stringify(payload));
};

let sink: Sink = defaultSink;

/** Tests only: capture what would be logged. `null` restores the default. */
export function setOutboundSink(next: Sink | null): void {
  sink = next ?? defaultSink;
}

function emit(kind: 'call' | 'run', payload: OutboundRecord | OutboundRunSummary): void {
  try {
    sink(kind, payload);
  } catch {
    // logging must never change the call's outcome
  }
}

// ── redaction ───────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pathname only, id-like segments masked: numbers, UUIDs, long opaque tokens. */
export function safeEndpoint(endpoint: string | undefined): string {
  if (!endpoint) return '';
  const path = safePath(endpoint).split('#')[0];
  return path
    .split('/')
    .map((seg) => {
      if (!seg) return seg;
      if (/^\d+$/.test(seg) || UUID.test(seg)) return ':id';
      if (seg.length >= 16 && /^[A-Za-z0-9_%.=-]+$/.test(seg) && /\d/.test(seg)) return ':id';
      return seg;
    })
    .join('/')
    .slice(0, 160);
}

/** Non-reversible short key for an account reference. Never the reference itself. */
export function athleteKey(ref: string | null | undefined): string | undefined {
  if (ref == null || ref === '') return undefined;
  const salt = process.env.ENCRYPTION_KEY || 'outbound-gateway';
  return createHmac('sha256', salt).update(`outbound:${ref}`).digest('hex').slice(0, 10);
}

// ── status ──────────────────────────────────────────────────────────────────

function httpStatus(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599 ? v : null;
}

/** Status of a successful call's value: only a response object (has `headers`) counts. */
export function statusFromValue(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { status?: unknown; headers?: unknown };
  if (v.headers == null) return null;
  return httpStatus(v.status);
}

/** Status of a failed call: axios `response.status`, a typed `status`/`statusCode`, or garmin-connect's message. */
export function statusFromError(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { response?: { status?: unknown }; status?: unknown; statusCode?: unknown; message?: unknown };
  const direct = httpStatus(e.response?.status) ?? httpStatus(e.status) ?? httpStatus(e.statusCode);
  if (direct != null) return direct;
  // garmin-connect: `ERROR: (429), Too Many Requests, {...}`
  const m = typeof e.message === 'string' ? /\((\d{3})\)/.exec(e.message) : null;
  return m ? httpStatus(Number(m[1])) : null;
}

// ── runs ────────────────────────────────────────────────────────────────────

const runScope = new AsyncLocalStorage<OutboundRun>();

/** The run the current async context belongs to, if any. */
export function currentOutboundRun(): OutboundRun | undefined {
  return runScope.getStore();
}

export function summarizeOutboundRun(run: OutboundRun): OutboundRunSummary {
  const providers: OutboundRunSummary['providers'] = {};
  let ms = 0;
  for (const [key, t] of Object.entries(run.ops)) {
    const provider = key.split(':')[0] as OutboundProvider;
    const p = (providers[provider] ??= { calls: 0, r429: 0, failed: 0 });
    p.calls += t.calls;
    p.r429 += t.r429;
    p.failed += t.failed;
    ms += t.ms;
  }
  return { run: run.name, calls: run.calls, r429: run.r429, ms, providers, ops: run.ops };
}

/**
 * Count every outbound call made inside `fn` (across awaits) and log one summary line when it
 * settles. Nested runs count into the outer one. `fn`'s value and error pass through untouched.
 * The summary is logged only when a call was made, unless `always` is set.
 */
export async function withOutboundRun<T>(name: string, fn: () => Promise<T> | T, opts: { always?: boolean } = {}): Promise<T> {
  if (runScope.getStore()) return fn();
  const run: OutboundRun = { name, startedAt: Date.now(), calls: 0, r429: 0, ops: {} };
  try {
    return await runScope.run(run, fn);
  } finally {
    if (run.calls > 0 || opts.always) emit('run', summarizeOutboundRun(run));
  }
}

function tally(run: OutboundRun | undefined, rec: OutboundRecord): void {
  if (!run) return;
  const key = `${rec.provider}:${rec.op}`;
  const t = (run.ops[key] ??= { calls: 0, r429: 0, failed: 0, ms: 0, statuses: {} });
  const statusKey = rec.status != null ? String(rec.status) : rec.outcome;
  t.calls += 1;
  t.ms += rec.ms;
  t.statuses[statusKey] = (t.statuses[statusKey] ?? 0) + 1;
  if (rec.outcome !== 'ok') t.failed += 1;
  if (rec.is429) {
    t.r429 += 1;
    run.r429 += 1;
  }
  run.calls += 1;
}

// ── the call ────────────────────────────────────────────────────────────────

function record(meta: OutboundMeta, started: number, result: { value: unknown } | { error: unknown }): void {
  try {
    const ms = Math.max(0, Math.round(performance.now() - started));
    let status: number | null;
    let outcome: OutboundOutcome;
    if ('error' in result) {
      status = statusFromError(result.error);
      outcome = status != null ? 'http_error' : looksLikeTimeout(result.error) ? 'timeout' : 'error';
    } else {
      status = statusFromValue(result.value);
      outcome = status != null && status >= 400 ? 'http_error' : 'ok';
    }
    const run = runScope.getStore();
    const rec: OutboundRecord = {
      provider: meta.provider,
      op: meta.op,
      endpoint: safeEndpoint(meta.endpoint),
      status,
      outcome,
      ms,
      is429: status === 429,
    };
    const athlete = athleteKey(meta.account);
    if (athlete) rec.athlete = athlete;
    if (run) rec.run = run.name;
    if (meta.annotate) {
      for (const [k, v] of Object.entries(meta.annotate())) {
        if ((typeof v === 'boolean' || typeof v === 'number') && !(k in rec)) rec[k] = v;
      }
    }
    tally(run, rec);
    emit('call', rec);
  } catch {
    // observation only: never let it change what the caller sees
  }
}

/**
 * Run one outbound call. Returns exactly what `fn` resolves to and rethrows exactly what it
 * throws. Adds no retry, no wait and no limit.
 */
export async function outboundCall<T>(meta: OutboundMeta, fn: () => Promise<T>): Promise<T> {
  const started = performance.now();
  let value: T;
  try {
    value = await fn();
  } catch (error) {
    record(meta, started, { error });
    throw error;
  }
  record(meta, started, { value });
  return value;
}

export const gateway = { call: outboundCall, run: withOutboundRun, current: currentOutboundRun };
