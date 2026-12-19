/**
 * Patrick — the owner's CEO-agent console (Q-055). Shared server logic.
 *
 * Two kinds of caller, two gates:
 *  - The OWNER (web page /patrick): verified Supabase JWT, super user ONLY (the
 *    SUPER_USER_EMAIL athlete). Not the admin role: input here reaches an agent
 *    session that can act on a dev machine.
 *  - The MAC WORKER (scripts/patrick-worker.mjs): a bearer whose SHA-256 hex is a
 *    non-revoked row in `patrick_worker_keys` (migration 450). No env var: the raw
 *    secret exists only in ~/.patrick/worker-secret on the Mac.
 *
 * Nothing here executes anything. Messages are data; the worker hands them to the
 * Patrick session, and upload/deploy/push/exposure need a second confirmation
 * outside the app.
 */
import { createHash, timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { inQuietWindow, israelMinuteOfDay } from '@/lib/notifications/quiet-hours';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';

export const BODY_MAX = 4000;
export const OPTION_MAX = 200;
export const OPTIONS_MAX = 8;
export const SNAPSHOT_MAX_BYTES = 256 * 1024;
export const RAW_BODY_MAX = SNAPSHOT_MAX_BYTES + 1024;
export const SNAPSHOT_KINDS = ['queue', 'team', 'report'] as const;
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number];

export const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** Owner gate: verified JWT, super user only. */
export async function requirePatrickOwner(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };
  if (!caller.isSuperUser) {
    return { denied: json({ error: 'Owner access required' }, 403), caller };
  }
  return { denied: null, caller };
}

export const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export function hexEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Worker gate. Returns a Response to bail out with, or null. */
export async function patrickWorkerGate(request: Request): Promise<Response | null> {
  const h = request.headers.get('authorization') || '';
  const raw = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (raw.length < 32 || raw.length > 256) return json({ error: 'unauthorized' }, 401);
  const hash = sha256Hex(raw);
  const supabase = createServerClient();
  const { data, error } = await supabase
    .from('patrick_worker_keys')
    .select('key_sha256')
    .eq('key_sha256', hash)
    .is('revoked_at', null)
    .maybeSingle();
  if (error) return json({ error: 'worker keys unavailable' }, 503);
  const stored = (data as { key_sha256?: string } | null)?.key_sha256;
  if (!stored || !hexEqual(stored, hash)) return json({ error: 'unauthorized' }, 401);
  return null;
}

/** JSON body with a byte cap. Returns { ok:false, res } on any problem. */
export async function readJsonBody(request: Request, max = 8192): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; res: Response }> {
  const ct = request.headers.get('content-type') || '';
  if (!ct.includes('application/json')) return { ok: false, res: json({ error: 'JSON only' }, 415) };
  const text = await request.text();
  if (text.length > max) return { ok: false, res: json({ error: 'too large' }, 413) };
  try {
    const v = JSON.parse(text || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, res: json({ error: 'object expected' }, 400) };
    return { ok: true, body: v as Record<string, unknown> };
  } catch {
    return { ok: false, res: json({ error: 'bad JSON' }, 400) };
  }
}

/** Trimmed text within the cap, or null. Over-cap is rejected, not truncated. */
export function cleanText(v: unknown, max = BODY_MAX): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t || t.length > max) return null;
  return t;
}

export interface OutMessage {
  kind: 'text' | 'question' | 'report';
  body: string;
  options: string[] | null;
  def: string | null;
  deadline: string | null;
  priority: string | null;
  go: boolean;
}

