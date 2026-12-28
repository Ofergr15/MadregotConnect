import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';

/**
 * What `merge_athlete_rows` (migration 097) leaves behind of a trainee's academy (R35-03).
 *
 * It copies `is_academy` alone from the academy columns, and moves only rows that a foreign key ties to the athlete.
 * `weekly_plan_versions.athlete_id` (198) and the week messages' receipts (212) have none, so the weeks a coach built
 * and the messages they sent stayed on the deleted id.
 *
 * NOT carried, on purpose: the pause and its reason, the online track, and a week that is waiting to be published
 * (`state = 'scheduled'`) or whose send to the watch still waits for another try: moving those could send them.
 */

/** Copied only where the row that stays has none. */
const COLUMNS = ['academy_band_id', 'academy_joined_on', 'academy_training_since', 'academy_pace_offset_sec', 'academy_coach_id'] as const;
type Column = (typeof COLUMNS)[number];
export type AcademyCarry = Partial<Record<Column, string | number>>;

type Row = Record<string, unknown>;

/** Read before the merge. An error means the merge should wait: afterwards there is nothing left to read. */
export async function readAcademyOf(admin: SupabaseClient, duplicateId: string, realId: string): Promise<{ carry: AcademyCarry; error?: string }> {
  const { data, error } = await admin.from('athletes').select(`id, is_academy, ${COLUMNS.join(', ')}`).in('id', [duplicateId, realId]);
  if (isMissingColumn(error)) return { carry: {} }; // before migrations 077 and 149
  if (error) return { carry: {}, error: error.message };
  const rows = (data || []) as unknown as Row[];
  const dup = rows.find((r) => r.id === duplicateId);
  const real = rows.find((r) => r.id === realId);
  const carry: AcademyCarry = {};
  if (!dup?.is_academy || !real) return { carry };
  for (const c of COLUMNS) {
    // Somebody who trains in the academy on the row that stays keeps the paces they train by today.
    if (c === 'academy_pace_offset_sec' && real.is_academy) continue;
    if (dup[c] != null && real[c] == null && dup[c] !== realId) carry[c] = dup[c] as string | number;
  }
  return { carry };
}

/** After the merge. Each part stands alone, and a failure is logged: the accounts are already one. */
export async function carryAcademy(admin: SupabaseClient, duplicateId: string, realId: string, carry: AcademyCarry): Promise<void> {
  const part = async (name: string, run: () => Promise<void>) => {
    try { await run(); } catch (err) { console.error(`merge: ${name} not carried from ${duplicateId} to ${realId}:`, errorCode(err)); }
  };
  await part('academy columns', () => carryColumns(admin, realId, carry));
  await part('plan versions', () => carryVersions(admin, duplicateId, realId));
  await part('week messages', () => carryMessages(admin, duplicateId, realId));
}

async function carryColumns(admin: SupabaseClient, realId: string, carry: AcademyCarry): Promise<void> {
  const patch = { ...carry };
  // The lead coach only when the merge moved their link too: naming them lead then opens nothing new to them.
  if (patch.academy_coach_id) {
    const { data, error } = await admin.from('academy_trainee_coaches').select('coach_id').eq('athlete_id', realId).eq('coach_id', patch.academy_coach_id);
    if (error || !data?.length) delete patch.academy_coach_id;
  }
  // One at a time and only into an empty cell, so a write made meanwhile is not covered.
  for (const [column, value] of Object.entries(patch)) {
    const { error } = await admin.from('athletes').update({ [column]: value }).eq('id', realId).is(column, null);
    if (error) console.error(`merge: ${column} not carried to ${realId}:`, errorCode(error));
  }
}

async function carryVersions(admin: SupabaseClient, duplicateId: string, realId: string): Promise<void> {
  const { data, error } = await admin.from('weekly_plan_versions').select('id, week_start, state').eq('athlete_id', duplicateId);
  if (isMissingTable(error) || isMissingColumn(error)) return;
  if (error) throw new Error(error.message);
  const theirs = (data || []) as Array<{ id: string; week_start: string; state: string }>;
  if (!theirs.length) return;
  const { data: own, error: ownError } = await admin.from('weekly_plan_versions').select('week_start').eq('athlete_id', realId);
  if (ownError) throw new Error(ownError.message);
  // A week the row that stays has versions of is left alone: two histories of one week would not read as one.
  const taken = new Set((own || []).map((v) => String(v.week_start)));
  // A send to the watch that waits for another try is looked up by the version's athlete: moving it could send it.
  const { data: open, error: openError } = await admin.from('plan_push_status').select('version_id').in('version_id', theirs.map((v) => v.id)).in('state', ['pending', 'backoff']);
  if (openError && !isMissingTable(openError)) throw new Error(openError.message);
  const sending = new Set((open || []).map((r) => String(r.version_id)));
  const move = theirs.filter((v) => v.state !== 'scheduled' && !sending.has(v.id) && !taken.has(String(v.week_start))).map((v) => v.id);
  if (move.length < theirs.length) console.warn(`merge: ${theirs.length - move.length} plan versions stay on ${duplicateId} (scheduled, still being sent, or a week ${realId} has)`);
  if (!move.length) return;
  // The state is asked again: one that was scheduled a moment ago must not be moved.
  const { error: moveError } = await admin.from('weekly_plan_versions').update({ athlete_id: realId }).in('id', move).neq('state', 'scheduled');
  if (moveError) throw new Error(moveError.message);
}

async function carryMessages(admin: SupabaseClient, duplicateId: string, realId: string): Promise<void> {
  const { data, error } = await admin.from('academy_week_moment_receipts').select('moment_id').eq('athlete_id', duplicateId);
  if (isMissingTable(error)) return;
  if (error) throw new Error(error.message);
  const theirs = (data || []).map((r) => String(r.moment_id));
  if (!theirs.length) return;
  const { data: own, error: ownError } = await admin.from('academy_week_moment_receipts').select('moment_id').eq('athlete_id', realId);
  if (ownError) throw new Error(ownError.message);
  const has = new Set((own || []).map((r) => String(r.moment_id)));
  const move = theirs.filter((id) => !has.has(id));
  if (!move.length) return;
  const { error: moveError } = await admin.from('academy_week_moment_receipts').update({ athlete_id: realId }).eq('athlete_id', duplicateId).in('moment_id', move);
  if (moveError) throw new Error(moveError.message);
  // The coach's own line to this trainee is kept in the message under the trainee's id.
  const { data: moments, error: readError } = await admin.from('academy_week_moments').select('id, notes').in('id', move);
  if (readError) throw new Error(readError.message);
  for (const m of (moments || []) as Array<{ id: string; notes: Record<string, string> | null }>) {
    const line = m.notes?.[duplicateId];
    if (!line || m.notes?.[realId]) continue;
    const notes: Record<string, string> = { ...m.notes, [realId]: line };
    delete notes[duplicateId];
    const { error: noteError } = await admin.from('academy_week_moments').update({ notes }).eq('id', m.id);
    if (noteError) throw new Error(noteError.message);
  }
}
