import type { createServerClient } from '@/lib/supabase/server';
import { enablementRows, isFeatureEnabled } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { errCode, isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import type { JourneyPerson } from '@/lib/onboarding/journey';
import { isOldJoin } from '@/lib/admin/old-join';
import { LIFECYCLE_FEATURE, SLA_HOURS, slaFor, type CanReturn, type LeaveReasonCode, type LifecycleEventKind, type Sla } from './reasons';

// ═════════════════════════════════════════════════════════════════════════════
// MEMBER LIFECYCLE — the DB side (LIFECYCLE-SPEC §7, migration 458).
//
//  - lifecycleOn: the `member_lifecycle` flag for the caller (club scope for a staff
//    account with no athlete row), as joinersGate reads its flag.
//  - recordLifecycleEvent: one append-only history row. Best effort and never throws:
//    before 458 is pasted the table is missing and the write is skipped quietly.
//  - funnelLifecycleExtras: the additive fields on GET /api/admin/onboarding-funnel.
//    Every read here degrades to "field null" on a missing column, so the board an
//    older database answers is exactly the board it answered before.
// Staff-only data, all of it: the caller gates; nothing here reaches a member.
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;

export const EVENTS_TABLE = 'member_lifecycle_events';

export async function lifecycleOn(db: Db, athleteId: string | null | undefined): Promise<boolean> {
  try {
    return athleteId
      ? await isFeatureEnabled(LIFECYCLE_FEATURE, athleteId, db)
      : resolveClubScope(LIFECYCLE_FEATURE, (await enablementRows(LIFECYCLE_FEATURE, db)) ?? []);
  } catch {
    return false;
  }
}

export interface LifecycleEventInput {
  athleteId: string;
  kind: LifecycleEventKind;
  reason?: LeaveReasonCode | null;
  note?: string | null;
  effectiveOn?: string | null;
  /** Migration 461; written only when set, so a database without it still takes the row. */
  canReturn?: CanReturn | null;
  returnAfter?: string | null;
  byAthleteId?: string | null;
  actorEmail?: string | null;
  meta?: Record<string, unknown>;
}

export interface LifecycleEventRow {
  id: string;
  athlete_id: string;
  kind: LifecycleEventKind;
  reason: LeaveReasonCode | null;
  note: string | null;
  effective_on: string;
  by_athlete_id: string | null;
  actor_email: string | null;
  meta: Record<string, unknown> | null;
  at: string;
  can_return?: CanReturn | null;
  return_after?: string | null;
}

export const EVENT_COLS = 'id, athlete_id, kind, reason, note, effective_on, by_athlete_id, actor_email, meta, at';
/** With migration 461's two columns. */
export const EVENT_COLS_461 = `${EVENT_COLS}, can_return, return_after`;

/** Run a read of the history table with 461's columns, and without them where it is not pasted. */
export async function withEventCols<R extends { error: unknown }>(read: (cols: string) => PromiseLike<R>): Promise<R> {
  const full = await read(EVENT_COLS_461);
  return isMissingColumn(full.error) ? read(EVENT_COLS) : full;
}

/** One history row. Returns it, `null` when the table is not there yet, or `null` on any other failure (logged). */
export async function recordLifecycleEvent(db: Db, e: LifecycleEventInput): Promise<LifecycleEventRow | null> {
  try {
    const row: Record<string, unknown> = {
      athlete_id: e.athleteId,
      kind: e.kind,
      reason: e.reason ?? null,
      note: e.note ?? null,
      by_athlete_id: e.byAthleteId ?? null,
      actor_email: e.actorEmail ?? null,
      meta: e.meta ?? {},
      effective_on: e.effectiveOn ?? israelToday(), // the column's own default is the UTC date
    };
    if (e.canReturn) row.can_return = e.canReturn;
    if (e.returnAfter) row.return_after = e.returnAfter;
    const { data, error } = await db.from(EVENTS_TABLE).insert(row).select(e.canReturn || e.returnAfter ? EVENT_COLS_461 : EVENT_COLS).maybeSingle();
    if (error) {
      if (!isSchemaMissing(error)) console.error('[lifecycle] event write failed:', errCode(error));
      return null;
    }
    return (data as unknown as LifecycleEventRow | null) ?? null;
  } catch (err) {
    console.error('[lifecycle] event write threw:', errCode(err));
    return null;
  }
}

/** Probe: is migration 458's history table there? `false` only when it is definitely missing. */
export async function eventsTableReady(db: Db): Promise<boolean> {
  const { error } = await db.from(EVENTS_TABLE).select('id').limit(1);
  return !(error && isSchemaMissing(error));
}

/** Probe: is migration 461 there (undo, a corrected reason, the two new reasons, can_return / return_after)? */
export async function leaveExtrasReady(db: Db): Promise<boolean> {
  const { error } = await db.from(EVENTS_TABLE).select('can_return').limit(1);
  return !(error && isSchemaMissing(error));
}

const sameInstant = (a: string | null, b: string | null) => (a && b ? new Date(a).getTime() === new Date(b).getTime() : a === b);

/**
 * Does this row describe the removal the athlete row holds now? A leave remembers the `removed_at` it wrote. Somebody
 * who came back by a door with no history and was then removed for another reason has a different one, and the old leave
 * says nothing about it. A row without the mark (458's backfill) counts unless the removal is later than the row.
 */
function aboutThisRemoval(e: LifecycleEventRow, removedAt: string | null): boolean {
  const mark = e.meta?.removedAt;
  if (mark === null || typeof mark === 'string') return sameInstant(mark, removedAt);
  return !removedAt || new Date(removedAt).getTime() <= new Date(e.at).getTime();
}

/**
 * The leave a member who is out is in, from their history newest first: `details` is the row that holds the reason and
 * note as they stand (the leave, or its latest correction), `left` the leave itself. Null when the last thing that
 * happened is not a leave (taken out by an admin, or no history), or when the leave on record is not the removal that
 * `removedAt` (athletes.removed_at) dates.
 */
export function currentLeave(events: LifecycleEventRow[], removedAt: string | null): { details: LifecycleEventRow; left: LifecycleEventRow | null } | null {
  let details: LifecycleEventRow | null = null;
  for (const e of events) {
    if (e.kind === 'paused' || e.kind === 'injured') continue;
    if ((e.kind !== 'left' && e.kind !== 'reason_edited') || !aboutThisRemoval(e, removedAt)) break;
    details ??= e;
    if (e.kind === 'left') return { details, left: e };
  }
  return details ? { details, left: null } : null;
}

/**
 * The history write the two older routes (PUT /api/athletes/[id]/availability, POST /api/admin/entry-queue/remove)
 * add, only when the flag is on for the caller. Never throws, never changes their answer.
 */
export async function recordIfLifecycleOn(db: Db, callerAthleteId: string | null, e: LifecycleEventInput): Promise<void> {
  try {
    if (!(await lifecycleOn(db, callerAthleteId))) return;
    await recordLifecycleEvent(db, e);
  } catch (err) {
    console.error('[lifecycle] recordIfLifecycleOn failed:', err);
  }
}

// ── onboarding-funnel extras ───────────────────────────────────────────────────

export interface FunnelLifecycle { availability: string | null; leftAt: string | null; reason: string | null }
export interface FunnelExtras {
  /** Only while the request waits for a staff decision; null at every later step (the `stuck` flag covers those). */
  sla: Sla | null;
  channel: string | null;
  decidedBy: { name: string | null; at: string } | null;
  lifecycle: FunnelLifecycle | null;
  /** Still waiting for a decision more than 60 days after they asked (owner, 23.12). */
  olderThan60Days: boolean;
}

type ReqExtra = { id: string; channel?: string | null; decided_by_id?: string | null; approved_at?: string | null; rejected_at?: string | null };
type AthExtra = { id: string; name?: string | null; availability?: string | null; availability_reason?: string | null; left_reason?: string | null; removed_at?: string | null };

/** Read `cols`, falling back through `fallbacks` while the DB says a column is missing; [] if all fail. Paged. */
async function readWithFallback<T>(read: (cols: string, from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>, cols: string[]): Promise<T[]> {
  for (const c of cols) {
    const rows: T[] = [];
    let failed = false;
    for (let from = 0; from < 50_000; from += 1000) {
      const { data, error } = await read(c, from, from + 999);
      if (error) { failed = true; break; }
      const got = (data ?? []) as T[];
      rows.push(...got);
      if (got.length < 1000) break;
    }
    if (!failed) return rows;
  }
  return [];
}

/** True when this person is waiting for staff to decide on their request. */
export const awaitingDecision = (p: JourneyPerson) => p.lane === 'club' && (p.at === 'requested' || (p.at === 'approved' && p.owner === 'staff'));

export function slaOf(p: JourneyPerson): Sla | null {
  return awaitingDecision(p) ? slaFor(p.waitingHours) : null;
}

export interface FunnelOptions {
  /** Why somebody LEFT: an admin only. */
  leaveReasons?: boolean;
  /** Paused / injured / out, and why: staff only. An approver who is a runner (`is_approver`) gets `lifecycle: null`. */
  staff?: boolean;
}

const isOld = (p: JourneyPerson) => awaitingDecision(p) && isOldJoin(p.startedAt);

/** The additive per-person fields for the club lane, keyed by JourneyPerson.key. */
export async function funnelLifecycleExtras(db: Db, people: JourneyPerson[], opts: FunnelOptions = {}): Promise<Map<string, FunnelExtras>> {
  const club = people.filter((p) => p.lane === 'club');
  const reqIds = new Set(club.map((p) => p.requestId).filter((x): x is string => !!x));
  const athIds = new Set(club.map((p) => p.athleteId).filter((x): x is string => !!x));

  const [reqs, aths] = await Promise.all([
    reqIds.size
      ? readWithFallback<ReqExtra>((cols, from, to) => db.from('signup_requests').select(cols).neq('source', 'club-backfill').order('id').range(from, to),
        ['id, channel, decided_by_id, approved_at, rejected_at', 'id, channel, approved_at, rejected_at', 'id, approved_at'])
      : Promise.resolve([] as ReqExtra[]),
    athIds.size
      ? readWithFallback<AthExtra>((cols, from, to) => db.from('athletes').select(cols).order('id').range(from, to),
        ['id, name, availability, availability_reason, left_reason, removed_at', 'id, name, availability, removed_at', 'id, name'])
      : Promise.resolve([] as AthExtra[]),
  ]);
  const reqBy = new Map(reqs.filter((r) => reqIds.has(r.id)).map((r) => [r.id, r]));
  const nameBy = new Map(aths.map((a) => [a.id, a.name ?? null]));
  const athBy = new Map(aths.filter((a) => athIds.has(a.id)).map((a) => [a.id, a]));

  const out = new Map<string, FunnelExtras>();
  for (const p of club) {
    const r = p.requestId ? reqBy.get(p.requestId) : undefined;
    const a = p.athleteId ? athBy.get(p.athleteId) : undefined;
    const decidedAt = r?.approved_at ?? r?.rejected_at ?? null;
    out.set(p.key, {
      sla: slaOf(p),
      channel: r?.channel ?? null,
      decidedBy: decidedAt ? { name: (r?.decided_by_id && nameBy.get(r.decided_by_id)) || null, at: decidedAt } : null,
      lifecycle: opts.staff && a && 'availability' in a
        ? {
          availability: a.availability ?? null,
          leftAt: a.removed_at ?? null,
          reason: (a.removed_at ? (opts.leaveReasons ? a.left_reason : null) : a.availability_reason) ?? null,
        }
        : null,
      olderThan60Days: isOld(p),
    });
  }
  return out;
}

/** The journey answer with the extras merged into each club person, plus `slaHours` at the top. */
export async function withLifecycleExtras<J extends { journey: { club: { people: JourneyPerson[] } } }>(db: Db, answer: J, opts: FunnelOptions = {}): Promise<J & { slaHours?: { warn: number; late: number } }> {
  let extras: Map<string, FunnelExtras>;
  try {
    extras = await funnelLifecycleExtras(db, answer.journey.club.people, opts);
  } catch (err) {
    console.error('[lifecycle] funnel extras failed:', err);
    return answer;
  }
  return {
    ...answer,
    slaHours: { ...SLA_HOURS },
    journey: {
      ...answer.journey,
      club: {
        ...answer.journey.club,
        people: answer.journey.club.people.map((p) => ({
          ...p,
          ...(extras.get(p.key) ?? { sla: slaOf(p), channel: null, decidedBy: null, lifecycle: null, olderThan60Days: isOld(p) }),
        })),
      },
    },
  };
}

