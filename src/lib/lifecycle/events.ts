import type { createServerClient } from '@/lib/supabase/server';
import { enablementRows, featureOnForAnyone, isFeatureEnabled } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { logCode } from '@/lib/log-code';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { LIFECYCLE_FEATURE, undoUntil, type CanReturn, type LeaveReasonCode, type LifecycleEventKind } from './reasons';

// ═════════════════════════════════════════════════════════════════════════════
// The history of who left, why, and who came back: one table, member_lifecycle_events (staff only: no policy, the service
// role alone reads it). Nothing about a leave is on the athletes row, so no list of members can carry it.
//
// A leave belongs to ONE removal. `removed_at` on the event is the very value the leave wrote to athletes.removed_at.
// Every door that brings somebody back clears that date and every later removal writes another one, so an old leave
// never explains, and never undoes, a newer removal. The one case with the same date is somebody taken out again while
// they are out already: `endLeaveOnRecord`, which those doors call first.
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;

export const EVENTS_TABLE = 'member_lifecycle_events';
export const EVENT_COLS = 'id, athlete_id, kind, reason, note, can_return, return_after, effective_on, removed_at, from_status, by_athlete_id, at';

export interface LifecycleEvent {
  id: string; athlete_id: string; kind: LifecycleEventKind;
  /** Null on a leave: nobody said why. `unknown` is an answer. */
  reason: LeaveReasonCode | null;
  note: string | null; can_return: CanReturn | null; return_after: string | null;
  effective_on: string; removed_at: string | null; from_status: string | null; by_athlete_id: string | null; at: string;
}
export type NewEvent = Pick<LifecycleEvent, 'athlete_id' | 'kind'> & Partial<Omit<LifecycleEvent, 'id' | 'at'>>;

/** On for this caller. A staff account with no athlete row goes by the club's own row. Any doubt = off. */
export async function lifecycleOn(db: Db, athleteId: string | null | undefined): Promise<boolean> {
  try {
    return athleteId
      ? await isFeatureEnabled(LIFECYCLE_FEATURE, athleteId, db)
      : resolveClubScope(LIFECYCLE_FEATURE, (await enablementRows(LIFECYCLE_FEATURE, db)) ?? []);
  } catch {
    return false;
  }
}

/** One row. Throws when it was not saved. */
export async function addEvent(db: Db, e: NewEvent): Promise<LifecycleEvent> {
  const { data, error } = await db.from(EVENTS_TABLE).insert({ ...e, effective_on: e.effective_on ?? israelToday() }).select(EVENT_COLS).single();
  if (error) throw error;
  return data as unknown as LifecycleEvent;
}

/** The member's history, newest first. Null = the table is not there. */
export async function readEvents(db: Db, athleteId: string): Promise<LifecycleEvent[] | null> {
  const { data, error } = await db.from(EVENTS_TABLE).select(EVENT_COLS).eq('athlete_id', athleteId).is('voided_at', null)
    .order('at', { ascending: false }).limit(100);
  if (!error) return (data ?? []) as unknown as LifecycleEvent[];
  if (isSchemaMissing(error)) return null;
  throw error;
}

export const sameInstant = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();

/**
 * The leave that explains why somebody is out now, from their history newest first. `details` holds the reason and the note
 * as they stand (the leave, or its last correction); `left` is the leave itself, null when an admin took them out and the
 * reason was added later. Null = nobody recorded a leave for this removal.
 */
export function currentLeave(events: readonly LifecycleEvent[], removedAt: string | null | undefined): { details: LifecycleEvent; left: LifecycleEvent | null } | null {
  let details: LifecycleEvent | null = null;
  for (const e of events) {
    if (e.kind === 'paused' || e.kind === 'injured') continue;
    if ((e.kind !== 'left' && e.kind !== 'reason_edited') || !sameInstant(e.removed_at, removedAt)) break;
    details ??= e;
    if (e.kind === 'left') return { details, left: e };
  }
  return details && { details, left: null };
}

/** Until when this member's leave can be cancelled; null = it cannot. */
export function openUndo(events: readonly LifecycleEvent[], removedAt: string | null, now = Date.now()): string | null {
  const left = currentLeave(events, removedAt)?.left;
  if (!left) return null;
  const until = undoUntil(left.at);
  return new Date(until).getTime() > now ? until : null;
}

/**
 * Somebody is about to be taken out by one of the older doors. When they are out already with a leave on record, that
 * removal is the later word: it is noted first, and the leave can no longer be undone. Off for everybody = nothing is read.
 * Throws when it could not be noted: the door then answers a failure and nobody's leave is left open by mistake.
 */
export async function endLeaveOnRecord(db: Db, athleteId: string, byAthleteId: string | null): Promise<void> {
  const on = await featureOnForAnyone(LIFECYCLE_FEATURE, db).catch(() => null);
  if (on === false) return;
  try {
    const events = await readEvents(db, athleteId);
    if (!events?.length) return;
    const { data, error } = await db.from('athletes').select('status, removed_at').eq('id', athleteId).maybeSingle();
    if (error) throw error;
    if (data?.status !== 'removed' || !currentLeave(events, data.removed_at)?.left) return;
    await addEvent(db, { athlete_id: athleteId, kind: 'removed', removed_at: data.removed_at, by_athlete_id: byAthleteId });
  } catch (err) {
    console.error('[lifecycle] a later removal was not noted:', logCode(err));
    // Whether the switch is on was not read either: as before this feature.
    if (on === null) return;
    throw err;
  }
}
