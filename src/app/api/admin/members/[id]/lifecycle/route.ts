import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isProtectedEmail } from '@/lib/constants';
import { softRemove } from '@/lib/admin/purge-athlete';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { internalErrorBody } from '@/lib/api-error';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { tenureOf } from '@/lib/lifecycle/tenure';
import { NOTE_MAX, isIsoDate, isLifecycleAction, isReasonCode, type LifecycleAction, type ReasonCode } from '@/lib/lifecycle/reasons';
import {
  EVENTS_TABLE, EVENT_COLS, eventsTableReady, lifecycleOn, recordLifecycleEvent, type LifecycleEventRow,
} from '@/lib/lifecycle/server';

export const dynamic = 'force-dynamic';

// ═════════════════════════════════════════════════════════════════════════════
// /api/admin/members/[id]/lifecycle — LIFECYCLE-SPEC §7 slice 1, migration 458. Flag member_lifecycle (off → 404).
//
// POST { action: 'left'|'paused'|'injured'|'returned', reason?, note?(≤280), effectiveOn?: 'YYYY-MM-DD' }
//   → 200 { ok, state: { status, availability, availabilityReason, removedAt, leftReason },
//           event: { id, kind, reason, effectiveOn, actorName, createdAt } | null, needsWatchReconnect? }
//   left      ADMIN ONLY (super user or admin role), the same gate as POST /api/admin/entry-queue/remove: softRemove
//             (status removed, removed_at, the watch credentials and push subscriptions dropped) + left_reason.
//   paused /  all staff, the same as PUT /api/athletes/[id]/availability today: availability + availability_reason.
//   injured
//   returned  from paused / injured: all staff → availability active. From left: ADMIN ONLY → status active,
//             removed_at and left_reason cleared, `needsWatchReconnect: true` (softRemove dropped the watch).
//   Every action appends one member_lifecycle_events row; nothing is ever deleted, so "returned" keeps the history.
//   400 bad body · 403 not staff / not admin for left / the caller themselves / an admin or protected row / view-as ·
//   404 unknown id or flag off · 409 nothing to change · 503 migration_pending (458 not pasted; checked before a write).
//
// GET → { tenure: { since, months, basis, endedAt } | null, state, events: [newest first, ≤50], historyAvailable }
//   Any staff. Before 458: events [] and historyAvailable false (tenure still answers).
//
// Staff only, all of it: reasons and notes never reach a member (spec §6).
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;

interface Target {
  id: string; name: string | null; email: string | null; role: string | null; is_super_user: boolean | null;
  status: string | null; availability: string | null; availability_reason: string | null; left_reason: string | null;
  removed_at: string | null; created_at: string | null; approved_at: string | null; is_academy: boolean | null; academy_joined_on: string | null;
}
const TARGET_COLS = 'id, name, email, role, is_super_user, status, availability, availability_reason, left_reason, removed_at, created_at, approved_at, is_academy, academy_joined_on';

const err = (status: number, code: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error: code, code, ...extra }, { status });
const isAdmin = (c: VerifiedCaller) => c.isSuperUser || hasRole(c, 'admin');

const stateOf = (t: Pick<Target, 'status' | 'availability' | 'availability_reason' | 'removed_at' | 'left_reason'>) => ({
  status: t.status ?? 'active',
  availability: t.availability ?? 'active',
  availabilityReason: t.availability_reason ?? null,
  removedAt: t.removed_at ?? null,
  leftReason: t.left_reason ?? null,
});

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

async function namesOf(db: Db, ids: string[]): Promise<Map<string, string | null>> {
  if (!ids.length) return new Map();
  const { data } = await db.from('athletes').select('id, name').in('id', ids);
  return new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((r) => [r.id, r.name ?? null]));
}

