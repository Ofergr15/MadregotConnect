import * as Sentry from '@sentry/nextjs';
import { inOwnHook } from '@/lib/sentry/own-hook';

/**
 * Watches every database call the server client makes, without changing what any call
 * returns. Three failures this exists to surface, each of which used to be silent:
 *
 *  1. **A read that failed.** Most call sites destructure only `data`
 *     (`const { data } = await supabase.from(...)`), so a refused or broken query reads as
 *     "no rows" and the screen shows an empty list or a zero instead of an error. The
 *     watcher reports the PostgREST error (table, status, code) to Sentry.
 *  2. **A read cut at the 1000-row ceiling.** PostgREST's `db-max-rows` returns the first
 *     1000 rows of an unpaged select and says so only in `Content-Range`. That has been
 *     found one bug report at a time (lib/supabase/paginate.ts, rowCapAudit.test.ts).
 *     The watcher reports any select that came back as exactly rows 0-999 without having
 *     asked for a limit or a range, so the next one is found before a member notices.
 *  3. **A call that hangs.** With no timeout a stuck call holds the function until Vercel
 *     kills it at maxDuration, and the route's own error handling never runs. Database
 *     reads and writes (`/rest/v1/`) now give up after a timeout, and the call returns an
 *     ordinary `{ error }` the route already knows how to handle. After that timeout the call is not
 *     repeated (`asFinal`).
 *
 * What is reported: table name, HTTP status, PostgREST error code, and which of the three
 * it was. Never a row, a filter value or a URL query (those can carry ids and emails).
 * Repeats of the same (kind, table, code) are dropped for ten minutes per instance.
 *
 * Errors the code expects and handles on purpose are not reported: a missing column or
 * table while a migration is unpasted (lib/supabase/schema-drift.ts), a duplicate key
 * (several locks are an INSERT that is meant to collide), and `.single()` finding no row.
 */

/** Default for `/rest/v1/` calls. Generous: the heaviest reads (a year of runs) take a few seconds. */
export const DEFAULT_DB_TIMEOUT_MS = 30_000;

/** PostgREST page ceiling on this project (lib/supabase/paginate.ts). */
const ROW_CAP = 1000;

/** Errors a route handles deliberately; reporting them would only be noise. */
export const EXPECTED_CODES = new Set([
  '42703', 'PGRST204', // column missing (migration not pasted yet) — schema-drift.ts
  '42P01', 'PGRST205', // table missing (same)
  '23505', // unique violation — cron_tick_locks, ledgers and claims are INSERTs meant to collide
  'PGRST116', // .single() found zero or several rows
]);

const REPEAT_MS = 10 * 60_000;
const lastSent = new Map<string, number>();

export type ObservedKind = 'db_error' | 'row_cap' | 'db_timeout';

export interface Observation {
  kind: ObservedKind;
  table: string;
  status?: number;
  code?: string;
  method: string;
}

/** The table (or rpc name) a PostgREST URL addresses: `/rest/v1/<table>` → `<table>`. */
export function tableOf(url: string): string | null {
  const m = /\/rest\/v1\/(rpc\/)?([^/?#]+)/.exec(url);
  return m ? (m[1] ? `rpc/${m[2]}` : m[2]) : null;
}

/**
 * True when a select came back as exactly the first page of a longer (or uncounted) result
 * without having asked for a page: the shape of a silent truncation.
 */
export function hitRowCap(url: string, method: string, requestHeaders: Headers, contentRange: string | null): boolean {
  if (method !== 'GET' || !contentRange) return false;
  const m = /^0-(\d+)\/(\*|\d+)$/.exec(contentRange.trim());
  if (!m || Number(m[1]) !== ROW_CAP - 1) return false;
  if (m[2] !== '*' && Number(m[2]) <= ROW_CAP) return false; // counted, and that was everything
  let search: URLSearchParams;
  try { search = new URL(url).searchParams; } catch { return false; }
  if (search.has('limit') || search.has('offset')) return false; // asked for a page: paging on purpose
  if (requestHeaders.has('range')) return false;
  return true;
}

function report(o: Observation, now = Date.now()): void {
  // The alert hook's reports are dropped: counted here, one would silence the next route's for ten minutes.
  if (inOwnHook()) {
    console.warn(`[supabase] ${o.kind} ${o.method} ${o.table} (alert hook)`);
    return;
  }
  const key = `${o.kind}:${o.table}:${o.code ?? o.status ?? ''}`;
  const prev = lastSent.get(key);
  if (prev !== undefined && now - prev < REPEAT_MS) return;
  lastSent.set(key, now);
  const message = o.kind === 'row_cap'
    ? `Supabase read hit the ${ROW_CAP}-row cap unpaged: ${o.table}`
    : o.kind === 'db_timeout'
      ? `Supabase call timed out: ${o.method} ${o.table}`
      : `Supabase ${o.method} ${o.table} failed (${o.code ?? o.status})`;
  console.warn(`[supabase] ${message}`);
  try {
    Sentry.captureMessage(message, {
      level: 'warning',
      tags: { supabase_kind: o.kind, supabase_table: o.table, ...(o.code ? { supabase_code: o.code } : {}), ...(o.status ? { supabase_status: String(o.status) } : {}) },
      fingerprint: ['supabase', o.kind, o.table, o.code ?? String(o.status ?? '')],
    });
  } catch { /* monitoring must never break a request */ }
}

/** Test hook: forget what was already reported. */
export function resetObservations(): void {
  lastSent.clear();
}

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.clone().json()) as { code?: unknown } | null;
    return typeof body?.code === 'string' ? body.code : undefined;
  } catch {
    return undefined;
  }
}

