import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { isProtectedEmail } from '@/lib/constants';
import { SOFT_REMOVED } from '@/lib/admin/purge-athlete';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { internalErrorBody } from '@/lib/api-error';
import { errCode, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { israelDateOf, tenureOf } from '@/lib/lifecycle/tenure';
import { invalidateRoster } from '@/lib/coach/roster-cache';
import { leaveScope, mayHandleLeave } from '@/lib/lifecycle/access';
import { namesById } from '@/lib/lifecycle/leavers';
import {
  NOTE_MAX, isCanReturn, isIsoDate, isLeaveReasonCode, isLifecycleAction, isReasonCode, undoUntil,
  type CanReturn, type LeaveReasonCode, type LifecycleAction,
} from '@/lib/lifecycle/reasons';
import {
  EVENTS_TABLE, currentLeave, eventsTableReady, leaveExtrasReady, lifecycleOn, recordLifecycleEvent, withEventCols,
  type LifecycleEventInput, type LifecycleEventRow,
} from '@/lib/lifecycle/server';

export const dynamic = 'force-dynamic';

// ═════════════════════════════════════════════════════════════════════════════
// /api/admin/members/[id]/lifecycle — LIFECYCLE-SPEC §7 slice 1 (migration 458) + mgmt-v5 leave-flow (461, a draft).
// Flag member_lifecycle (off → 404). Full contract: docs/contracts/member-leave-sources.md.
//
// POST { action, reason?, note?(≤280), effectiveOn?: 'YYYY-MM-DD', canReturn?: 'yes'|'maybe'|'no', returnAfter? }
//   → 200 { ok, state, event | null, needsWatchReconnect? }
//   left         admin / super user, or the academy manager for an academy member (lib/lifecycle/access): softRemove
//                (status removed, watch credentials and push subscriptions dropped) + left_reason. removed_at is the day
//                they left, so the club's monthly numbers and the tenure read the same date.
//   undo         the same people, within 7 days of the RECORDING: the leave never happened (tenure unbroken).
//   returned     from left: the same people. From paused / injured: all staff.
//   edit_reason  the same people: complete or correct the reason, note, canReturn or returnAfter of a leave.
//   paused /     all staff, the same as PUT /api/athletes/[id]/availability.
//   injured
//   Every action appends one member_lifecycle_events row; no row is ever changed or deleted here.
//   400 bad body · 403 not staff / not allowed for a leave / the caller themselves / an admin or protected row / view-as ·
//   404 unknown id or flag off · 409 nothing to change, undo too late, a deleted account, `changed` in between ·
//   500 history_not_saved (send a `left` or `edit_reason` again: it completes) · 503 migration_pending
//   (458, or 461 for what only it can hold; always checked before a write).
//
// GET → { tenure, state, events: [newest first, ≤50], historyAvailable, leaveDetails, undoUntil }. Any staff.
//   WHY somebody left, and every free note, only for whoever may record it: for the rest those fields are null and
//   leaveDetails is 'hidden'. Before 458: 503 when its column is missing, history empty when its table is.
//
// Notes never go to a log, a push or analytics. Nothing here reaches a member.
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;

interface Target {
  id: string; name: string | null; email: string | null; role: string | null; extra_roles: string[] | null; is_super_user: boolean | null;
  status: string | null; availability: string | null; availability_reason: string | null; left_reason: string | null;
  removed_at: string | null; created_at: string | null; approved_at: string | null; is_academy: boolean | null; academy_joined_on: string | null;
}
const TARGET_COLS = 'id, name, email, role, extra_roles, is_super_user, status, availability, availability_reason, left_reason, removed_at, created_at, approved_at, is_academy, academy_joined_on';

const err = (status: number, code: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error: code, code, ...extra }, { status });

/** Rows nobody ends from here: an admin and the protected addresses; and a staff member, except by an admin. */
function isProtected(caller: VerifiedCaller, t: Target): boolean {
  const roles = heldRoles(t.role, t.extra_roles);
  if (roles.includes('admin') || t.is_super_user || isProtectedEmail(t.email)) return true;
  return !isAdminCaller(caller) && leaveScope(caller) === 'academy' && holdsStaffRole(roles);
}

