import { isFeatureKey } from '@/lib/features/flags';
import { SAFE_ID } from '@/lib/observability/request-id';

/**
 * What the app is allowed to tell the server about its own failures.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 *
 * Five of the eleven detectors in `detectors.ts` could not be written at all,
 * because nothing in the database knows what happened in the browser. A chunk
 * that 404s after a deploy, a page that renders empty, a form somebody filled in
 * and lost — every one of those is invisible from the server, and the athlete's
 * version of the report is "it didn't work". `client_events` is the smallest
 * table that makes those five answerable.
 *
 * ── THE RULES OF THE WIRE ───────────────────────────────────────────────────
 *
 * 1. NO IDENTITY IN THE BODY. The athlete is taken from the session, never from
 *    what was posted. The client cannot report an event as somebody else, which
 *    is the same rule the whole `x-user-email` sweep was about.
 * 2. THE VERSION IS THE CLIENT'S. `app_version` is the one field that must come
 *    from the browser: the entire point of `stuck_version` is that the client is
 *    running an OLDER build than the server, so stamping the server's version
 *    would erase the only signal. It is shape-checked, not trusted.
 * 3. NO FREE-TEXT SURFACE. `kind` is an allow-list, `message` is truncated, and
 *    a batch is capped. This endpoint is a funnel into a table; it must not be
 *    usable as storage.
 * 4. NOTHING PERSONAL. A message is an error string and a route is a path. No
 *    form VALUES are ever sent — `form_abandon` reports that a form was
 *    abandoned, not what was in it. Anything else would mean a bug board that
 *    quietly accumulates the club's private data.
 */

/**
 * The five kinds, and what each one is FOR. Adding a sixth means adding a
 * detector that reads it — a kind nothing detects is data collected for its own
 * sake, which is the thing that makes a table like this grow forever.
 *
 * The one exception is the TRACE kinds below (`TRACE_EVENT_KINDS`). They have no
 * detector; their reader is a person: the staff session-trace route
 * (`GET /api/admin/session-trace`, owner + admin), answering "what did this tester
 * do, on which screen, and which call failed". That reader, a 14-day retention
 * (`client_events_trace` in lib/retention/policy.ts) and the per-athlete
 * `native_trace` cohort are what justify keeping them. The detectors never see
 * them: `lib/bugs/run.ts` reads `CLIENT_EVENT_KINDS` only.
 *
 *  · `error`        — an uncaught exception or rejected promise. → client_error
 *  · `api_error`    — a call to our own API came back 5xx.       → server_error
 *  · `blank`        — the page settled with nothing in it.       → blank_screen
 *  · `form_abandon` — a form was typed into and then left.       → dropped_form
 *  · `boot`         — the app started, and on which build.       → stuck_version
 */
export const CLIENT_EVENT_KINDS = ['error', 'api_error', 'blank', 'form_abandon', 'boot'] as const;

export type ClientEventKind = (typeof CLIENT_EVENT_KINDS)[number];

/** One event as the browser posts it. */
export interface ClientEventInput {
  kind: string;
  route?: string | null;
  message?: string | null;
  appVersion?: string | null;
}

/** One event as it is stored. `athlete_id` is added by the route from the session. */
export interface ClientEventPayload {
  kind: ClientEventKind;
  route: string | null;
  message: string | null;
  app_version: string | null;
}

/** A stored row, as the detectors read it back. */
export interface ClientEventRow {
  id: string;
  athlete_id: string | null;
  kind: string;
  route: string | null;
  message: string | null;
  app_version: string | null;
  created_at: string;
}

/** Enough for a whole page's worth of trouble; not enough to be a write API. */
export const MAX_BATCH = 20;
const MAX_MESSAGE = 500; // room for the crash's first stack frames (CrashScreen)
const MAX_ROUTE = 120;

/** `2.40.99`, and nothing else. A version is three numbers. */
const VERSION_SHAPE = /^\d+\.\d+\.\d+$/;

/**
 * A path, with the query string removed.
 *
 * The query string is dropped rather than truncated: it is the one part of a URL
 * that carries tokens and ids, and `/join/abc123?token=…` on a bug board is a
 * credential on a bug board. Route ids are kept — `/dashboard/teammate/<uuid>`
 * is how you find out a page only breaks for one person.
 */