function isTimeout(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name;
  return name === 'TimeoutError';
}

/**
 * Our own timeout, as the Supabase client has to see it. Its library repeats a read whose fetch failed three more times (1, 2
 * and 4 s apart) and stops only for the name AbortError or this code, so a read given 30 s held its caller for 127 s, longer than
 * a cron lives. The name and the message stay: they say it timed out, and the code never reaches the caller of `from()`.
 * A dropped connection, a 503 and a caller's own signal are not this, and go on as they were.
 * DB_REPEAT_AFTER_TIMEOUT=1 on the server brings the repeats back.
 */
function asFinal(e: unknown): unknown {
  if (process.env.DB_REPEAT_AFTER_TIMEOUT === '1') return e;
  return Object.assign(new Error((e as Error).message), { name: 'TimeoutError', code: 'ABORT_ERR' });
}

export interface ObserveOptions {
  /** Per-call timeout for `/rest/v1/` requests. 0 = none (used for Data Cache reads, see server.ts). */
  timeoutMs: number;
  /** A shorter one for reads alone (GET, HEAD). Writes and rpc keep `timeoutMs`; it never makes a read wait longer than that. */
  readTimeoutMs?: number;
  /** Where reports go; Sentry + console by default. Tests pass a spy. */
  onObserve?: (o: Observation) => void;
}

/**
 * Wrap the fetch the Supabase client uses. Only PostgREST calls (`/rest/v1/`) are watched
 * or timed out: storage uploads and auth admin calls pass through untouched, since a large
 * video upload legitimately takes longer than any database call should.
 */
export function observedFetch(inner: typeof fetch, opts: ObserveOptions): typeof fetch {
  const emit = opts.onObserve ?? ((o: Observation) => report(o));
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const table = tableOf(url);
    if (!table) return inner(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();

    let callInit = init;
    let timeout: AbortSignal | undefined;
    let signal: AbortSignal | undefined;
    if (opts.timeoutMs > 0) {
      const short = method === 'GET' || method === 'HEAD' ? opts.readTimeoutMs : undefined;
      timeout = AbortSignal.timeout(short ? Math.min(short, opts.timeoutMs) : opts.timeoutMs);
      signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      callInit = { ...init, signal };
    }

    let res: Response;
    try {
      res = await inner(input, callInit);
    } catch (e) {
      if (isTimeout(e)) emit({ kind: 'db_timeout', table, method });
      // Ours, and not a time limit the caller gave: the signal carries the reason of whichever came first.
      throw isTimeout(e) && timeout?.aborted && signal?.reason === timeout.reason ? asFinal(e) : e;
    }

    try {
      if (res.status >= 400) {
        const code = await errorCode(res);
        if (!code || !EXPECTED_CODES.has(code)) emit({ kind: 'db_error', table, status: res.status, code, method });
      } else if (hitRowCap(url, method, new Headers(init?.headers), res.headers.get('content-range'))) {
        emit({ kind: 'row_cap', table, method });
      }
    } catch { /* never let the watcher change the answer */ }
    return res;
  }) as typeof fetch;
}
