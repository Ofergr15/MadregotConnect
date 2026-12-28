import { createHash } from 'node:crypto';
import * as Sentry from '@sentry/nextjs';
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';
import { fromConsoleArgs, messageTemplate } from '@/lib/observability/error-groups';
import { errorFields, isNetworkError } from '@/lib/observability/log';
import { routeTag } from './report-route-error';
import { ROUTE_REPORT_HOOK, type NotedError, type RouteReportHook } from './route-report-hook';

/**
 * Every API 5xx reaches Sentry (Q-052). `onRequestError` sees only what was thrown OUT
 * of a handler, and nearly every route catches its own error and answers 500 itself.
 *
 * Installed once at server start (src/instrumentation.ts) instead of wrapped around ~490
 * route files, so a new route is covered without remembering anything:
 *  - `Response.json` (which `NextResponse.json` calls) reports any status >= 500;
 *  - `console.error` remembers the last error logged in THIS request, so the event carries
 *    the real error and its stack: a catch block logs it, then answers a fixed message.
 *
 * Not seen here: a 5xx built with `new Response(...)`. A route doing that calls
 * reportRouteError itself; `sentryCapture5xx.test.ts` fails when one doesn't.
 *
 * No header or query leaves, and no part of the answer's body. An answer that nothing logged is
 * reported by its route, status, method and a short one-way hash of its fixed `error` text
 * (`answerMark`), so two different failures of one route stay two issues. A logged error is rebuilt from its name, message
 * (ids, emails, numbers and Hebrew stripped) and stack, never sent with its `config` (an axios error carries the password).
 *
 * A line that holds only `errorCode(err)` (lib/errors/swallowed.ts) still brings its error: the code hands it over here.
 */

interface RequestState {
  /** Last error logged in this request and not reported yet. */
  pending?: { error: Error; synthetic: boolean };
  /** Raw error an explicit reportRouteError already sent. */
  sent?: unknown;
  reported: boolean;
}

const states = new WeakMap<object, RequestState>();

function currentState(): { route: string; state: RequestState } | null {
  const store = workAsyncStorage.getStore();
  if (!store) return null;
  let state = states.get(store);
  if (!state) states.set(store, (state = { reported: false }));
  return { route: routeTag(store.route), state };
}

/**
 * The error the last errorCode() was asked about. One slot is enough: a line is logged in the same breath as its code is
 * read, and the slot is empty again right after. The request it belongs to is kept with it and compared, so no other
 * request can take it.
 */
let noted: (NotedError & { store: object | undefined }) | undefined;

function note(err: unknown, code: string): void {
  if (err == null) return;
  const mine = { err, code, store: workAsyncStorage.getStore() as object | undefined };
  noted = mine;
  queueMicrotask(() => { if (noted === mine) noted = undefined; });
}

const holds = (arg: unknown, code: string): boolean =>
  typeof arg === 'string' ? arg.includes(code)
    : !!arg && typeof arg === 'object' && !(arg instanceof Error) && Object.values(arg).some((v) => typeof v === 'string' && v.includes(code));

function behind(args: unknown[]): NotedError | undefined {
  if (!noted || noted.store !== workAsyncStorage.getStore()) return undefined;
  const { err, code } = noted;
  return args.some((a) => holds(a, code)) ? { err, code } : undefined;
}

/** The first line of a stack is the message as it was: only the frames stay, under the scrubbed one. */
function framesUnder(error: Error, stack: string): string {
  return [`${error.name}: ${error.message}`, ...stack.split('\n').filter((l) => /^\s+at /.test(l))].join('\n');
}

/** The error as it may leave: name, scrubbed message, stack (none for a network error). */
function safeError(args: unknown[], from: NotedError | undefined): RequestState['pending'] {
  const raw = args.find((a): a is Error => a instanceof Error);
  if (raw) {
    const { errorName, message } = errorFields(raw);
    const error = new Error(messageTemplate(message));
    error.name = errorName;
    const network = isNetworkError(raw);
    error.stack = network || !raw.stack ? undefined : framesUnder(error, raw.stack);
    return { error, synthetic: network || !raw.stack };
  }
  if (from?.err instanceof Error) {
    // Its text was kept out of the log on purpose, so what leaves here is its shape: no address, id, number or quoted value.
    const { errorName, message } = errorFields(from.err);
    const error = new Error(messageTemplate(message));
    error.name = errorName;
    const network = isNetworkError(from.err) || !from.err.stack;
    error.stack = network ? undefined : framesUnder(error, from.err.stack!);
    return { error, synthetic: network };
  }
  const line = fromConsoleArgs(args, from);
  if (!line) return undefined;
  const error = new Error(messageTemplate([line.source, line.message].filter(Boolean).join(': ')));
  error.name = line.errorName;
  return { error, synthetic: true };
}

