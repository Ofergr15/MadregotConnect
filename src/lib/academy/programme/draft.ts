/**
 * The draft of one programme (drawing 156). It is a row of `plan_parse_jobs`, told from the readings of the club's plan by its `stage`:
 * no table of its own, so no migration. One for each person and week: the newest that was not cancelled. "Start over" cancels, it deletes nothing.
 *
 * Every write names the `rev` it was made on (`result->>rev`), so two screens never write over each other.
 */
import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { ACADEMY_PROGRAMME_STAGE } from '@/lib/plan-builder/server';
import type { Answer, Question } from './questions';

export type Db = ReturnType<typeof createServerClient>;
export const PROGRAMME_STAGE = ACADEMY_PROGRAMME_STAGE;
/** A reading runs inside its request (300 s). One that is open for longer was cut. */
export const READING_ENDS_MS = 6 * 60_000;

export interface Mark { kind: 'warmup' | 'cooldown'; dayOfWeek: number; partIndex: number }
export interface LevelDraft {
  base: ParsedWorkout[];
  questions: Question[];
  answers: Record<string, Answer>;
  marks: Mark[];
  notRead: string[];
  approved?: boolean;
  leftOut?: boolean;
  takenFrom?: number;
}
export interface UnknownLevel { id: string; name: string; text: string; plan: LevelDraft; placedIn: number | null; leftOut: boolean }
export type WatchState = 'sent' | 'failed' | 'not_yet' | 'no_watch' | 'not_asked';
/** `sending` is only in the row: the messages were about to go. Found by a later publish, nobody knows if they did. */
export type MessageState = 'sent' | 'waits' | 'lost' | 'unknown' | 'not_yet' | 'not_asked' | 'sending';
export type MissingReason = 'being_edited' | 'week_changed' | 'save_failed' | 'not_read' | 'no_time' | 'no_days_left';
export interface PersonGave {
  level: number;
  /** The week they were about to be given (weekVersionOf), written down before it is saved: a save whose answer was lost is known by it. */
  version?: string;
  saved?: boolean;
  reason?: MissingReason;
  watch?: WatchState;
  message?: MessageState;
}
export interface Publication { claimedAt: string | null; people: Record<string, PersonGave> }
export interface ProgrammeDoc {
  rev: string;
  source: { kind: 'text' | 'image' | 'pdf'; text: string | null };
  levels: Record<string, LevelDraft>;
  unknown: UnknownLevel[];
  /** The club's group days when it was read: where the "אימון קבוצתי" switches start (./group-marks.ts). */
  groupDays?: number[];
  publication: Publication | null;
}
export interface DraftRow { id: string; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; error_code: string | null; created_at: string; result: ProgrammeDoc }

export class RevChanged extends Error { constructor() { super('rev_changed'); this.name = 'RevChanged'; } }

const need = <T>(r: { data: T; error: unknown }): T => { if (r.error) throw r.error; return r.data; };

export async function readDraft(db: Db, me: string, week: string): Promise<DraftRow | null> {
  const rows = need(await db.from('plan_parse_jobs').select('id, status, error_code, created_at, result')
    .eq('created_by', me).eq('week_start', week).eq('stage', PROGRAMME_STAGE).neq('status', 'cancelled')
    .order('created_at', { ascending: false }).limit(1)) as DraftRow[] | null;
  return rows?.[0] ?? null;
}

export async function startDraft(db: Db, me: string, week: string, source: ProgrammeDoc['source']): Promise<DraftRow> {
  const result: ProgrammeDoc = { rev: '1', source, levels: {}, unknown: [], publication: null };
  const now = new Date().toISOString();
  return need(await db.from('plan_parse_jobs')
    .insert({ week_start: week, input_kind: source.kind, created_by: me, status: 'running', stage: PROGRAMME_STAGE, started_at: now, created_at: now, result })
    .select('id, status, error_code, created_at, result').single()) as DraftRow;
}

/** Writes the draft over the `rev` it was read with, and answers the new one. Throws RevChanged when it is not that any more. */
export async function saveDraftDoc(db: Db, row: DraftRow, doc: ProgrammeDoc, status: DraftRow['status'] = row.status, errorCode: string | null = null): Promise<DraftRow> {
  const next: ProgrammeDoc = { ...doc, rev: String(Number(row.result.rev) + 1) };
  const done = need(await db.from('plan_parse_jobs')
    .update({ result: next, status, error_code: errorCode, ...(status !== 'running' && row.status === 'running' ? { finished_at: new Date().toISOString() } : {}) })
    .eq('id', row.id).eq('status', row.status).eq('result->>rev', row.result.rev).select('id')) as Array<{ id: string }> | null;
  if (!done?.length) throw new RevChanged();
  return { ...row, status, error_code: errorCode, result: next };
}

export const anySaved = (doc: ProgrammeDoc): boolean => Object.values(doc.publication?.people ?? {}).some((p) => p.saved);
export const levelSaved = (doc: ProgrammeDoc, level: number): boolean => Object.values(doc.publication?.people ?? {}).some((p) => p.saved && p.level === level);
/** Longer than a publish can run (maxDuration 300 s): one that is older was cut, and the next may go on from it. */
const CLAIM_ENDS_MS = 310_000;
export const isPublishing = (doc: ProgrammeDoc, now = Date.now()): boolean => !!doc.publication?.claimedAt && now - Date.parse(doc.publication.claimedAt) < CLAIM_ENDS_MS;
export const readingCut = (row: DraftRow, now = Date.now()): boolean => row.status === 'running' && now - Date.parse(row.created_at) > READING_ENDS_MS;
