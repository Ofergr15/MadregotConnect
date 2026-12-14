// ═════════════════════════════════════════════════════════════════════════════
// Native crash reports (r17 item 9): the wire shape the iOS app sends, and the allowlist that
// turns it into client_diagnostics rows (migration 402).
//
// The app strips MetricKit's MXDiagnosticPayload on the phone (ios Core/Metrics/MetricsPayload.swift,
// StrippedMetrics) and POSTs:
//   { v: 1, kind: 'diagnostic', app, build, os, device, day,
//     diagnostics: [{ type, exception?, signal?, terminationReason?, binaryUUID?, frames?: [[binary, offset]] }] }
//
// The server does not trust that stripping. Every field is copied one by one, checked against a narrow
// pattern, and dropped (not rejected) when it doesn't match, so a future Apple field or a tampered client
// can't put free text in the table. Unknown keys are ignored. The only identity is the athlete id the route
// takes from the verified session.
// ═════════════════════════════════════════════════════════════════════════════

export const DIAGNOSTIC_TYPES = ['crash', 'hang', 'cpu', 'diskWrite', 'launch'] as const;
export type DiagnosticType = (typeof DIAGNOSTIC_TYPES)[number];

/** Same caps as the app (MetricsRules): 32 KB body, 5 diagnostics, 30 frames. */
export const MAX_BODY_BYTES = 32 * 1024;
export const MAX_DIAGNOSTICS = 5;
export const MAX_FRAMES = 30;

export interface DiagnosticRow {
  athlete_id: string;
  day: string | null;
  type: DiagnosticType;
  app_version: string;
  build: string;
  os: string;
  device: string;
  exception: string | null;
  signal: string | null;
  termination_reason: string | null;
  binary_uuid: string | null;
  frames: Array<[string, number]> | null;
}

const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const BUILD = /^[0-9][0-9.]{0,23}$/;
const OS = /^\d{1,3}(\.\d{1,3})?$/;
/** Apple model identifiers: "iPhone15,2", "iPad13,1", "arm64" in the simulator. */
const DEVICE = /^[A-Za-z][A-Za-z0-9,._-]{0,31}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EXCEPTION = /^EXC_[A-Z0-9_]{1,28}$/;
const SIGNAL = /^SIG[A-Z0-9]{1,12}$/;
/** Same rule as the app's MetricsRules.cleanReason. */
const REASON = /^[A-Za-z0-9_ .:()-]{1,120}$/;
const UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
/** A binary NAME (never a path): "Madregot", "libswiftCore.dylib", "UIKitCore", "?". */
const BINARY = /^[A-Za-z0-9_.+?-]{1,64}$/;
const MAX_OFFSET = 2 ** 40;

const str = (v: unknown, re: RegExp): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return re.test(t) ? t : null;
};

function frames(raw: unknown): Array<[string, number]> | null {
  if (!Array.isArray(raw)) return null;
  const out: Array<[string, number]> = [];
  for (const f of raw.slice(0, MAX_FRAMES)) {
    if (!Array.isArray(f) || f.length !== 2) continue;
    const name = str(f[0], BINARY);
    const off = f[1];
    if (!name || typeof off !== 'number' || !Number.isInteger(off) || off < 0 || off > MAX_OFFSET) continue;
    out.push([name, off]);
  }
  return out.length ? out : null;
}

function validDay(raw: unknown): string | null {
  const d = str(raw, DAY);
  if (!d) return null;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d ? d : null;
}

export type ParseResult =
  | { ok: true; rows: DiagnosticRow[] }
  | { ok: false; error: 'bad-shape' | 'unsupported-kind' | 'no-diagnostics' };

/** The body → rows for `athleteId` (from the session). Pure. */
export function diagnosticRows(body: unknown, athleteId: string): ParseResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'bad-shape' };
  const b = body as Record<string, unknown>;
  if (b.v !== 1) return { ok: false, error: 'bad-shape' };
  if (b.kind !== 'diagnostic') return { ok: false, error: 'unsupported-kind' };
  if (!Array.isArray(b.diagnostics)) return { ok: false, error: 'bad-shape' };
  const header = {
    athlete_id: athleteId,
    day: validDay(b.day),
    app_version: str(b.app, VERSION) ?? '',
    build: str(b.build, BUILD) ?? '',
    os: str(b.os, OS) ?? '',
    device: str(b.device, DEVICE) ?? '',
  };
  const rows: DiagnosticRow[] = [];
  for (const d of b.diagnostics.slice(0, MAX_DIAGNOSTICS)) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) continue;
    const x = d as Record<string, unknown>;
    if (typeof x.type !== 'string' || !(DIAGNOSTIC_TYPES as readonly string[]).includes(x.type)) continue;
    rows.push({
      ...header,
      type: x.type as DiagnosticType,
      exception: str(x.exception, EXCEPTION),
      signal: str(x.signal, SIGNAL),
      termination_reason: str(x.terminationReason, REASON),
      binary_uuid: str(x.binaryUUID, UUID)?.toUpperCase() ?? null,
      frames: frames(x.frames),
    });
  }
  return rows.length ? { ok: true, rows } : { ok: false, error: 'no-diagnostics' };
}

/** What the staff list shows: the row minus nothing personal beyond the athlete id. */
export interface DiagnosticItem {
  id: number;
  athleteId: string;
  receivedAt: string;
  day: string | null;
  type: DiagnosticType;
  appVersion: string;
  build: string;
  os: string;
  device: string;
  exception: string | null;
  signal: string | null;
  terminationReason: string | null;
  binaryUUID: string | null;
  frames: Array<[string, number]>;
}

export const LIST_COLUMNS =
  'id, athlete_id, received_at, day, type, app_version, build, os, device, exception, signal, termination_reason, binary_uuid, frames';

export function toItem(r: Record<string, unknown>): DiagnosticItem {
  return {
    id: Number(r.id),
    athleteId: String(r.athlete_id),
    receivedAt: String(r.received_at),
    day: (r.day as string | null) ?? null,
    type: r.type as DiagnosticType,
    appVersion: String(r.app_version ?? ''),
    build: String(r.build ?? ''),
    os: String(r.os ?? ''),
    device: String(r.device ?? ''),
    exception: (r.exception as string | null) ?? null,
    signal: (r.signal as string | null) ?? null,
    terminationReason: (r.termination_reason as string | null) ?? null,
    binaryUUID: (r.binary_uuid as string | null) ?? null,
    frames: Array.isArray(r.frames) ? (r.frames as Array<[string, number]>) : [],
  };
}