function noteLogged(args: unknown[]): void {
  const current = currentState();
  const from = behind(args);
  if (!current || (current.state.sent !== undefined && (args.includes(current.state.sent) || from?.err === current.state.sent))) return;
  current.state.pending = safeError(args, from) ?? current.state.pending;
}

/** Structured codes a deliberate 501/503 carries. Never free text: a real outage can say "unavailable". */
const DELIBERATE_CODES = new Set(['not-migrated', 'migration-pending', 'migration_pending', 'NOT_SET_UP', 'not-set-up']);

/**
 * Q-164: ~136 sites answer 501/503 on purpose when a table/column is missing or a
 * feature isn't set up (tableMissing, columnsMissing, NOT_SET_UP). They are states,
 * not failures: no event and no flush(2000) holding the function open. Only structured
 * markers count; a 501/503 with prose only, or one where a real error was logged,
 * still reports (as a warning).
 */
export function isDeliberateUnavailable(status: number, body: unknown, errorLogged = false): boolean {
  if (status !== 501 && status !== 503) return false;
  if (errorLogged) return false;
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (b.tableMissing === true || b.columnsMissing === true || b.notSetUp === true || b.NOT_SET_UP === true) return true;
  return typeof b.code === 'string' && DELIBERATE_CODES.has(b.code);
}

/**
 * Which of a route's answers this was, without its words: a hash of the `error` text's template.
 * To find the text behind a mark, hash the route's own texts: sha256(messageTemplate(text)), first 10.
 */
export function answerMark(body: unknown): string {
  const said = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
  if (typeof said !== 'string' || !said) return '';
  return createHash('sha256').update(messageTemplate(said)).digest('hex').slice(0, 10);
}

const METHOD = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/;

/** The request's method as Sentry's own wrappers noted it ("POST /api/x", or the request itself); '' when neither did. */
function requestMethod(): string {
  try {
    const named = METHOD.exec(Sentry.getCurrentScope().getScopeData().transactionName ?? '');
    if (named) return named[1];
    const seen = Sentry.getIsolationScope().getScopeData().sdkProcessingMetadata.normalizedRequest?.method;
    return METHOD.exec(seen ?? '')?.[1] ?? '';
  } catch {
    return '';
  }
}

function report(status: number, body: unknown): void {
  const current = currentState();
  const state = current?.state;
  if (isDeliberateUnavailable(status, body, !!state?.pending)) return;
  // Already reported, and nothing new was logged since: the same failure, answered.
  if (state?.reported && !state.pending) return;

  const route = current?.route ?? 'unknown';
  const pending = state?.pending;
  const mark = pending ? '' : answerMark(body);
  const error = pending?.error ?? new Error(`${status} from ${route}${mark ? ` #${mark}` : ''}`);
  if (state) {
    state.pending = undefined;
    state.reported = true;
  }

  Sentry.captureException(error, {
    tags: { route, status: String(status) },
    // 501/503 are mostly deliberate ("not configured", "migration not applied").
    level: status === 501 || status === 503 ? 'warning' : 'error',
    // An error we built has no stack of its own to group by.
    ...(!pending ? { fingerprint: ['api-5xx', route, String(status), requestMethod(), mark] } : {}),
    ...(pending?.synthetic ? { fingerprint: ['api-5xx', route, String(status), messageTemplate(error.message)] } : {}),
  });
  keepAliveUntilSent();
}

/** Vercel freezes the function once it has answered; hold it until the event is out. */
function keepAliveUntilSent(): void {
  const holder = globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined>;
  const waitUntil = holder[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil;
  if (waitUntil) waitUntil(Promise.resolve(Sentry.flush(2000)).catch(() => {}));
}

/** Install once per process. Returns the undo, for tests. */
export function installCapture5xx(): () => void {
  const holder = globalThis as { [ROUTE_REPORT_HOOK]?: RouteReportHook };
  if (holder[ROUTE_REPORT_HOOK]) return () => {};

  const originalJson = Response.json;
  const originalError = console.error;

  const json: typeof Response.json = (body, init) => {
    const res = originalJson.call(Response, body, init);
    if (res.status >= 500) {
      try { report(res.status, body); } catch { /* never the reason a route fails */ }
    }
    return res;
  };
  const error: typeof console.error = (...args) => {
    originalError.apply(console, args);
    try { noteLogged(args); } catch { /* never break logging */ } finally { noted = undefined; }
  };
  Response.json = json;
  console.error = error;
  // Route bundles hold their own copy of report-route-error.ts, so it reaches us through globalThis.
  holder[ROUTE_REPORT_HOOK] = {
    reported: (err) => {
      const state = currentState()?.state;
      if (state) Object.assign(state, { pending: undefined, sent: err, reported: true });
      keepAliveUntilSent();
    },
    noted: note,
    behind,
  };

  return () => {
    if (Response.json === json) Response.json = originalJson;
    if (console.error === error) console.error = originalError;
    delete holder[ROUTE_REPORT_HOOK];
  };
}