const eventOut = (e: LifecycleEventRow, names: Map<string, string | null>) => ({
  id: e.id,
  kind: e.kind,
  reason: e.reason ?? null,
  note: e.note ?? null,
  effectiveOn: e.effective_on,
  actorName: e.by_athlete_id ? names.get(e.by_athlete_id) ?? null : null,
  backfilled: !!e.meta?.backfilled,
  createdAt: e.at,
});

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gate(request);
  if (g.denied) return g.denied;
  try {
    const { target, pending } = await readTarget(g.db, id);
    if (pending) return err(503, 'migration_pending', { details: 'migration 458 not applied' });
    if (!target) return err(404, 'not_found');
    const { data, error } = await g.db.from(EVENTS_TABLE).select(EVENT_COLS).eq('athlete_id', id).order('at', { ascending: false }).limit(50);
    const historyAvailable = !(error && isSchemaMissing(error));
    if (error && historyAvailable) throw error;
    const rows = (historyAvailable ? data ?? [] : []) as LifecycleEventRow[];
    const names = await namesOf(g.db, [...new Set(rows.map((r) => r.by_athlete_id).filter((x): x is string => !!x))]);
    const out = target.status === REMOVED_STATUS;
    return NextResponse.json({
      tenure: tenureOf({
        createdAt: target.created_at, approvedAt: target.approved_at, isAcademy: target.is_academy,
        academyJoinedOn: target.academy_joined_on, removedAt: out ? target.removed_at : null,
      }),
      state: stateOf(target),
      events: rows.map((r) => eventOut(r, names)),
      historyAvailable,
    });
  } catch (error) {
    console.error('[lifecycle] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to load the member lifecycle'), { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gate(request);
  if (g.denied) return g.denied;
  const { caller, db } = g;
  if (caller.viewingAsBy) return err(403, 'view_as');

  const body = (await request.json().catch(() => ({}))) as { action?: unknown; reason?: unknown; note?: unknown; effectiveOn?: unknown };
  if (!isLifecycleAction(body.action)) return err(400, 'bad_action');
  const action: LifecycleAction = body.action;
  if (body.reason != null && !isReasonCode(body.reason)) return err(400, 'bad_reason');
  if (body.note != null && (typeof body.note !== 'string' || body.note.length > NOTE_MAX)) return err(400, 'bad_note');
  if (body.effectiveOn != null && !isIsoDate(body.effectiveOn)) return err(400, 'bad_effective_on');
  const reason = (body.reason as ReasonCode | undefined) ?? null;
  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null;
  const effectiveOn = (body.effectiveOn as string | undefined) ?? israelToday();

  if (action === 'left' && !isAdmin(caller)) return err(403, 'admin_required');
  if (caller.athleteId && caller.athleteId === id) return err(403, 'self');

  try {
    // Both halves of 458 are checked BEFORE anything is written: never a state change with no history row.
    const { target, pending } = await readTarget(db, id);
    if (pending || !(await eventsTableReady(db))) return err(503, 'migration_pending', { details: 'migration 458 not applied' });
    if (!target) return err(404, 'not_found');
    if (target.role === 'admin' || target.is_super_user || isProtectedEmail(target.email)) return err(403, 'protected');

    const isOut = target.status === REMOVED_STATUS;
    const availability = target.availability ?? 'active';
    let patch: Record<string, unknown>;
    let needsWatchReconnect = false;
    let meta: Record<string, unknown> = {};

    if (action === 'left') {
      if (isOut) return err(409, 'already_left');
      const r = await softRemove(db, id);
      if (!r.ok) throw new Error(r.error || 'softRemove failed');
      patch = { left_reason: reason ?? 'unknown' };
    } else if (action === 'paused' || action === 'injured') {
      if (isOut) return err(409, 'is_left');
      if (availability === action && (target.availability_reason ?? null) === reason) return err(409, 'no_change');
      patch = { availability: action, availability_reason: reason, availability_set_by: 'coach', availability_since: new Date().toISOString() };
      meta = { from: availability };
    } else if (isOut) {
      // returned, from left
      if (!isAdmin(caller)) return err(403, 'admin_required');
      patch = { status: 'active', removed_at: null, left_reason: null };
      needsWatchReconnect = true;
      meta = { from: 'left', leftReason: target.left_reason ?? null };
    } else {
      // returned, from paused / injured
      if (availability === 'active') return err(409, 'already_active');
      patch = { availability: 'active', availability_reason: null, availability_set_by: null, availability_since: new Date().toISOString() };
      meta = { from: availability };
    }

    const { data: after, error } = await db.from('athletes').update(patch).eq('id', id)
      .select('status, availability, availability_reason, removed_at, left_reason').maybeSingle();
    if (error) throw error;

    const event = await recordLifecycleEvent(db, {
      athleteId: id,
      kind: action,
      reason: action === 'left' ? (reason ?? 'unknown') : reason,
      note,
      effectiveOn,
      byAthleteId: caller.athleteId,
      actorEmail: caller.email,
      meta,
    });
    console.log(`[lifecycle] ${caller.email} ${action} ${id} (${target.name})`);
    const names = caller.athleteId ? await namesOf(db, [caller.athleteId]) : new Map<string, string | null>();
    return NextResponse.json({
      ok: true,
      state: stateOf((after as Target | null) ?? { ...target, ...patch } as Target),
      event: event ? eventOut(event, names) : null,
      ...(needsWatchReconnect ? { needsWatchReconnect: true } : {}),
    });
  } catch (error) {
    console.error('[lifecycle] POST failed:', error);
    return NextResponse.json(internalErrorBody('Failed to update the member'), { status: 500 });
  }
}