function cleanRoute(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const path = raw.split('?')[0].split('#')[0].trim();
  if (!path.startsWith('/')) return null;
  return path.slice(0, MAX_ROUTE);
}

/**
 * Validate and trim a posted batch. Pure, so the rules can be tested against the
 * shapes that actually arrive rather than against a mock of the route.
 *
 * Bad events are DROPPED, not rejected: one malformed entry in a batch of twelve
 * must not lose the other eleven, and a reporter that gets a 400 back has no way
 * to tell which event it was about.
 */
export function sanitiseEvents(body: unknown): ClientEventPayload[] {
  const raw = Array.isArray(body) ? body : (body as { events?: unknown })?.events;
  if (!Array.isArray(raw)) return [];

  const out: ClientEventPayload[] = [];
  for (const item of raw.slice(0, MAX_BATCH)) {
    const e = item as ClientEventInput;
    if (!e || typeof e !== 'object') continue;
    if (!CLIENT_EVENT_KINDS.includes(e.kind as ClientEventKind)) continue;

    const message = typeof e.message === 'string' ? e.message.trim().slice(0, MAX_MESSAGE) : '';
    out.push({
      kind: e.kind as ClientEventKind,
      route: cleanRoute(e.route),
      message: message || null,
      app_version:
        typeof e.appVersion === 'string' && VERSION_SHAPE.test(e.appVersion) ? e.appVersion : null,
    });
  }
  return out;
}

// ── TRACE KINDS (tester session trace, flag `native_trace`) ─────────────────
//
// The same four rules, applied to a stricter wire:
//  1. No identity in the body: `athlete_id` is still the session's. Any
//     `athleteId` / `email` / `name` key on an event is simply never read.
//     `launch` is a random per-launch UUID; it is validated as a UUID and nothing more.
//  2. The version is the client's: `appVersion` is shape-checked (x.y.z), `build` is digits.
//  3. No free-text surface: `message` is ALWAYS null; every other field is an
//     enum, a bounded int, or a code that must match a fixed charset.
//  4. Nothing personal: the API route is RE-TEMPLATED here, server-side, so a
//     client bug cannot store an id, a slug or a query value. Unknown flag keys go.

/**
 *  · `screen_view`   — a fixed screen code (`feed`, `run_detail`, `mgmt.people`)
 *  · `action`        — a templated button / accessibility id (`academy-note-:id`)
 *  · `api_result`    — one call to OUR api: route template, method, status, ms, x-request-id
 *  · `flag_snapshot` — the feature keys that were on
 *  · `app_version`   — version + build, once per launch
 */
export const TRACE_EVENT_KINDS = ['screen_view', 'action', 'api_result', 'flag_snapshot', 'app_version'] as const;
export type TraceEventKind = (typeof TRACE_EVENT_KINDS)[number];

/** A tester's flush is 40 events; 50 leaves slack. Detector kinds keep MAX_BATCH. */
export const MAX_TRACE_BATCH = 50;
/** The POST body cap for /api/client-events (both kinds of event). Over it → 413. */
export const CLIENT_EVENTS_MAX_BYTES = 64 * 1024;
/** Trace POSTs per athlete per minute (in-memory, per instance: a soft brake). */
export const TRACE_POSTS_PER_MINUTE = 20;
/** Hard cap: trace rows per athlete in the last 24 h. */
export const TRACE_ROWS_PER_DAY = 5_000;
/** The most feature keys one snapshot may carry. */
export const MAX_TRACE_FLAGS = 250;

const TRACE_CODE = /^[a-z0-9_.:-]{1,64}$/;
const ROUTE_WORD = /^[a-z][a-z_-]{0,39}$/;
const BUILD_SHAPE = /^\d{1,6}$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
const MAX_MS = 120_000;
const MAX_SEQ = 2_147_483_647;
const PAST_MS = 48 * 3_600_000;
const FUTURE_MS = 5 * 60_000;