const stateOf = (t: Pick<Target, 'status' | 'availability' | 'availability_reason' | 'removed_at' | 'left_reason'>, details: boolean) => ({
  status: t.status ?? 'active',
  availability: t.availability ?? 'active',
  availabilityReason: t.availability_reason ?? null,
  removedAt: t.removed_at ?? null,
  leftReason: details ? t.left_reason ?? null : null,
});

const yearsFrom = (d: string, n: number) => `${Number(d.slice(0, 4)) + n}${d.slice(4)}`;

async function gate(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied } as const;
  const db = createServerClient();
  if (!(await lifecycleOn(db, caller.athleteId))) return { denied: err(404, 'feature_off') } as const;
  return { denied: null, caller, db } as const;
}

async function readTarget(db: Db, id: string): Promise<{ target: Target | null; pending: boolean }> {
  const { data, error } = await db.from('athletes').select(TARGET_COLS).eq('id', id).maybeSingle();
  if (error) {
    if (isSchemaMissing(error)) return { target: null, pending: true };
    throw error;
  }
  return { target: (data as Target | null) ?? null, pending: false };
}

/** The kinds whose reason every staff member may read: why somebody is paused. Any other reason is about a leave. */
const OPEN_REASONS = new Set(['paused', 'injured']);
/** `details` = this caller may read why this member left. A note is for them alone, whatever it is about. */
const eventOut = (e: LifecycleEventRow, names: Map<string, string | null>, details: boolean) => {
  const show = details || OPEN_REASONS.has(e.kind);
  return {
    id: e.id,
    kind: e.kind,
    reason: show ? e.reason ?? null : null,
    note: details ? e.note ?? null : null,
    canReturn: details ? e.can_return ?? null : null,
    returnAfter: details ? e.return_after ?? null : null,
    effectiveOn: e.effective_on,
    actorName: e.by_athlete_id ? names.get(e.by_athlete_id) ?? null : null,
    backfilled: !!e.meta?.backfilled,
    createdAt: e.at,
  };
};

/** The history newest first; null when 458's table is missing. */
async function readHistory(db: Db, id: string): Promise<LifecycleEventRow[] | null> {
  const { data, error } = await withEventCols((cols) =>
    db.from(EVENTS_TABLE).select(cols).eq('athlete_id', id).order('at', { ascending: false }).limit(50).returns<LifecycleEventRow[]>());
  if (error) {
    if (isSchemaMissing(error)) return null;
    throw error;
  }
  return data ?? [];
}

