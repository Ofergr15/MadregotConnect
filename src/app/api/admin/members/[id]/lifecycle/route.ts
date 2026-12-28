import { NextResponse } from 'next/server';
import { PUT as markAvailability } from '@/app/api/athletes/[id]/availability/route';
import { neverLetIn } from '@/lib/admin/not-let-in';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { breakDays, settled } from '@/lib/athletes/away';
import { injuryAccess, isUnder21 } from '@/lib/athletes/injury-right';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { logCode } from '@/lib/log-code';
import { EVENTS_TABLE, currentLeave, lifecycleOn, openUndo, readEvents, sameInstant, type LifecycleEvent } from '@/lib/lifecycle/events';
import { namesById } from '@/lib/lifecycle/leavers';
import { Refused, bringBack, editLeave, isProtected, noted, readMember, readNote, recordLeave, seesLeave, type Done, type LeaveBody, type Member } from '@/lib/lifecycle/member';
import { isLeaveReasonCode, isLifecycleAction } from '@/lib/lifecycle/reasons';
import { tenureOf } from '@/lib/lifecycle/tenure';
import { createServerClient } from '@/lib/supabase/server';
import { israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';

type Db = ReturnType<typeof createServerClient>;

const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const refuse = (status: number, code: string) => reply({ error: code, code }, status);

/**
 * GET /api/admin/members/[id]/lifecycle: how long somebody is a member, their state and what happened. Any staff; switch member_lifecycle, off = 404.
 * WHY somebody left, and every note, only for whoever may record it (lib/lifecycle/access); for the rest those fields are
 * null and `leaveDetails` is 'hidden'. The same for everybody about an under-21. docs/contracts/member-lifecycle.md.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gate(request);
  if (g.denied) return g.denied;
  try {
    const m = await readMember(g.db, id);
    if (!m || neverLetIn(m)) return refuse(404, 'not_found');
    const events = await readEvents(g.db, id);
    const details = seesLeave(g.caller, m);
    const out = m.status === REMOVED_STATUS;
    const young = isUnder21(m);
    let rows = young ? [] : events ?? [];
    // An injury is for whoever may see it: for the rest neither it nor the return that ended it is told. Not read = not told.
    if (rows.some(aboutInjury) && !(await injuryAccess(g.db, g.caller, id))?.sees) rows = rows.filter((e) => !aboutInjury(e));
    return reply({
      tenure: young ? null : tenureOf({ createdAt: m.created_at, approvedAt: m.approved_at, isAcademy: m.is_academy, academyJoinedOn: m.academy_joined_on, removedAt: out ? m.removed_at : null }),
      state: stateOf(m, rows, details),
      events: await eventsOut(g.db, rows, details, out ? m.removed_at : null),
      historyAvailable: events !== null,
      leaveDetails: details ? 'visible' : 'hidden',
      undoUntil: details && out ? openUndo(rows, m.removed_at) : null,
    });
  } catch (error) {
    console.error('[lifecycle] GET failed:', logCode(error));
    return reply(internalErrorBody('Failed to load the member lifecycle'), 500);
  }
}

/**
 * POST /api/admin/members/[id]/lifecycle { action, reason?, note?, effectiveOn?, canReturn?, returnAfter? }: record that somebody left, or cancel it.
 *   left · undo (7 days from the recording) · edit_reason · returned (from a leave): an admin, or the academy manager about an academy member.
 *   paused · injured · returned (from those): done by PUT /api/athletes/[id]/availability, with its own rules about who may.
 * Nobody is told, nothing about the member is erased. Before the table is there: 503 migration_pending and nothing is written.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gate(request);
  if (g.denied) return g.denied;
  const { caller, db } = g;
  if (caller.viewingAsBy) return refuse(403, 'view_as');
  if (caller.athleteId && caller.athleteId === id) return refuse(403, 'self');
  const raw = await request.json().catch(() => null);
  const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as LeaveBody & { action?: unknown };
  const action = body.action;
  if (!isLifecycleAction(action)) return refuse(400, 'bad_action');
  try {
    const m = await readMember(db, id);
    if (!m) return refuse(404, 'not_found');
    if (isProtected(caller, m)) return refuse(403, 'protected');
    const out = m.status === REMOVED_STATUS;
    let done: Done;
    if (action === 'left') done = await recordLeave(db, caller, m, body);
    else if (action === 'edit_reason') done = await editLeave(db, caller, m, body);
    else if (action === 'undo' || (action === 'returned' && out)) done = await bringBack(db, caller, m, action);
    else {
      const other = await mark(request, db, caller, m, action, body);
      if (other instanceof Response) return other;
      done = other;
    }
    console.log(`[lifecycle] ${caller.athleteId ?? 'staff with no row'} ${action} ${id}`);
    // The answer is what is there now. It could not be read again: the change stands all the same.
    const after = await readMember(db, id).catch(() => null);
    const details = seesLeave(caller, m);
    const now = after ?? m;
    const isOut = action === 'left' || action === 'edit_reason';
    const state = after ? stateOf(after, done.event && isOut ? [done.event] : [], details) : { ...stateOf(now, [], details), status: isOut ? REMOVED_STATUS : 'active' };
    return reply({
      ok: true, state, event: done.event ? eventOut(done.event, await namesById(db, [caller.athleteId]), details) : null,
      ...(done.needsWatchReconnect ? { needsWatchReconnect: true } : {}),
    });
  } catch (error) {
    if (error instanceof Refused) return refuse(error.status, error.code);
    console.error('[lifecycle] POST failed:', logCode(error));
    return reply(internalErrorBody('Failed to update the member'), 500);
  }
}

async function gate(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied } as const;
  const db = createServerClient();
  if (!(await lifecycleOn(db, caller.athleteId))) return { denied: refuse(404, 'feature_off') } as const;
  return { denied: null, caller, db } as const;
}

/** A break or an injury: today's own route does it, with every rule it has. Here it only gets its line in the history. */
async function mark(request: Request, db: Db, caller: VerifiedCaller, m: Member, action: 'paused' | 'injured' | 'returned', body: LeaveBody): Promise<Done | Response> {
  if (m.status === REMOVED_STATUS) return refuse(409, 'is_left');
  if (body.reason != null && !isLeaveReasonCode(body.reason)) return refuse(400, 'bad_reason');
  const note = readNote(body.note);
  if ((await readEvents(db, m.id)) === null) return refuse(503, 'migration_pending');
  const to = action === 'returned' ? 'active' : action;
  const was = settled(m, israelToday()).availability;
  if (was === to) return refuse(409, action === 'returned' ? 'already_active' : 'no_change');
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  const answer = await markAvailability(
    new Request(new URL(`/api/athletes/${m.id}/availability`, request.url), { method: 'PUT', headers, body: JSON.stringify({ availability: to }) }),
    { params: Promise.resolve({ id: m.id }) },
  );
  if (!answer.ok) {
    const said = (await answer.json().catch(() => ({}))) as { error?: unknown };
    return reply({ ...said, code: said.error ?? 'failed' }, answer.status);
  }
  // Why somebody under 21 is away is not kept.
  if (isUnder21(m)) return { event: null };
  return {
    event: await noted(db, {
      athlete_id: m.id, kind: action, reason: action !== 'returned' && isLeaveReasonCode(body.reason) ? body.reason : null,
      note: action === 'returned' ? null : note, from_status: was, by_athlete_id: caller.athleteId,
    }),
  };
}

/** `from_status` on a return: what it ended. */
const aboutInjury = (e: LifecycleEvent) => e.kind === 'injured' || (e.kind === 'returned' && e.from_status === 'injured');

function stateOf(m: Member, events: readonly LifecycleEvent[], details: boolean) {
  const out = m.status === REMOVED_STATUS;
  const today = settled(m, israelToday());
  return {
    status: m.status ?? 'active',
    availability: today.availability,
    // The days of a break that is on or still ahead, never its kind. Not of somebody who left, nor of an under-21.
    ...(out || isUnder21(m) ? {} : breakDays(today.break)),
    availabilityReason: null,
    removedAt: out ? m.removed_at : null,
    leftReason: details && out ? currentLeave(events, m.removed_at)?.details.reason ?? null : null,
  };
}

function eventOut(e: LifecycleEvent, names: Map<string, string | null>, details: boolean) {
  return {
    id: e.id, kind: e.kind,
    reason: details ? e.reason : null, note: details ? e.note : null,
    canReturn: details ? e.can_return : null, returnAfter: details ? e.return_after : null,
    effectiveOn: e.effective_on, actorName: (e.by_athlete_id && names.get(e.by_athlete_id)) || null, backfilled: false, createdAt: e.at,
  };
}

/**
 * Newest first. When they are out by a removal that nobody recorded as a leave, that removal gets a line of its own above
 * whatever is older: the apps read the first leave in the list as the one they are in.
 */
async function eventsOut(db: Db, events: LifecycleEvent[], details: boolean, removedAt: string | null) {
  const names = await namesById(db, events.map((e) => e.by_athlete_id));
  const rows = events.map((e) => eventOut(e, names, details));
  if (!removedAt || currentLeave(events, removedAt)?.left) return rows;
  const at = events.findIndex((e) => e.kind !== 'paused' && e.kind !== 'injured' && !(e.kind === 'reason_edited' && sameInstant(e.removed_at, removedAt)));
  if (at >= 0 && events[at].kind === 'removed') return rows;
  const line = { id: `${EVENTS_TABLE}-removal`, kind: 'removed', reason: null, note: null, canReturn: null, returnAfter: null,
    effectiveOn: israelToday(new Date(removedAt)), actorName: null, backfilled: true, createdAt: removedAt };
  return at < 0 ? [...rows, line] : [...rows.slice(0, at), line, ...rows.slice(at)];
}