/** One trace event as it is stored (the 459 columns). `athlete_id` is added by the route. */
export interface TraceEventPayload {
  kind: TraceEventKind;
  /** screen code, action code or api route template. */
  route: string | null;
  /** Always null for trace kinds (rule 3). */
  message: null;
  app_version: string | null;
  client_at: string;
  seq: number | null;
  launch_id: string | null;
  method: (typeof METHODS)[number] | null;
  status: number | null;
  duration_ms: number | null;
  request_id: string | null;
  build: string | null;
  flags: string[] | null;
}

/**
 * An api path, as a template. Only our own api (`api/...` or `/api/...`); the query
 * and fragment are dropped; every segment that is not a plain lowercase word
 * (`/^[a-z][a-z_-]{0,39}$/`) becomes `:id` — uuids, numbers, dates, emails, Hebrew,
 * mixed case. Returns null for anything that is not an api path.
 *
 * Residual risk, written down on purpose: a lowercase-letters-only id (a slug)
 * survives as a word. Nothing in our api routes takes such an id in the path today.
 */
export function templateApiRoute(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const path = raw.split('?')[0].split('#')[0].trim();
  const body = path.startsWith('/api/') ? path.slice(5) : path.startsWith('api/') ? path.slice(4) : null;
  if (body === null) return null;
  const segs = body.split('/').filter(Boolean).map(seg => (ROUTE_WORD.test(seg) ? seg : ':id'));
  if (!segs.length) return null;
  return `/api/${segs.join('/')}`.slice(0, MAX_ROUTE);
}

function intIn(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

/** Device time, clamped to [now − 48 h, now + 5 min]; anything else (or nothing) is the receive time. */
function clampAt(v: unknown, nowMs: number): string {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  if (!Number.isFinite(t) || t < nowMs - PAST_MS || t > nowMs + FUTURE_MS) return new Date(nowMs).toISOString();
  return new Date(t).toISOString();
}

/** True when a posted body carries at least one event whose kind is a trace kind. */
export function hasTraceKinds(body: unknown): boolean {
  const raw = Array.isArray(body) ? body : (body as { events?: unknown })?.events;
  return Array.isArray(raw) && raw.some(e => !!e && typeof e === 'object'
    && (TRACE_EVENT_KINDS as readonly string[]).includes((e as { kind?: unknown }).kind as string));
}

/**
 * Validate a posted batch's TRACE events (detector kinds are ignored here; they go
 * through `sanitiseEvents`). Pure. Bad events are dropped, not rejected, as above.
 * Reads at most MAX_TRACE_BATCH entries of the posted array.
 */
export function sanitiseTraceEvents(body: unknown, nowMs: number = Date.now()): TraceEventPayload[] {
  const raw = Array.isArray(body) ? body : (body as { events?: unknown })?.events;
  if (!Array.isArray(raw)) return [];

  const out: TraceEventPayload[] = [];
  for (const item of raw.slice(0, MAX_TRACE_BATCH)) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    const kind = e.kind as TraceEventKind;
    if (!(TRACE_EVENT_KINDS as readonly string[]).includes(kind)) continue;

    const row: TraceEventPayload = {
      kind,
      route: null,
      message: null,
      app_version: typeof e.appVersion === 'string' && VERSION_SHAPE.test(e.appVersion) ? e.appVersion : null,
      client_at: clampAt(e.at, nowMs),
      seq: intIn(e.seq, 0, MAX_SEQ),
      launch_id: typeof e.launch === 'string' && UUID_SHAPE.test(e.launch) ? e.launch.toLowerCase() : null,
      method: null,
      status: null,
      duration_ms: null,
      request_id: null,
      build: null,
      flags: null,
    };

    if (kind === 'screen_view' || kind === 'action') {
      const code = kind === 'screen_view' ? e.screen : e.action;
      if (typeof code !== 'string' || !TRACE_CODE.test(code)) continue;
      row.route = code;
    } else if (kind === 'api_result') {
      const route = templateApiRoute(e.route);
      const method = typeof e.method === 'string' ? e.method.toUpperCase() : '';
      const status = intIn(e.status, 0, 599);
      if (!route || !(METHODS as readonly string[]).includes(method) || status === null) continue;
      row.route = route;
      row.method = method as TraceEventPayload['method'];
      row.status = status;
      row.duration_ms = intIn(e.ms, 0, MAX_MS);
      row.request_id = typeof e.rid === 'string' && SAFE_ID.test(e.rid) ? e.rid : null;
    } else if (kind === 'flag_snapshot') {
      if (!Array.isArray(e.on)) continue;
      const keys = [...new Set(e.on.filter(k => isFeatureKey(k)) as string[])].sort().slice(0, MAX_TRACE_FLAGS);
      row.flags = keys;
    } else {
      // app_version: the version is the point of the event, so a bad one drops it.
      const version = typeof e.version === 'string' && VERSION_SHAPE.test(e.version) ? e.version : null;
      if (!version) continue;
      row.app_version = version;
      row.build = typeof e.build === 'string' && BUILD_SHAPE.test(e.build) ? e.build : null;
    }
    out.push(row);
  }
  return out;
}

