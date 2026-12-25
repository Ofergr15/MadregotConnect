import type { loadAthleteFeeds } from '@/lib/academy/data-feed-server';
import { coachIdsByTrainee } from '@/lib/academy/trainee-coaches';
import type { FeatureKey } from '@/lib/features/flags';
import { enablementRows, featureResolution } from '@/lib/features/server';
import { loadPackLane } from '@/lib/groups/pack-lane';
import { loadPackMoves } from '@/lib/groups/pack-moves';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

// Who reads the PAIN ANSWER OF A RUN (workout_feedback.pain) because of what they are to that runner, on top of
// staffMaySeePain (./pain). Owner's yes of 2026-12-25, behind `pain_answers_to_leaders` (off = nothing here applies):
//
//   leader : leads the runner's own pack (pack_leaders), when it is pack 1, 2 or 3. A leader is a runner, not staff:
//            they read it on GET /api/packs/[id]/pain-answers only, never on a staff route.
//   coach  : a staff account paired with that trainee (trainee-coaches), when the trainee is in the academy or under 21.
//
// The relation is read now, every time: a pack or a coach that was changed is a no. A read that failed THROWS here;
// the readers (./pain-answer-readers) turn it into "not shown", and nobody may turn it into "no pain reported".
// The pain REPORTS (pain_reports, with a body area) are not part of this: they stay on staffMaySeePain alone.
//
// Nothing from before: an answer counts only when it was given after the switch opened for this reader
// (painAnswersOpenSince), and for a leader also after the runner joined the pack (leaderReadsFrom).

type Db = Parameters<typeof loadAthleteFeeds>[0];

export const PAIN_ANSWERS_FEATURE = 'pain_answers_to_leaders' satisfies FeatureKey;

export type PainRelation = 'leader' | 'coach';

/** A stored time in milliseconds, or null when it is none. Never compared as text: the database writes a time in more than one form. */
export const momentOf = (at: string | null | undefined): number | null => {
  const ms = Date.parse(at ?? '');
  return Number.isFinite(ms) ? ms : null;
};

/**
 * Since when it is open for this reader: the time of the switch row that decides for them. An answer given before that
 * was given under "only the coaches and the managers". Null = not open. Any doubt is null, and so is a row with no time.
 * Switching it on again moves the time forward, never back.
 */
export async function painAnswersOpenSince(db: Db, readerId: string | null | undefined): Promise<number | null> {
  if (!readerId) return null;
  try {
    const { enabled, source } = await featureResolution(PAIN_ANSWERS_FEATURE, readerId, db);
    return enabled ? momentOf(source?.setAt) : null;
  } catch {
    return null;
  }
}

interface PersonRow { id: string; group_id: string | null; status: string | null; availability: string | null; is_academy: boolean | null; is_youth?: boolean | null }

/** The roster asks about the whole club: that many ids in one address is too long. */
const CHUNK = 200;

/** U21: `is_youth` is read here, not from the cached list, which can be a minute old. No such column = no youth. */
async function people(db: Db, ids: string[]): Promise<Map<string, PersonRow>> {
  if (ids.length > CHUNK) {
    const parts = await Promise.all(Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, i) => people(db, ids.slice(i * CHUNK, (i + 1) * CHUNK))));
    return new Map(parts.flatMap((m) => [...m]));
  }
  const cols = 'id, group_id, status, availability, is_academy';
  const read = (c: string) => db.from('athletes').select(c).in('id', ids);
  let res = await read(`${cols}, is_youth`);
  if (res.error && isMissingColumn(res.error, 'is_youth')) res = await read(cols);
  if (res.error) throw res.error;
  return new Map(((res.data || []) as unknown as PersonRow[]).map((r) => [r.id, r]));
}

const inTheClub = (p: PersonRow | undefined): p is PersonRow => !!p && (p.status ?? 'active') === 'active';

/** The packs among `packIds` that this person leads now, of packs 1, 2 and 3. */
async function ledPacks(db: Db, readerId: string, packIds: string[]): Promise<Set<string>> {
  const { data, error } = await db.from('pack_leaders').select('pack_id').eq('athlete_id', readerId).in('pack_id', packIds);
  if (error) throw error;
  const led = [...new Set(((data || []) as Array<{ pack_id: string }>).map((r) => r.pack_id))];
  const lanes = await Promise.all(led.map((id) => loadPackLane(db, id)));
  return new Set(led.filter((_, i) => lanes[i] !== null));
}

/** May this person be a reader at all: in the club, not on a break, and not under 21 themselves. */
const mayRead = (p: PersonRow | undefined): boolean => inTheClub(p) && p.availability !== 'paused' && p.is_youth !== true;

/**
 * What the reader is to each of these runners now. Runners they are nothing to are not in it, and neither are they
 * themselves. `isStaff` = the reader's verified account: a pairing of somebody who is not staff any more is a no.
 */
