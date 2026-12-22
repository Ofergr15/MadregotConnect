/**
 * Tester session trace: the pure merge behind GET /api/admin/session-trace
 * (TRACE-SPEC §4a). Four sources, one ordered timeline:
 *
 *  1. client_events, trace kinds (migration 459): screens, taps, api calls, flags, version.
 *  2. client_events, web error kinds (`error`, `api_error`, `blank`) for the same athlete.
 *  3. client_diagnostics (MetricKit crash / hang / …). MetricKit only knows the day, so
 *     these are placed at `received_at` and marked `approx`.
 *  4. server_error_groups, ATTACHED to an api_result row, never a row of its own:
 *     - `exact`     the call's x-request-id is the group's sample_request_id;
 *     - `route_day` the group's source matches the call's route template, on the same
 *                   Israel day, and the call falls between first_seen and last_seen.
 *     server_error_groups has no athlete id: a `route_day` match means "server errors
 *     on this route that day (all users)", never "this athlete's error".
 *
 * Pure: no DB, no clock. The route does the reads.
 */
import { israelToday } from '@/lib/utils';
import { TRACE_EVENT_KINDS } from '@/lib/bugs/client-events';

export const WEB_ERROR_KINDS = ['error', 'api_error', 'blank'] as const;
export const DIAGNOSTIC_KINDS = ['crash', 'hang', 'cpu', 'diskWrite', 'launch'] as const;
/** Every `kind` a timeline item can have; the `kinds` filter accepts a subset. */
export const TIMELINE_KINDS: readonly string[] = [...TRACE_EVENT_KINDS, ...WEB_ERROR_KINDS, ...DIAGNOSTIC_KINDS];

export const DEFAULT_WINDOW_MS = 2 * 3_600_000;
export const MAX_WINDOW_MS = 24 * 3_600_000;
export const MAX_LIMIT = 2_000;

export interface TraceRow {
  id: string;
  kind: string;
  route: string | null;
  message: string | null;
  app_version: string | null;
  created_at: string;
  client_at: string | null;
  seq: number | null;
  launch_id: string | null;
  method: string | null;
  status: number | null;
  duration_ms: number | null;
  request_id: string | null;
  build: string | null;
  flags: string[] | null;
}

export interface DiagnosticRow {
  id: number | string;
  received_at: string;
  day: string | null;
  type: string;
  app_version: string | null;
  build: string | null;
  exception: string | null;
  signal: string | null;
  termination_reason: string | null;
}

export interface ServerErrorRow {
  fingerprint: string;
  day: string;
  source: string;
  error_name: string;
  message: string;
  count: number;
  first_seen: string;
  last_seen: string;
  sample_request_id: string | null;
}

export interface ServerErrorMatch {
  match: 'exact' | 'route_day';
  fingerprint: string;
  day: string;
  source: string;
  errorName: string;
  message: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  sampleRequestId: string | null;
}

export interface TimelineItem {
  at: string;
  /** True when the time is only roughly right (MetricKit diagnostics). */
  approx: boolean;
  source: 'trace' | 'web' | 'diagnostic';
  kind: string;
  seq: number | null;
  launchId: string | null;
  /** screen code, action code, api route template, or the web route. */
  what: string | null;
  method: string | null;
  status: number | null;
  ms: number | null;
  requestId: string | null;
  appVersion: string | null;
  build: string | null;
  flags: string[] | null;
  /** Web error kinds and diagnostics only (exception / signal / reason). Never set for trace kinds. */
  message: string | null;
  /** api_result rows with status ≥ 400 or 0: the matching server_error_groups rows, see the header. */
  serverErrors?: ServerErrorMatch[];
}

export interface Launch {
  launchId: string;
  appVersion: string | null;
  build: string | null;
  firstAt: string;
}

export type WindowResult =
  | { ok: true; from: string; to: string }
  | { ok: false; error: 'bad-from' | 'bad-to' | 'bad-window' | 'window-too-long' };

