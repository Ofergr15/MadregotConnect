import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { getStreamServerClient } from '@/lib/stream/server';
import { israelToday } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';
import { syncAcademyThreadCoaches } from './thread-server';
import { TRAINEE_COACHES_TABLE, coachesOf, mergeCoachLinks, type SetCoachesResult } from './trainee-coaches';

type Db = ReturnType<typeof createServerClient>;
interface Link { athlete_id: string; coach_id: string; since?: string | null; created_at?: string | null }

const linksOf = (supabase: Db, athleteId: string) =>
  supabase.from(TRAINEE_COACHES_TABLE).select('athlete_id, coach_id, since, created_at').in('athlete_id', [athleteId]);

const merged = (athleteId: string, first: string | null, links: Link[] | null) =>
  coachesOf(mergeCoachLinks([{ id: athleteId, academy_coach_id: first }], links), athleteId);

/** The trainee's coaches as they are now; null = a read failed. `links` null = the table is not there (before 135). */
async function readNow(supabase: Db, athleteId: string): Promise<{ links: Link[] | null; first: string | null; before: string[] } | null> {
  const [{ data: row, error: rowErr }, read] = await Promise.all([
    supabase.from('athletes').select('id, academy_coach_id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle(),
    linksOf(supabase, athleteId),
  ]);
  if (rowErr || !row) return null;
  const tableMissing = !!read.error && isMissingTable(read.error);
  if (read.error && !tableMissing) {
    console.error('academy_trainee_coaches read failed:', errorCode(read.error));
    return null;
  }
  const links = tableMissing ? null : ((read.data ?? []) as Link[]);
  const first = (row as { academy_coach_id?: string | null }).academy_coach_id ?? null;
  return { links, first, before: merged(athleteId, first, links) };
}

/**
 * Add coaches to a trainee. INSERT ONLY: nothing here deletes a link or changes a first coach that is there.
 *
 * `setTraineeCoaches` replaces a whole set, so "add" through it was "write what I read before, plus one": a coach
 * the read missed, or one added since, was taken off. Here the coaches are read right before the write, and only
 * to know who is new. A read that fails writes nothing; only a table that is not there (before 135) is "no table".
 */
export async function addTraineeCoaches(
  supabase: Db,
  athleteId: string,
  coachIds: string[],
  actor: { reason?: string | null } = {},
): Promise<SetCoachesResult> {
  const now = await readNow(supabase, athleteId);
  if (!now) return { ok: false, reason: 'failed' };
  const { links, first, before } = now;
  const added = [...new Set(coachIds)].filter((c) => c && c !== athleteId && !before.includes(c));
  const after = [...before, ...added];
  if (added.length && !links && after.length > 1) return { ok: false, reason: 'no_schema' };

  if (links && added.length) {
    // Whoever is only in the old column gets a link too, as `setTraineeCoaches` does.
    const linked = new Set(links.map((l) => l.coach_id));
    const { error } = await supabase.from(TRAINEE_COACHES_TABLE).upsert(
      after.filter((c) => !linked.has(c)).map((coach_id) => ({ athlete_id: athleteId, coach_id, since: israelToday() })),
      { onConflict: 'athlete_id,coach_id', ignoreDuplicates: true },
    );
    if (error) {
      console.error('academy_trainee_coaches insert failed:', errorCode(error));
      return { ok: false, reason: 'failed' };
    }
  }

  if (!first && after.length) {
    // Also when nobody is new: an earlier write that failed left it empty, and some reads go by it alone.
    // Only while the column is still empty: somebody else's first coach, set since the read, stays.
    const lead = after[0];
    const set = await supabase.from('athletes').update({ academy_coach_id: lead })
      .eq('id', athleteId).eq('coach_id', COACH_ID).is('academy_coach_id', null).select('id');
    const took = !set.error && !(Array.isArray(set.data) && set.data.length === 0);
    if (set.error) console.error('Academy first coach write failed:', errorCode(set.error));
    // Before 135 the column is all there is. After it, the link is in and the coach is theirs.
    if (!took && !links) return { ok: false, reason: 'failed' };
    if (took && !before.length) await openHistory(supabase, athleteId, lead, actor.reason ?? null);
  }
  return { ok: true, before, after, added, removed: [], unchanged: !added.length };
}

/**
 * Take ONE coach off a trainee: the only link deleted is theirs, so a coach the read missed, or one added since, stays.
 *
 * The link goes first and the first-coach column after it. Whatever fails, the answer is a failure and the coach is
 * still read as theirs, so asking again finishes it.
 */
export async function removeTraineeCoach(
  supabase: Db,
  athleteId: string,
  coachId: string,
  actor: { reason?: string | null } = {},
): Promise<SetCoachesResult> {
  const now = await readNow(supabase, athleteId);
  if (!now) return { ok: false, reason: 'failed' };
  const { links, first, before } = now;
  if (!before.includes(coachId)) return { ok: true, before, after: before, added: [], removed: [], unchanged: true };

  if (links?.some((l) => l.coach_id === coachId)) {
    const { error } = await supabase.from(TRAINEE_COACHES_TABLE).delete().eq('athlete_id', athleteId).eq('coach_id', coachId);
    if (error) {
      console.error('academy_trainee_coaches delete failed:', errorCode(error));
      return { ok: false, reason: 'failed' };
    }
  }

  let after = before.filter((c) => c !== coachId);
  if (first === coachId) {
    // Who leads now is asked again: a coach taken off since the first read must not come back through the column.
    if (links) {
      const left = await linksOf(supabase, athleteId);
      if (left.error) {
        console.error('academy_trainee_coaches read failed:', errorCode(left.error));
        return { ok: false, reason: 'failed' };
      }
      after = merged(athleteId, null, (left.data ?? []) as Link[]).filter((c) => c !== coachId);
    }
    const lead = after[0] ?? null;
    // Only while they still lead: somebody else's first coach, set since the read, stays.
    const set = await supabase.from('athletes').update({ academy_coach_id: lead })
      .eq('id', athleteId).eq('coach_id', COACH_ID).eq('academy_coach_id', coachId).select('id');
    if (set.error) {
      console.error('Academy first coach write failed:', errorCode(set.error));
      return { ok: false, reason: 'failed' };
    }
    const took = !(Array.isArray(set.data) && set.data.length === 0);
    if (took) await openHistory(supabase, athleteId, lead, actor.reason ?? null);
  }
  return { ok: true, before, after, added: [], removed: [coachId], unchanged: false };
}

/** The history follows the first coach only (one open row per trainee; none when nobody leads). Logged, not fatal. */
async function openHistory(supabase: Db, athleteId: string, coachId: string | null, reason: string | null): Promise<void> {
  const today = israelToday();
  const closed = await supabase.from('academy_coach_history').update({ ended_on: today }).eq('athlete_id', athleteId).is('ended_on', null);
  if (closed.error) console.error('Academy coach history close failed:', errorCode(closed.error));
  if (!coachId) return;
  const opened = await supabase.from('academy_coach_history').insert({ athlete_id: athleteId, coach_id: coachId, started_on: today, reason });
  if (opened.error) console.error('Academy coach history open failed:', errorCode(opened.error));
}

/** `addTraineeCoaches` plus the shared chat, which gains the new coaches and loses nobody. */
export function addPairCoaches(athleteId: string, coachIds: string[], reason: string | null): Promise<SetCoachesResult> {
  return withChat(athleteId, (supabase) => addTraineeCoaches(supabase, athleteId, coachIds, { reason }));
}

/** `removeTraineeCoach` plus the shared chat, which loses that coach only. */
export function removePairCoach(athleteId: string, coachId: string, reason: string | null): Promise<SetCoachesResult> {
  return withChat(athleteId, (supabase) => removeTraineeCoach(supabase, athleteId, coachId, { reason }));
}

/** The write, then the chat's members (best effort, as in `setPairCoaches`). */
async function withChat(athleteId: string, write: (supabase: Db) => Promise<SetCoachesResult>): Promise<SetCoachesResult> {
  const supabase = createServerClient();
  // One trainee whose write threw is that trainee's failure, not the end of the whole request.
  const result = await write(supabase).catch((err: unknown): SetCoachesResult => {
    console.error('Academy coach write threw:', errorCode(err));
    return { ok: false, reason: 'failed' };
  });
  if (result.ok && (result.added.length || result.removed.length) && process.env.STREAM_API_KEY && process.env.STREAM_API_SECRET) {
    try {
      await syncAcademyThreadCoaches(getStreamServerClient(), supabase, athleteId, result.removed);
    } catch (err) {
      console.error('Academy thread membership sync failed (the pair is saved):', errorCode(err));
    }
  }
  return result;
}
