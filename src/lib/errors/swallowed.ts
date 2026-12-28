import { routeReportHook } from '@/lib/sentry/route-report-hook';

/**
 * Best-effort failures, made visible (task 65).
 *
 * The server code has many deliberate `catch { /* best-effort *\/ }` blocks: a
 * delivery log, a telemetry row or a notification must never fail the request or
 * cron step that triggered it. That policy is right. Dropping the error on the
 * floor was not — a push-prefs read that failed every time looked exactly like one
 * that never ran. These helpers keep the control flow identical (nothing is
 * rethrown, the fallback value is the same) and write ONE warn line instead:
 *
 *   [swallowed] push.prefsByAthlete: PostgrestError 42P01 relation "x" does not exist
 *
 * Name, code and message only — never the error object, whose `config` (axios) or
 * `details` can carry a request body or an email. Emails in the message are masked.
 */

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function describeSwallowed(err: unknown): string {
  if (err == null) return 'unknown';
  const o = (typeof err === 'object' ? err : { message: String(err) }) as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof o.name === 'string' && o.name ? o.name : 'Error';
  const code = typeof o.code === 'string' || typeof o.code === 'number' ? ` ${o.code}` : '';
  const msg = typeof o.message === 'string' ? o.message : '';
  return `${name}${code} ${msg}`.replace(EMAIL, '[email]').trim().slice(0, 300);
}

/** How an error that never got an answer begins: the database client gives it no code, only `<name>: <what it said>`. */
const NO_ANSWER = /^(?:(?:Abort|Timeout|Fetch)Error\b|(?:\w*Error: )?(?:fetch failed|failed to fetch|network error|network request failed)\b)/i;
/** What an abort and a timeout have for a code: their old numbers, and lib/supabase/observe's. */
const ABORT_CODES: readonly unknown[] = [undefined, null, '', 20, 23, 'ABORT_ERR'];

/** The other side was not reached, or did not answer in time. Any other code, and any HTTP status, is an answer. */
function noAnswer(o: { name?: unknown; code?: unknown; message?: unknown; details?: unknown; cause?: { code?: unknown } | null }, status: number | undefined): boolean {
  if (status || !ABORT_CODES.includes(o.code)) return false;
  // A request that was too long also "fails to fetch": that one is ours to fix, not an outage.
  if (/HEADERS_OVERFLOW/.test(`${typeof o.details === 'string' ? o.details : ''} ${String(o.cause?.code ?? '')}`)) return false;
  return o.code === 'ABORT_ERR' || (typeof o.name === 'string' && NO_ANSWER.test(o.name)) || o.name === 'AuthRetryableFetchError'
    || (typeof o.message === 'string' && NO_ANSWER.test(o.message));
}

/**
 * Only the code (or the name) of an error, and its HTTP status when it has one: a database error's `details` can hold the
 * values of the row that was written, and an HTTP error's message or body whatever the other side sent.
 * `network` = nobody answered: an outage has no code of its own.
 * The error itself goes to the server's error reporting, for the console.error line this code is about to be part of.
 */
export function errorCode(err: unknown): string {
  const o = (err && typeof err === 'object' ? err : {}) as { name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown; response?: { status?: unknown } | null };
  const status = [o.status, o.statusCode, o.response?.status].find((s): s is number => typeof s === 'number');
  const what = noAnswer(o, status) ? 'network' : (typeof o.code === 'string' && o.code) || typeof o.code === 'number' ? String(o.code)
    : typeof o.name === 'string' && o.name ? o.name : 'unknown';
  const code = status === undefined || what === 'network' || String(status) === what ? what : `${what} ${status}`;
  try { routeReportHook()?.noted(err, code); } catch { /* reporting must never be the reason something fails */ }
  return code;
}

/** The fixed word at the start of a `word:what was said` error (lib/auth/synthetic-session). */
export const errorWord = (error: string | null | undefined): string => error?.split(':')[0] || 'unknown';

/** What an error said, with the database's code after it: the end of a `step what: what was said [code]` line. */
export const withCode = (err: unknown): string => {
  const e = err as { message?: unknown; code?: unknown } | null | undefined;
  return `${e?.message || 'failed'}${typeof e?.code === 'string' && e.code ? ` [${e.code}]` : ''}`;
};

/** The steps in a list of `step what: what was said` failures, each once, with the code and without what was said or whose it was. */
export const failedSteps = (failed: ReadonlyArray<string | null | undefined> | null | undefined): string =>
  [...new Set((failed ?? []).map((f) => {
    const step = /^[a-z_]+(?=$|[^:]{0,80}:)/i.exec(f ?? '')?.[0] ?? 'unknown';
    const code = / \[([0-9A-Z]{5}|PGRST\w{1,4})\]$/.exec(f ?? '')?.[1];
    return code ? `${step} ${code}` : step;
  }))].join(', ') || 'unknown';

/** Log a best-effort failure. Never throws. */
export function noteSwallowed(where: string, err: unknown): void {
  try {
    console.warn(`[swallowed] ${where}: ${describeSwallowed(err)}`);
  } catch { /* logging itself must never throw */ }
}

/** For `.catch(swallow('where'))` — resolves to undefined, like `.catch(() => {})`. */
export function swallow(where: string): (err: unknown) => undefined {
  return (err) => { noteSwallowed(where, err); return undefined; };
}

/** For `.catch(swallowAs('where', null))` — resolves to the given fallback. */
export function swallowAs<T>(where: string, fallback: T): (err: unknown) => T {
  return (err) => { noteSwallowed(where, err); return fallback; };
}