/** Until when this member's leave can be cancelled, or null. Never for a leave 458 filled in by itself. */
function openUndo(rows: LifecycleEventRow[], removedAt: string | null): string | null {
  const left = currentLeave(rows, removedAt)?.left;
  if (!left || left.meta?.backfilled) return null;
  const until = undoUntil(left.at);
  return new Date(until).getTime() > Date.now() ? until : null;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gate(request);
  if (g.denied) return g.denied;
  try {
    const { target, pending } = await readTarget(g.db, id);
    if (pending) return err(503, 'migration_pending', { details: 'migration 458 not applied' });
    if (!target) return err(404, 'not_found');
    const history = await readHistory(g.db, id);
    const rows = history ?? [];
    const details = mayHandleLeave(g.caller, target);
    const names = await namesById(g.db, rows.map((r) => r.by_athlete_id));
    const out = target.status === REMOVED_STATUS;
    return NextResponse.json({
      tenure: tenureOf({
        createdAt: target.created_at, approvedAt: target.approved_at, isAcademy: target.is_academy,
        academyJoinedOn: target.academy_joined_on, removedAt: out ? target.removed_at : null,
      }),
      state: stateOf(target, details),
      events: rows.map((r) => eventOut(r, names, details)),
      historyAvailable: history !== null,
      leaveDetails: details ? 'visible' : 'hidden',
      undoUntil: details && out && (await leaveExtrasReady(g.db)) ? openUndo(rows, target.removed_at) : null,
    });
  } catch (error) {
    console.error('[lifecycle] GET failed:', errCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the member lifecycle'), { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gate(request);
  if (g.denied) return g.denied;
  const { caller, db } = g;
  if (caller.viewingAsBy) return err(403, 'view_as');

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isLifecycleAction(body.action)) return err(400, 'bad_action');
  const action: LifecycleAction = body.action;
  const aboutLeave = action === 'left' || action === 'undo' || action === 'edit_reason';
  const today = israelToday();
  if (body.reason != null && !(aboutLeave ? isLeaveReasonCode(body.reason) : isReasonCode(body.reason))) return err(400, 'bad_reason');
  if (body.note != null && (typeof body.note !== 'string' || body.note.length > NOTE_MAX)) return err(400, 'bad_note');
  if (body.effectiveOn != null && !isIsoDate(body.effectiveOn)) return err(400, 'bad_effective_on');
  const reason = (body.reason as LeaveReasonCode | undefined) ?? null;
  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null;
  const effectiveOn = (body.effectiveOn as string | undefined) ?? today;
  // The form goes back two years, and a leave is never in the future.
  if (action === 'left' && (effectiveOn > today || effectiveOn < yearsFrom(today, -2))) return err(400, 'bad_effective_on');
  if (body.canReturn != null && !isCanReturn(body.canReturn)) return err(400, 'bad_can_return');
  if (body.returnAfter != null && (!isIsoDate(body.returnAfter) || body.returnAfter <= today || body.returnAfter > yearsFrom(today, 2))) return err(400, 'bad_return_after');
  const canReturn = (body.canReturn as CanReturn | undefined) ?? null;
  const returnAfter = (body.returnAfter as string | undefined) ?? null;

  if (aboutLeave && !leaveScope(caller)) return err(403, 'admin_required');
  if (caller.athleteId && caller.athleteId === id) return err(403, 'self');

  try {
    // Everything a write needs is checked BEFORE anything is written: never a state change with no history row.
    const { target, pending } = await readTarget(db, id);
    if (pending || !(await eventsTableReady(db))) return err(503, 'migration_pending', { details: 'migration 458 not applied' });
    if (!target) return err(404, 'not_found');
    if (isProtected(caller, target)) return err(403, 'protected');
    // Nothing is recorded about, or given back to, a person whose account is gone (the entry queue refuses the same).
    if (hasDeletedAddress(target)) return err(409, 'deleted_account');
    const details = mayHandleLeave(caller, target);
    const refusal = leaveScope(caller) ? 'academy_only' : 'admin_required';
    if (aboutLeave && !details) return err(403, refusal);
    const needs461 = action === 'undo' || action === 'edit_reason' || (action === 'left' && (!!canReturn || !!returnAfter || (!!reason && !isReasonCode(reason))));
    if (needs461 && !(await leaveExtrasReady(db))) return err(503, 'migration_pending', { details: 'migration 461 not applied' });

    const isOut = target.status === REMOVED_STATUS;
    const availability = target.availability ?? 'active';
    const event: Omit<LifecycleEventInput, 'athleteId' | 'byAthleteId' | 'actorEmail' | 'kind'> & { kind: LifecycleEventInput['kind'] } =
      { kind: 'left', reason, note, effectiveOn, meta: {} };
    let patch: Record<string, unknown>;
    let needsWatchReconnect = false;

    if (action === 'left') {
      // Out with a reason on the row and no history of it: an earlier `left` whose second write failed. This one finishes it.
      const unfinished = isOut && !!target.left_reason && !!target.removed_at && !currentLeave((await readHistory(db, id)) ?? [], target.removed_at);
      if (isOut && !unfinished) return err(409, 'already_left');
      if (returnAfter && canReturn !== 'yes' && canReturn !== 'maybe') return err(400, 'bad_return_after');
      const day = unfinished && body.effectiveOn == null ? israelDateOf(target.removed_at!) : effectiveOn;
      const removedAt = unfinished && israelDateOf(target.removed_at!) === day ? target.removed_at!
        : day < today ? `${day}T10:00:00.000Z` : new Date().toISOString();
      const why = reason ?? (unfinished ? target.left_reason as LeaveReasonCode : 'unknown');
      patch = { ...SOFT_REMOVED, removed_at: removedAt, left_reason: why };
      Object.assign(event, {
        reason: why, canReturn, returnAfter, effectiveOn: day,
        meta: { removedAt, ...(unfinished ? {} : { fromStatus: target.status }), ...(reason || why !== 'unknown' ? {} : { noReason: true }) },
      });
    } else if (action === 'edit_reason') {
      if (!isOut) return err(409, 'not_left');
      if (!['reason', 'note', 'canReturn', 'returnAfter'].some((k) => k in body)) return err(400, 'nothing_to_change');
      // The new row carries the whole answer as it now stands; a field that was not sent keeps its value.
      const was = currentLeave((await readHistory(db, id)) ?? [], target.removed_at)?.details ?? null;
      const next = {
        reason: reason ?? was?.reason ?? (target.left_reason as LeaveReasonCode | null) ?? 'unknown',
        note: 'note' in body ? note : was?.note ?? null,
        canReturn: 'canReturn' in body ? canReturn : was?.can_return ?? null,
        returnAfter: 'returnAfter' in body ? returnAfter : was?.return_after ?? null,
      };
      if (next.canReturn !== 'yes' && next.canReturn !== 'maybe') {
        if (returnAfter) return err(400, 'bad_return_after');
        next.returnAfter = null;
      }
      const stillMissing = !reason && (!was || !!was.meta?.noReason || !!was.meta?.backfilled) && next.reason === 'unknown';
      Object.assign(event, {
        kind: 'reason_edited', ...next, meta: { removedAt: target.removed_at, ...(stillMissing ? { noReason: true } : {}) },
        effectiveOn: (was && !(was.meta?.backfilled && !target.removed_at) ? was.effective_on : null) ?? (target.removed_at ? israelDateOf(target.removed_at) : today),
      });
      patch = { left_reason: next.reason };
    } else if (action === 'paused' || action === 'injured') {
      if (isOut) return err(409, 'is_left');
      if (availability === action && (target.availability_reason ?? null) === reason) return err(409, 'no_change');
      patch = { availability: action, availability_reason: reason, availability_set_by: 'coach', availability_since: new Date().toISOString() };
      Object.assign(event, { kind: action, meta: { from: availability } });
    } else if (isOut) {
      // undo, or returned from left
      if (!details) return err(403, refusal);
      let status = 'active';
      if (action === 'undo') {
        const rows = (await readHistory(db, id)) ?? [];
        const left = currentLeave(rows, target.removed_at)?.left;
        if (!left || left.meta?.backfilled) return err(409, 'nothing_to_undo');
        if (!openUndo(rows, target.removed_at)) return err(409, 'undo_expired');
        if (typeof left.meta?.fromStatus === 'string') status = left.meta.fromStatus;
        event.kind = 'undone';
      } else {
        event.kind = 'returned';
      }
      patch = { status, removed_at: null, left_reason: null };
      needsWatchReconnect = true;
      event.reason = null; // coming back has no reason; one that is sent is not kept
      event.meta = { from: 'left', leftReason: target.left_reason ?? null };
    } else {
      if (action === 'undo') return err(409, 'not_left');
      // returned, from paused / injured
      if (availability === 'active') return err(409, 'already_active');
      patch = { availability: 'active', availability_reason: null, availability_set_by: null, availability_since: new Date().toISOString() };
      Object.assign(event, { kind: 'returned', reason: null, meta: { from: availability } });
    }

    // Only the row that was read: somebody who deleted their account, or was changed by another admin, in between
    // no longer matches, and nothing is written.
    let write = db.from('athletes').update(patch).eq('id', id);
    write = target.status === null ? write.is('status', null) : write.eq('status', target.status);
    write = target.email === null ? write.is('email', null) : write.eq('email', target.email);
    write = target.removed_at === null ? write.is('removed_at', null) : write.eq('removed_at', target.removed_at);
    const { data: after, error } = await write
      .select('status, availability, availability_reason, removed_at, left_reason').maybeSingle();
    invalidateRoster();
    if (error) throw error;
    if (!after) return err(409, 'changed');
    if (action === 'left') await db.from('push_subscriptions').delete().eq('athlete_id', id);

    const saved = await recordLifecycleEvent(db, { ...event, athleteId: id, byAthleteId: caller.athleteId, actorEmail: caller.email });
    console.log(`[lifecycle] ${caller.email} ${action} ${id}`);
    // For a leave the history row holds what was typed: without it the save failed. Sending the same again completes it.
    if (!saved && aboutLeave && action !== 'undo') return err(500, 'history_not_saved');
    const names = await namesById(db, [caller.athleteId]);
    return NextResponse.json({
      ok: true,
      state: stateOf(after as Target, details),
      event: saved ? eventOut(saved, names, details) : null,
      ...(needsWatchReconnect ? { needsWatchReconnect: true } : {}),
    });
  } catch (error) {
    console.error('[lifecycle] POST failed:', errCode(error));
    return NextResponse.json(internalErrorBody('Failed to update the member'), { status: 500 });
  }
}
