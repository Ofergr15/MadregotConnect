/**
 * A pace update that is not finished yet. The decision row is written first and the weeks
 * after it, so a week that failed (or a call that stopped) used to leave an update that read
 * as done and could not be asked for again. While weeks are still owed, the decision's
 * evidence carries `work`; it is taken off when everything went well, so a finished
 * decision reads exactly as it always has. Server-only.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';
import { paceSuggestionKey, type KindEvidence, type PaceAdjust, type PaceSession, type PaceSuggestion } from './coach-tools';

type Db = SupabaseClient;

const TABLE = 'academy_coach_decisions';

/** An update nobody finished is offered again this long; after it the row is history. */
export const UNFINISHED_DAYS = 14;
/** The route stops at 120 s (`maxDuration`): past this, a "running" update is not running. */
export const RUNNING_MS = 150_000;

export interface OwedDays { weekStart: string; days: number[] }

export interface PaceWork {
  state: 'running' | 'failed';
  /** When this state was written. Also what a second call claims the work by. */
  at: string;
  /** Days that were on the watch and did not get their new paces there. */
  owed: OwedDays[];
  /** The trainee was already told about this update. */
  told: boolean;
}

export interface OpenPaceUpdate {
  id: string;
  athleteId: string;
  action: 'apply' | 'half';
  basisTestDate: string | null;
  fromWeek: string;
  changes: PaceAdjust;
  createdAt: string;
  evidence: Record<string, unknown>;
  work: PaceWork;
}

/** A decision row as it is stored; `work` only while the update is unfinished. */
interface DecisionRow {
  id: string;
  athlete_id: string;
  action: OpenPaceUpdate['action'];
  basis_test_date: string | null;
  week_start: string | null;
  changes: PaceAdjust | null;
  evidence: (Record<string, unknown> & { work?: PaceWork | null }) | null;
  created_at: string;
}

interface RecordedKind { kind: KindEvidence['kind']; fromSec: number; toSec: number; moved: number; hr: KindEvidence['hr']; sessions?: PaceSession[] }

/** An unfinished update as the suggestion it was approved from, read from what the decision recorded. */
export function approvedSuggestion(open: OpenPaceUpdate, name: string, basisTestDate: string): PaceSuggestion {
  const recorded = (open.evidence.kinds ?? []) as RecordedKind[];
  const kinds = recorded.map((k): KindEvidence => {
    const change = k.toSec - k.fromSec;
    const sessions = k.sessions ?? [];
    const off = sessions.map(s => s.actualSec - s.plannedSec).sort((a, b) => a - b);
    const mid = Math.floor(off.length / 2);
    return {
      kind: k.kind,
      direction: change > 0 ? 'slower' : 'faster',
      sessions,
      moved: k.moved,
      deltaSec: !off.length ? change : off.length % 2 ? off[mid] : Math.round((off[mid - 1] + off[mid]) / 2),
      // Only the approved one of the two can be asked for (the route refuses the other), so only it has to be exact.
      proposedSec: open.action === 'half' ? change * 2 : change,
      halfSec: open.action === 'half' ? change : Math.trunc(change / 2),
      hr: k.hr,
      currentSec: k.fromSec,
    };
  });
  return {
    key: paceSuggestionKey(open.athleteId, basisTestDate),
    athleteId: open.athleteId, name, basisTestDate, kinds,
    current: Object.fromEntries(recorded.map(k => [k.kind, k.fromSec])),
  };
}

export const startWork = (now = new Date()): PaceWork => ({ state: 'running', at: now.toISOString(), owed: [], told: false });

export const isRunning = (work: PaceWork, nowMs: number) => work.state === 'running' && nowMs - Date.parse(work.at) < RUNNING_MS;

/** The unfinished updates of these trainees, oldest first. `orThrow`: for the caller that writes by them. */
export async function loadOpenPaceUpdates(supabase: Db, athleteIds: string[], opts: { now?: Date; orThrow?: boolean } = {}): Promise<OpenPaceUpdate[]> {
  if (!athleteIds.length) return [];
  const since = new Date((opts.now ?? new Date()).getTime() - UNFINISHED_DAYS * 86_400_000).toISOString();
  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select('id, athlete_id, action, basis_test_date, week_start, changes, evidence, created_at')
      .in('athlete_id', athleteIds)
      .eq('kind', 'pace')
      .in('action', ['apply', 'half'])
      .gte('created_at', since)
      .order('created_at', { ascending: true });
    if (error) {
      if (isSchemaMissing(error)) return [];
      throw error;
    }
    return ((data || []) as DecisionRow[]).flatMap((r) => {
      if (!r.evidence?.work || !r.week_start) return [];
      return [{
        id: String(r.id),
        athleteId: String(r.athlete_id),
        action: r.action,
        basisTestDate: r.basis_test_date ? String(r.basis_test_date).slice(0, 10) : null,
        fromWeek: String(r.week_start).slice(0, 10),
        changes: r.changes ?? {},
        createdAt: String(r.created_at),
        evidence: r.evidence,
        work: { ...r.evidence.work, owed: r.evidence.work.owed ?? [], told: !!r.evidence.work.told },
      }];
    });
  } catch (err) {
    if (opts.orThrow) throw err;
    console.error('unfinished pace updates read failed:', errorCode(err));
    return [];
  }
}

/** Only the watch is owed: the trainee is told once every written week has the new paces, so the plan itself is done. */
export const onlyWatchLeft = (work: PaceWork) => work.told && work.owed.length > 0;

/** Take the work over (null = close it as it stands); false when another call took it first. */
export async function claimPaceWork(supabase: Db, open: OpenPaceUpdate, work: PaceWork | null): Promise<boolean> {
  const rest = { ...open.evidence };
  delete rest.work;
  const { data, error } = await supabase
    .from(TABLE)
    .update({ evidence: work ? { ...rest, work } : rest })
    .eq('id', open.id)
    .eq('evidence->work->>at', open.work.at)
    .select('id');
  if (error) throw error;
  return (data || []).length > 0;
}

/** Note where the work stands; null = finished. A note that could not be written only means it can be asked for again. */
export async function savePaceWork(supabase: Db, id: string, evidence: Record<string, unknown>, work: PaceWork | null): Promise<void> {
  const rest = { ...evidence };
  delete rest.work;
  try {
    const { error } = await supabase.from(TABLE).update({ evidence: work ? { ...rest, work } : rest }).eq('id', id);
    if (error) console.error('pace update work write failed:', errorCode(error));
  } catch (err) {
    console.error('pace update work write threw:', errorCode(err));
  }
}