/** `from`/`to` (ISO). Default: the last 2 h before `to` (default now). At most 24 h. */
export function parseWindow(fromRaw: string | null, toRaw: string | null, nowMs: number): WindowResult {
  const to = toRaw ? Date.parse(toRaw) : nowMs;
  if (!Number.isFinite(to)) return { ok: false, error: 'bad-to' };
  const from = fromRaw ? Date.parse(fromRaw) : to - DEFAULT_WINDOW_MS;
  if (!Number.isFinite(from)) return { ok: false, error: 'bad-from' };
  if (from >= to) return { ok: false, error: 'bad-window' };
  if (to - from > MAX_WINDOW_MS) return { ok: false, error: 'window-too-long' };
  return { ok: true, from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

/** The Israel days a window touches (1 or 2 for ≤ 24 h), oldest first. */
export function israelDaysOf(fromIso: string, toIso: string): string[] {
  const out: string[] = [];
  const end = Date.parse(toIso);
  for (let t = Date.parse(fromIso); t < end + 3_600_000; t += 3_600_000) {
    const d = israelToday(new Date(Math.min(t, end)));
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * A route template as a regex over server_error_groups.source: `/api/athletes/:id/prs`
 * → `^/api/athletes/[^/]+/prs$`, which also matches the Next pattern `/api/athletes/[id]/prs`.
 */
export function routeSourceRegex(template: string): RegExp {
  const body = template.split('/').map((seg) => (seg === ':id' ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/');
  return new RegExp(`^${body}$`);
}

function matchServerErrors(item: TimelineItem, groups: ServerErrorRow[]): ServerErrorMatch[] {
  const out: ServerErrorMatch[] = [];
  const re = item.what ? routeSourceRegex(item.what) : null;
  const day = israelToday(new Date(item.at));
  const t = Date.parse(item.at);
  for (const g of groups) {
    let match: ServerErrorMatch['match'] | null = null;
    if (item.requestId && g.sample_request_id === item.requestId) match = 'exact';
    else if (re && g.day === day && re.test(g.source)
      && t >= Date.parse(g.first_seen) && t <= Date.parse(g.last_seen)) match = 'route_day';
    if (!match) continue;
    out.push({
      match, fingerprint: g.fingerprint, day: g.day, source: g.source, errorName: g.error_name, message: g.message,
      count: Number(g.count) || 0, firstSeen: g.first_seen, lastSeen: g.last_seen, sampleRequestId: g.sample_request_id,
    });
  }
  return out.sort((a, b) => (a.match === b.match ? b.count - a.count : a.match === 'exact' ? -1 : 1));
}

const SOURCE_ORDER: Record<TimelineItem['source'], number> = { trace: 0, web: 1, diagnostic: 2 };

function compareItems(a: TimelineItem, b: TimelineItem): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.seq !== null && b.seq !== null && a.seq !== b.seq) return a.seq - b.seq;
  if ((a.seq === null) !== (b.seq === null)) return a.seq === null ? 1 : -1;
  return SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
}

export interface BuildInput {
  trace: TraceRow[];
  web: TraceRow[];
  diagnostics: DiagnosticRow[];
  serverErrors: ServerErrorRow[];
  /** api_result rows below this are left out (errors, web errors and diagnostics stay). */
  minStatus?: number | null;
  /** A subset of TIMELINE_KINDS; empty/undefined = all. */
  kinds?: readonly string[] | null;
  limit?: number;
}

export interface Timeline {
  launches: Launch[];
  items: TimelineItem[];
  truncated: boolean;
}

/** Merge the four sources into one ordered timeline. */
export function buildTimeline(input: BuildInput): Timeline {
  const items: TimelineItem[] = [];
  const launches = new Map<string, Launch>();

  for (const r of input.trace) {
    const at = new Date(r.client_at ?? r.created_at).toISOString();
    if (r.launch_id) {
      const l = launches.get(r.launch_id);
      if (!l) launches.set(r.launch_id, { launchId: r.launch_id, appVersion: r.app_version, build: r.build, firstAt: at });
      else {
        if (at < l.firstAt) l.firstAt = at;
        if (r.kind === 'app_version') { l.appVersion = r.app_version; l.build = r.build; }
      }
    }
    items.push({
      at, approx: false, source: 'trace', kind: r.kind, seq: r.seq ?? null, launchId: r.launch_id ?? null,
      what: r.route, method: r.method ?? null, status: r.status ?? null, ms: r.duration_ms ?? null,
      requestId: r.request_id ?? null, appVersion: r.app_version, build: r.build ?? null, flags: r.flags ?? null,
      message: null,
    });
  }
  for (const r of input.web) {
    items.push({
      at: new Date(r.created_at).toISOString(), approx: false, source: 'web', kind: r.kind, seq: null, launchId: null,
      what: r.route, method: null, status: null, ms: null, requestId: null, appVersion: r.app_version, build: null,
      flags: null, message: r.message,
    });
  }
  for (const d of input.diagnostics) {
    const detail = [d.exception, d.signal, d.termination_reason].filter(Boolean).join(' · ');
    items.push({
      at: new Date(d.received_at).toISOString(), approx: true, source: 'diagnostic', kind: d.type, seq: null,
      launchId: null, what: d.day, method: null, status: null, ms: null, requestId: null,
      appVersion: d.app_version || null, build: d.build || null, flags: null, message: detail || null,
    });
  }

  const kinds = input.kinds?.length ? new Set(input.kinds) : null;
  const min = input.minStatus ?? null;
  const kept = items.filter((it) => {
    if (kinds && !kinds.has(it.kind)) return false;
    if (min !== null && it.source === 'trace') return it.kind === 'api_result' && it.status !== null && it.status >= min;
    return true;
  });

  for (const it of kept) {
    if (it.kind === 'api_result' && it.status !== null && (it.status >= 400 || it.status === 0)) {
      const m = matchServerErrors(it, input.serverErrors);
      if (m.length) it.serverErrors = m;
    }
  }

  kept.sort(compareItems);
  const limit = Math.min(Math.max(1, input.limit ?? MAX_LIMIT), MAX_LIMIT);
  return {
    launches: [...launches.values()].sort((a, b) => (a.firstAt < b.firstAt ? -1 : a.firstAt > b.firstAt ? 1 : 0)),
    items: kept.slice(0, limit),
    truncated: kept.length > limit,
  };
}