export async function painRelations(db: Db, reader: { athleteId: string; isStaff: boolean }, runnerIds: string[]): Promise<Map<string, PainRelation>> {
  const out = new Map<string, PainRelation>();
  const ids = [...new Set(runnerIds)].filter((id) => id && id !== reader.athleteId);
  if (!ids.length) return out;
  const rows = await people(db, [reader.athleteId, ...ids]);
  if (!mayRead(rows.get(reader.athleteId))) return out;
  const runners = ids.map((id) => rows.get(id)).filter(inTheClub);

  // U21 + academy: the trainee's own coach, and nobody by role.
  const trainees = reader.isStaff ? runners.filter((r) => r.is_academy || r.is_youth) : [];
  if (trainees.length) {
    const coaches = await coachIdsByTrainee(db, trainees.map((r) => r.id), undefined, { orThrow: true });
    for (const r of trainees) if (coaches.get(r.id)?.includes(reader.athleteId)) out.set(r.id, 'coach');
  }
  // A pack leader: the club runners of the pack. Never a U21 (an adult runner reads nothing of a minor), nor an academy trainee, whose pain is their coach's.
  const members = runners.filter((r) => r.group_id && !r.is_academy && !r.is_youth);
  if (members.length) {
    const led = await ledPacks(db, reader.athleteId, [...new Set(members.map((r) => r.group_id as string))]);
    for (const r of members) if (led.has(r.group_id as string)) out.set(r.id, 'leader');
  }
  return out;
}

/** Does this person lead this pack now, and is it one of packs 1-3? Throws when that could not be read. */
export async function leadsPack(db: Db, readerId: string, packId: string): Promise<boolean> {
  const rows = await people(db, [readerId]);
  return mayRead(rows.get(readerId)) && (await ledPacks(db, readerId, [packId])).has(packId);
}

/**
 * From when a leader of `packId` reads each of these runners: since they joined this pack. A runner who is not in the
 * answer has no date to rely on, and is hidden. Throws when it could not be read. No date to rely on:
 *   - no row of theirs in athlete_pack_history (it is written on a move, not when an account is made), a last row that
 *     names another pack (a move whose row was not written), or a move that starts on a later day;
 *   - ever in the academy, and out of it now: the day they left is not stored (`ended_on` is the end of a pairing, and
 *     somebody can stay on without a coach), so their academy days cannot be told apart.
 * The later of the day the move counts from and the moment it was written: a move can be dated back.
 */
export async function leaderReadsFrom(db: Db, packId: string, runnerIds: string[], now = Date.now()): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!runnerIds.length) return out;
  const [people, moves, pairs] = await Promise.all([
    db.from('athletes').select('id, group_id, is_academy, academy_joined_on').in('id', runnerIds),
    loadPackMoves(db, runnerIds),
    fetchAllRows<{ athlete_id: string }>((from, to) => db.from('academy_coach_history').select('id, athlete_id').in('athlete_id', runnerIds).order('id').range(from, to)),
  ]);
  if (people.error) throw people.error;
  if (moves.error) throw moves.error;
  const coached = new Set(pairs.map((r) => r.athlete_id));
  for (const p of (people.data || []) as Array<{ id: string; group_id: string | null; is_academy: boolean | null; academy_joined_on: string | null }>) {
    if (p.group_id !== packId || p.is_academy || p.academy_joined_on || coached.has(p.id)) continue;
    const last = moves.rows.filter((r) => r.athlete_id === p.id)
      .sort((a, b) => a.from_date.localeCompare(b.from_date) || (a.created_at ?? '').localeCompare(b.created_at ?? '')).at(-1);
    const [day, written] = [momentOf(last?.from_date), momentOf(last?.created_at)];
    if (last?.group_id !== packId || day === null || written === null) continue;
    const from = Math.max(day, written);
    if (from <= now) out.set(p.id, from);
  }
  return out;
}

export const unreadable = (err: unknown) =>
  console.error('[pain] relation unreadable, pain hidden:', (err as { code?: string } | null)?.code ?? (err as Error)?.name);

/**
 * Of the staff a pain push goes to, who must get it with neutral words (no name, no pain, no face, no runner on the inbox row): the new readers,
 * and anybody of whom that could not be read. It adds nobody and takes nobody off. Off = nobody.
 */
export async function neutralPainWords(db: Db, recipientIds: string[], runnerId: string): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    const rows = recipientIds.length ? await enablementRows(PAIN_ANSWERS_FEATURE, db) : null;
    if (!rows?.some((r) => r.enabled)) return out;
  } catch {
    return out;
  }
  await Promise.all(recipientIds.map(async (id) => {
    if ((await painAnswersOpenSince(db, id)) === null) return;
    const related = await painRelations(db, { athleteId: id, isStaff: true }, [runnerId]).then((m) => m.size > 0, (err) => { unreadable(err); return true; });
    if (related) out.add(id);
  }));
  return out;
}