/**
 * Collapse an error message to its SHAPE, so the same bug from twelve phones is
 * one finding rather than twelve.
 *
 * What gets stripped is everything that varies per occurrence and carries no
 * diagnostic weight: the content hash in a chunk name, line and column numbers,
 * ids, quoted values. Without this, `Loading chunk 4f3a1b failed` and
 * `Loading chunk 9c02de failed` are two unrelated problems and the one real
 * finding — a deploy that broke the cache — never reaches two people.
 */
export function errorShape(message: string | null): string {
  if (!message) return '(no message)';
  return message
    .replace(/https?:\/\/[^\s)]+/g, '<url>')
    // A build hash: hex, and it must contain a digit, or `decade` and `faced` get
    // eaten out of the middle of a real message.
    .replace(/\b(?=[0-9a-z]*\d)[0-9a-f]{4,}\b/gi, '<hash>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/["'`][^"'`]{0,60}["'`]/g, '<value>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Compare two version strings numerically. `2.40.9` is older than `2.40.10`,
 * which a string comparison gets backwards — and getting it backwards means
 * `stuck_version` reports the whole club as stale on the day the patch number
 * crosses a ten.
 *
 * Returns a negative number when `a` is older, 0 when equal, positive when newer.
 * An unparseable version sorts as equal, i.e. never produces a finding.
 */
export function compareVersions(a: string | null, b: string | null): number {
  if (!a || !b || !VERSION_SHAPE.test(a) || !VERSION_SHAPE.test(b)) return 0;
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

const VERSION_RE = /^\d+\.\d+\.\d+$/;

/**
 * The events the detectors read, made comparable.
 *
 *  - The lab's test accounts go (lib/auth/test-accounts.ts): #120 was a lab run.
 *  - A boot from a build older than the `app_version` column carried its version
 *    as the MESSAGE; read it from there, or ten members on 2.41.171 are invisible
 *    to the stuck-version detector (measured 2026-10-17).
 *  - Any other event with no version takes the version of that member's latest
 *    boot at or before it, so a finding can say "2.41.171" instead of "?" — and a
 *    reader can see at once that the crash is from a build that has since been fixed
 *    (#118).
 */
export function normaliseClientEvents(rows: ClientEventRow[], skip: ReadonlySet<string>): ClientEventRow[] {
  const kept = rows.filter(r => !r.athlete_id || !skip.has(r.athlete_id));
  const withBootVersion = kept.map(r =>
    !r.app_version && r.kind === 'boot' && r.message && VERSION_RE.test(r.message)
      ? { ...r, app_version: r.message }
      : r,
  );
  const bootsByAthlete = new Map<string, ClientEventRow[]>();
  for (const r of withBootVersion) {
    if (r.kind !== 'boot' || !r.athlete_id || !r.app_version) continue;
    const list = bootsByAthlete.get(r.athlete_id);
    if (list) list.push(r); else bootsByAthlete.set(r.athlete_id, [r]);
  }
  return withBootVersion.map(r => {
    if (r.app_version || !r.athlete_id) return r;
    let best: ClientEventRow | null = null;
    for (const b of bootsByAthlete.get(r.athlete_id) || []) {
      if (b.created_at <= r.created_at && (!best || b.created_at > best.created_at)) best = b;
    }
    return best ? { ...r, app_version: best.app_version } : r;
  });
}
