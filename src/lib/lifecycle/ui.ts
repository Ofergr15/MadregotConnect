import { REASON_CODES, type LifecycleAction, type LifecycleEventKind, type ReasonCode, type Sla } from './reasons';

// ═════════════════════════════════════════════════════════════════════════════
// MEMBER LIFECYCLE — the PWA side (LIFECYCLE-SPEC §7, docs/native-contracts/member-lifecycle.md). Pure, client-safe.
//
//  - the shapes the PWA reads from GET/POST /api/admin/members/[id]/lifecycle and the
//    additive fields on GET /api/admin/onboarding-funnel (all optional: flag off = absent);
//  - which actions a staff member is offered (left / returned-from-left: admin only,
//    the same gate as the soft remove; paused / injured / returned-from-pause: every staff role);
//  - when the section hides (404 flag off, 503 migration_pending), error code → message key.
// ═════════════════════════════════════════════════════════════════════════════

export interface LifecycleState {
  status: string;
  availability: string;
  availabilityReason: string | null;
  removedAt: string | null;
  leftReason: string | null;
}

export interface LifecycleEvent {
  id: string;
  kind: LifecycleEventKind;
  reason: ReasonCode | null;
  note: string | null;
  effectiveOn: string;
  actorName: string | null;
  backfilled?: boolean;
  createdAt: string;
}

export interface LifecycleTenure { since: string; months: number; basis: string; endedAt: string | null }

export interface LifecycleAnswer {
  tenure: LifecycleTenure | null;
  state: LifecycleState;
  events: LifecycleEvent[];
  historyAvailable: boolean;
}

/** The additive onboarding-funnel fields on a club person (absent while the flag is off). */
export interface FunnelLifecycleFields {
  sla?: Sla | null;
  channel?: string | null;
  decidedBy?: { name: string | null; at: string } | null;
  lifecycle?: { availability: string | null; leftAt: string | null; reason: string | null } | null;
}

/** Where the member stands, for the status line and the actions. */
export type StandKey = 'active' | 'paused' | 'injured' | 'left';
export function standOf(s: LifecycleState): StandKey {
  if (s.status === 'removed') return 'left';
  if (s.availability === 'paused' || s.availability === 'injured') return s.availability;
  return 'active';
}

/**
 * The actions offered, in order. `canAdmin` = super user or admin role (what the soft remove
 * needs today); the server checks the same and answers 403 admin_required otherwise.
 */
export function actionsFor(s: LifecycleState, canAdmin: boolean): LifecycleAction[] {
  const at = standOf(s);
  if (at === 'left') return canAdmin ? ['returned'] : [];
  const out: LifecycleAction[] = [];
  if (at === 'active') out.push('paused', 'injured');
  else out.push('returned', at === 'paused' ? 'injured' : 'paused');
  if (canAdmin) out.push('left');
  return out;
}

/** "returned" needs no reason; the other three may carry one. */
export const takesReason = (a: LifecycleAction) => a !== 'returned';

/** The reason codes the picker offers, the most likely first for the action. */
export function reasonsFor(a: LifecycleAction): readonly ReasonCode[] {
  if (a === 'injured') return ['injury', 'other', 'unknown'];
  if (a === 'paused') return ['time', 'injury', 'moved', 'cost', 'other', 'unknown'];
  return REASON_CODES;
}

export function isAdminCaller(me: { role?: string | null; roles?: string[] | null; isSuper?: boolean | null } | null | undefined): boolean {
  if (!me) return false;
  return me.isSuper === true || me.role === 'admin' || !!me.roles?.includes('admin');
}

/** The GET failed with this status: hide the whole section (flag off / migration not pasted / not staff). */
export const hidesSection = (status: number | undefined) => status === 404 || status === 503 || status === 403 || status === 401;

const KNOWN_ERRORS = new Set([
  'admin_required', 'staff_required', 'self', 'protected', 'view_as', 'already_left', 'is_left', 'no_change',
  'already_active', 'migration_pending', 'bad_reason', 'bad_note',
]);
/** A POST error code → the message key under lifecycle.err.* ('failed' for anything unknown). */
export function errorKeyOf(code: unknown): string {
  return typeof code === 'string' && KNOWN_ERRORS.has(code) ? code : 'failed';
}

/** History newest first (the server already sorts; this keeps the list right after an optimistic insert). */
export function newestFirst(events: LifecycleEvent[]): LifecycleEvent[] {
  return [...events].sort((a, b) => (b.effectiveOn.localeCompare(a.effectiveOn)) || b.createdAt.localeCompare(a.createdAt));
}

/** "6.1.2026" from YYYY-MM-DD, or an ISO timestamp in Israel time. */
export function dayLabel(x: string, withYear = true): string {
  let y: string; let m: string; let d: string;
  if (/^\d{4}-\d{2}-\d{2}$/.test(x)) [y, m, d] = x.split('-');
  else {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(x));
    y = p.find((q) => q.type === 'year')?.value ?? ''; m = p.find((q) => q.type === 'month')?.value ?? ''; d = p.find((q) => q.type === 'day')?.value ?? '';
  }
  const core = `${Number(d)}.${Number(m)}`;
  return withYear ? `${core}.${y}` : core;
}

/** SLA chip look: green / amber / red, always with a word (never colour alone). */
export const SLA_CLS: Record<Sla, string> = {
  ok: 'bg-accent-900/10 text-accent-900',
  warn: 'bg-amber-100 text-amber-800',
  late: 'bg-accent-red/10 text-accent-red-ink',
};
export const SLA_ICON: Record<Sla, string> = { ok: '✓', warn: '⏳', late: '⚠' };

/** The message keys for where a sign-up came from: channel (web / app / invite) and source (form / Strava). */
export function sourceKeys(source: string | null | undefined, channel: string | null | undefined): { channel: string | null; source: string | null } {
  const ch = channel && ['web', 'app_ios', 'invite'].includes(channel) ? channel : null;
  const src = source && ['public-form', 'strava-login', 'direct'].includes(source) ? source : null;
  return { channel: ch, source: src };
}