/** Validates a worker say/ask/report body; string = the error. */
export function validateOut(b: Record<string, unknown>): OutMessage | string {
  const kind = b.kind;
  if (kind !== 'text' && kind !== 'question' && kind !== 'report') return 'bad kind';
  const body = cleanText(b.body);
  if (!body) return 'body required (1-4000 chars)';
  let options: string[] | null = null;
  let def: string | null = null;
  if (kind === 'question') {
    if (!Array.isArray(b.options) || b.options.length < 2 || b.options.length > OPTIONS_MAX) return 'question needs 2-8 options';
    const opts = b.options.map((o) => cleanText(o, OPTION_MAX));
    if (opts.some((o) => !o)) return 'bad option';
    options = opts as string[];
    if (new Set(options).size !== options.length) return 'duplicate option';
    def = b.def == null ? options[0] : cleanText(b.def, OPTION_MAX);
    if (!def || !options.includes(def)) return 'default must be one of the options';
  }
  let deadline: string | null = null;
  if (b.deadline != null) {
    const ms = typeof b.deadline === 'string' ? Date.parse(b.deadline) : NaN;
    if (!Number.isFinite(ms)) return 'bad deadline';
    deadline = new Date(ms).toISOString();
  }
  const priority = typeof b.priority === 'string' && /^P[0-3]$/.test(b.priority) ? b.priority : null;
  return { kind, body, options, def, deadline, priority, go: b.go === true };
}

/** Is an answer acceptable for this row? string = the error. */
export function checkAnswer(row: { kind: string; dir: string; options: unknown; answer: string | null } | null, option: unknown): string | null {
  if (!row || row.kind !== 'question' || row.dir !== 'out') return 'no such question';
  if (row.answer != null) return 'already answered';
  if (typeof option !== 'string' || !Array.isArray(row.options) || !row.options.includes(option)) return 'option not offered';
  return null;
}

/** Patrick's own night: 23:30–07:30 Israel. */
export const PATRICK_QUIET = { enabled: true, from: '23:30', to: '07:30' };

export function shouldPush(m: Pick<OutMessage, 'kind' | 'priority' | 'go'>, nowMs = Date.now()): boolean {
  const important = m.kind === 'question' || (m.kind === 'report' && (m.priority === 'P0' || m.go));
  if (!important) return false;
  if (m.priority === 'P0') return true;
  return !inQuietWindow(PATRICK_QUIET, israelMinuteOfDay(nowMs));
}

export const PUSH_BODY_HE = 'פטריק שואל — פתח את הקונסולה';
export const PUSH_BODY_EN = 'Patrick is asking — open the console';
/** worker/say rate cap: out rows per rolling minute. */
export const SAY_PER_MINUTE = 10;
/** Snapshots kept per kind; older rows are pruned after each insert. */
export const SNAPSHOTS_KEPT = 50;

/** Best-effort push to the owner (the super-user athlete). Never throws. */
export async function pushOwner(m: OutMessage, id: number): Promise<void> {
  try {
    if (!shouldPush(m)) return;
    const supabase = createServerClient();
    const { data } = await supabase.from('athletes').select('id').eq('email', SUPER_USER_EMAIL).maybeSingle();
    const ownerId = (data as { id?: string } | null)?.id;
    if (!ownerId) return;
    const { subscriptionsForAthletes } = await import('@/lib/push');
    const { sendNotification } = await import('@/lib/notifications/send');
    const devices = await subscriptionsForAthletes([ownerId]);
    // Fixed text only: message content never leaves in a push (lock screens, push providers).
    const push = (locale: string) => ({
      kind: 'patrick',
      title: m.priority === 'P0' ? 'Patrick · P0' : locale === 'en' ? 'Patrick' : 'פטריק',
      body: locale === 'en' ? PUSH_BODY_EN : PUSH_BODY_HE,
      url: `/patrick?m=${id}`, // deep link to that question; the id is not content
      tag: `patrick-${id}`,
    });
    // P0 has already passed Patrick's own night rule; 'exempt' skips the member quiet-hours layer.
    await sendNotification('patrick', { devices }, {
      push, skipEmptyPush: true, quietHours: m.priority === 'P0' ? 'exempt' : 'respect',
    });
  } catch (err) {
    noteSwallowed('patrick.pushOwner', err);
  }
}
