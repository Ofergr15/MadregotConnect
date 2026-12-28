import type { SupabaseClient } from '@supabase/supabase-js';
import { storedRow } from '@/lib/access/stored-json';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { heldRoles } from '@/lib/auth/roles';
import { isCalendarDate } from '@/lib/calendar-date';
import { COACH_ID, isSuperUser } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { canTakeTrainees, type CoachCandidateRow } from './coaches';
import { COACH_COVER_FEATURE, COACH_COVER_KEY, coversOn, coverStart, earlier, isCoverList, isCoverRow, openFrom, saysLimitation, type CoachCover } from './coach-cover';
import { isRosterTrainee } from './roster-trainee';
import { coachIdsOf, traineeIdsOfCoach } from './trainee-coaches';
import { isU21, u21Among } from './u21';

/**
 * Who covers for whom today, for the places that opened to it. Deliberately NOT inside ./trainee-coaches.ts: that answers who
 * coaches a trainee for every screen and every write of the academy, and somebody who covers gets only the alerts, the
 * questions and the conversation. What else is closed to them stays closed.
 *
 * Everything here that is read on the way to an alert or a list fails to "nobody covers": the trainee's own coaches are
 * told and read as before, whatever happens here. A trainee under 21 is never in a cover, and nobody under 21 covers. Without a
 * birth date it is not known, so they are out too.
 *
 * Nothing from before the first day of the cover (`openFrom` in ./coach-cover.ts). So every question here either gives the start
 * back (`coverOf`, `coveredTrainees`, `coveringFrom`), or takes the time of the thing that is told (`At`).
 */
type Db = SupabaseClient;

/** When the thing that is told was written. Left out: it happens now. A function is asked only when somebody covers. Not known = nobody who covers hears. */
export type At = string | null | (() => string | null | undefined | Promise<string | null | undefined>);
/**
 * Who hears because they cover, each with the last day of it. It goes with the ids to the inbox row (`coverTo`), so nothing is
 * asked a second time. null: they run the academy (or the club) and may read it all anyway, so their row is no cover row and stays.
 */
export type CoverTo = ReadonlyMap<string, string | null>;
const timeOf = async (at: At) => (typeof at === 'function' ? at() : at);

export const coverOn = (db: Db): Promise<boolean> => clubSwitchOn(COACH_COVER_FEATURE, db as never);

export type CoverCandidate = CoachCandidateRow & { is_youth?: boolean | null; birth_date?: string | null };
const born = (r: { birth_date?: string | null }): boolean => isCalendarDate((r.birth_date ?? '').slice(0, 10));
const couldCover = (r: CoverCandidate): boolean => canTakeTrainees(r) && !isU21(r);
export const mayCover = (r: CoverCandidate): boolean => couldCover(r) && born(r) && !isUnder21(r);
/** They could cover, but their birth date is missing. */
export const lacksBirthDate = (r: CoverCandidate): boolean => couldCover(r) && !born(r);

/** Runs the academy or the club: reads every trainee with no cover. */
const readsAll = (r: { role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null; email?: string | null }): boolean =>
  r.is_super_user === true || isSuperUser(r.email) || heldRoles(r.role, r.extra_roles).some((x) => x === 'admin' || x === 'academy_manager');

/** All that is stored, with ended and future ones. THROWS when it was not read. */
export async function readCovers(db: Db): Promise<CoachCover[]> {
  return (await storedRow(db as never, COACH_COVER_KEY, isCoverList))?.value ?? [];
}

/** Of these, who may cover: an academy coach who is in the club, 21 or older by the mark, the role and the birth date. THROWS when it was not read. */
export async function whoMayCover(db: Db, ids: string[]): Promise<Map<string, { readsAll: boolean }>> {
  const { data, error } = await db.from('athletes').select('id, email, role, extra_roles, status, approved, is_youth, birth_date, is_super_user').in('id', ids);
  if (error) throw error;
  return new Map(((data || []) as Array<CoverCandidate & { id: string }>).filter(mayCover).map((r) => [r.id, { readsAll: readsAll(r) }]));
}

/** `readsAll`: whoever covers here reads every trainee anyway. */
type TodaysCover = CoachCover & { readsAll?: boolean };

/** The covers of today. Whoever covers is asked about again each time: a coach who lost the role hears nothing from then on. */
async function coversToday(db: Db): Promise<TodaysCover[]> {
  if (!(await coverOn(db))) return [];
  const today = coversOn(await readCovers(db), israelToday()).filter((c) => Number.isFinite(coverStart(c)));
  if (!today.length) return [];
  const may = await whoMayCover(db, [...new Set(today.map((c) => c.byId))]);
  return today.flatMap((c) => (may.has(c.byId) ? [{ ...c, readsAll: may.get(c.byId)!.readsAll }] : []));
}

/**
 * Takes out who is no trainee of the academy now (`isRosterTrainee`, the rule of the counts), and the trainees under 21: marked, by
 * their role, or by the birth date alone, and whoever has no birth date. For the cover
 * only. `noDate` is filled with those last ones. THROWS when it was not read.
 */
async function grownOnly<T>(db: Db, byTrainee: Map<string, T>, noDate?: Set<string>): Promise<Map<string, T>> {
  const ids = [...byTrainee.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    for (const id of await u21Among(db, part)) byTrainee.delete(id);
    const { data, error } = await db.from('athletes').select('id, birth_date, is_academy, approved, status').in('id', part);
    if (error) throw error;
    const known = new Map(((data || []) as Array<{ id: string; birth_date: string | null } & Parameters<typeof isRosterTrainee>[0]>).filter(isRosterTrainee).map((r) => [r.id, r]));
    for (const id of part) {
      const row = known.get(id);
      if (row && !born(row) && byTrainee.has(id)) noDate?.add(id);
      if (!row || !born(row) || isUnder21(row)) byTrainee.delete(id);
    }
  }
  return byTrainee;
}

const quietly = async <T>(none: T, read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (err) {
    console.error('[coach-cover] not read, nobody covers this time:', errorCode(err));
    return none;
  }
};

/** Who covers for each of these trainees today, beside their own coaches. Only trainees who have somebody. `at`: of what is told about each. */
export function coverersByTrainee(db: Db, coaches: Map<string, string[]>, at?: (traineeId: string) => string | null | undefined): Promise<Map<string, CoverTo>> {
  return quietly(new Map<string, CoverTo>(), async () => {
    const by = await beside(db, await coversToday(db), coaches, at && ((id) => at(id)));
    return new Map([...by].map(([id, covers]) => [id, lastDays(covers)]));
  });
}

/** Each of these who cover, with the later last day when they cover for two of the coaches. */
const lastDays = (covers: TodaysCover[]): CoverTo => {
  const out = new Map<string, string | null>();
  for (const c of covers) if (c.readsAll) out.set(c.byId, null); else if (c.to > (out.get(c.byId) ?? '')) out.set(c.byId, c.to);
  return out;
};

async function beside(db: Db, covers: TodaysCover[], coaches: Map<string, string[]>, at?: (traineeId: string) => string | null | undefined | Promise<string | null | undefined>): Promise<Map<string, TodaysCover[]>> {
  const out = new Map<string, TodaysCover[]>();
  for (const [id, own] of coaches) {
    let by = covers.filter((c) => own.includes(c.coachId) && c.byId !== id && !own.includes(c.byId));
    if (by.length && at) {
      const when = await at(id);
      by = by.filter((c) => openFrom(coverStart(c), when));
    }
    if (by.length) out.set(id, by);
  }
  return out.size ? grownOnly(db, out) : out;
}

/** The covers of one trainee today. Their coaches are read here, and only when somebody covers. */
async function coversOfOne(db: Db, traineeId: string): Promise<TodaysCover[]> {
  const covers = await coversToday(db);
  if (!covers.length) return [];
  return (await beside(db, covers, new Map([[traineeId, await coachIdsOf(db, traineeId, undefined, { orThrow: true })]]))).get(traineeId) ?? [];
}

/** Two covers of one trainee at once (both their coaches are away): the one that began first. */
const first = (covers: CoachCover[]): CoachCover | null => covers.reduce<CoachCover | null>((a, c) => (a ? earlier(a, c) : c), null);

/** Who covers for this trainee today, and to which day. */
export function coverersOf(db: Db, traineeId: string): Promise<CoverTo> {
  return quietly(new Map<string, string | null>() as CoverTo, async () => lastDays(await coversOfOne(db, traineeId)));
}

/** `coachIds`, and whoever covers for one of them; `coverTo` says which of the ids those are. For a list of who hears; never for a write. */
export async function withCoverers(db: Db, traineeId: string, coachIds: string[], at?: At): Promise<{ ids: string[]; coverTo: CoverTo }> {
  if (!coachIds.length) return { ids: coachIds, coverTo: new Map() };
  const by = await quietly([] as TodaysCover[], async () => (
    await beside(db, await coversToday(db), new Map([[traineeId, coachIds]]), at === undefined ? undefined : () => timeOf(at))).get(traineeId) ?? []);
  const coverTo = lastDays(by);
  return { ids: [...coachIds, ...coverTo.keys()], coverTo };
}

/** The cover by which this caller stands in for a coach of this trainee today, or null. What they may read starts at `coverStart` of it. */
export function coverOf(db: Db, callerId: string | null | undefined, traineeId: string): Promise<CoachCover | null> {
  return quietly(null as CoachCover | null, async () => (callerId ? first((await coversOfOne(db, traineeId)).filter((c) => c.byId === callerId)) : null));
}

/** Does this caller cover for a coach of this trainee today? For a write. What is read asks `coverOf`. */
export async function coversTrainee(db: Db, callerId: string | null | undefined, traineeId: string): Promise<boolean> {
  return !!(await coverOf(db, callerId, traineeId));
}

/** Of these trainees, with their coaches: whom this caller covers today, from when (ms) they may read, and to which day. */
export function coveringFrom(db: Db, callerId: string | null | undefined, coaches: Map<string, string[]>): Promise<Map<string, { from: number; to: string }>> {
  return quietly(new Map<string, { from: number; to: string }>(), async () => {
    if (!callerId) return new Map();
    const by = await beside(db, (await coversToday(db)).filter((c) => c.byId === callerId), coaches);
    return new Map([...by].map(([id, covers]) => { const c = first(covers)!; return [id, { from: coverStart(c), to: c.to }]; }));
  });
}

/** The trainees this coach covers today, each with the cover. Never their own trainees. `noDate` is filled with who is left out for want of a birth date. */
export function coveredTrainees(db: Db, coachId: string | null | undefined, noDate?: Set<string>): Promise<Map<string, CoachCover>> {
  return quietly(new Map<string, CoachCover>(), async () => {
    const out = new Map<string, CoachCover>();
    const covers = coachId ? (await coversToday(db)).filter((c) => c.byId === coachId) : [];
    if (!coachId || !covers.length) return out;
    const own = new Set(await traineeIdsOfCoach(db, coachId, { orThrow: true }));
    for (const c of covers) {
      for (const id of await traineeIdsOfCoach(db, c.coachId, { orThrow: true })) {
        const had = out.get(id);
        if (id !== coachId && !own.has(id)) out.set(id, had ? earlier(had, c) : c);
      }
    }
    return grownOnly(db, out, noDate);
  });
}

/**
 * For whoever sets a cover, before it is saved. `staying`: how many trainees of this coach would stay with them, with no reason and
 * no names. `withoutBirthDate`: those of them who are out only because the date is missing, by name, so that it can be filled in.
 * `covered`: how many would go to `byId`, without who is theirs already. Never for whoever covers. THROWS when it was not read.
 */
export async function stayingWithCoach(db: Db, coachId: string, byId?: string | null): Promise<{ staying: number; covered: number; withoutBirthDate: Array<{ id: string; name: string | null }> }> {
  const ids = await traineeIdsOfCoach(db, coachId, { orThrow: true });
  const here = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('athletes').select('id, name, is_academy, status, approved').eq('coach_id', COACH_ID).in('id', ids.slice(i, i + 100));
    if (error) throw error;
    for (const r of (data || []) as Array<{ id: string; name: string | null } & Parameters<typeof isRosterTrainee>[0]>) if (isRosterTrainee(r)) here.set(r.id, r.name);
  }
  const noDate = new Set<string>();
  const covered = await grownOnly(db, new Map(here), noDate);
  const staying = here.size - covered.size;
  if (byId) for (const id of [byId, ...await traineeIdsOfCoach(db, byId, { orThrow: true })]) covered.delete(id);
  return { staying, covered: covered.size, withoutBirthDate: [...noDate].map((id) => ({ id, name: here.get(id) ?? null })) };
}

/** Of these covered trainees, who has a pain report open from before the cover. Only that there is one: no column of it is read. null = not read. */
export async function reportsOpenBefore(db: Db, covered: Map<string, CoachCover>): Promise<Set<string> | null> {
  if (!covered.size) return new Set();
  const { data, error } = await db.from('pain_reports').select('athlete_id, created_at').in('athlete_id', [...covered.keys()]).eq('status', 'open');
  if (error) {
    if (isMissingTable(error)) return new Set();
    console.error('[coach-cover] open reports not read:', errorCode(error));
    return null;
  }
  return new Set(((data || []) as Array<{ athlete_id: string; created_at: string }>)
    .filter((r) => !openFrom(coverStart(covered.get(r.athlete_id)!), r.created_at)).map((r) => r.athlete_id));
}

/**
 * Of these covered trainees, whose intake questionnaire holds a limitation. Only that it does: the text is read here and goes no
 * further. Told whenever it was written, because whoever trains them has to know. null = not read.
 */
export async function limitationsOnFile(db: Db, covered: Map<string, CoachCover>): Promise<Set<string> | null> {
  const out = new Set<string>();
  const ids = [...covered.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const cards = await db.from('academy_candidates').select('id, athlete_id').in('athlete_id', ids.slice(i, i + 100));
    if (cards.error) {
      if (isMissingTable(cards.error)) return new Set();
      console.error('[coach-cover] intake cards not read:', errorCode(cards.error));
      return null;
    }
    const whose = new Map(((cards.data || []) as Array<{ id: string; athlete_id: string }>).map((c) => [c.id, c.athlete_id]));
    if (!whose.size) continue;
    const said = await db.from('academy_characterizations').select('candidate_id, limitations').in('candidate_id', [...whose.keys()]);
    if (said.error) {
      if (isMissingTable(said.error)) return new Set();
      console.error('[coach-cover] limitations not read:', errorCode(said.error));
      return null;
    }
    for (const r of (said.data || []) as Array<{ candidate_id: string; limitations: string | null }>) {
      if (saysLimitation(r.limitations)) out.add(whose.get(r.candidate_id)!);
    }
  }
  return out;
}

/**
 * The rows without what came by a cover that is over, for this trainee or at all. The one rule for the list and for the number on
 * the icon. Nothing is read when there is no such row, and covers that were not read leave the row out.
 */
export async function withoutOverCovers<T extends { created_by?: string | null; actor_athlete_id?: string | null; last_sent_at?: string | null }>(db: Db, athleteId: string, rows: T[]): Promise<T[]> {
  if (!rows.some(isCoverRow)) return rows;
  const now = await coveredTrainees(db, athleteId);
  return rows.filter((r) => {
    if (!isCoverRow(r)) return true;
    const covers = r.actor_athlete_id ? [now.get(r.actor_athlete_id)] : [...now.values()];
    return covers.some((c) => !!c && openFrom(coverStart(c), r.last_sent_at));
  });
}

/** Changes the list on top of what is stored, and only if nobody wrote it since. `change` returning a string refuses, and nothing is written. */
export async function changeCovers<R extends string>(db: Db, change: (list: CoachCover[]) => CoachCover[] | R): Promise<R | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await storedRow(db as never, COACH_COVER_KEY, isCoverList);
    const list = change(row?.value ?? []);
    if (typeof list === 'string') return list;
    const next = { value: JSON.stringify(list), updated_at: new Date(Math.max(Date.now(), Date.parse(row?.updatedAt ?? '') + 1 || 0)).toISOString() };
    if (!row) {
      const { error } = await db.from('app_settings').insert({ key: COACH_COVER_KEY, ...next });
      if (!error) return null;
      if (error.code !== '23505') throw error;
      continue;
    }
    const same = db.from('app_settings').update(next).eq('key', COACH_COVER_KEY);
    const { data, error } = await (row.updatedAt === null ? same.is('updated_at', null) : same.eq('updated_at', row.updatedAt)).select('key');
    if (error) throw error;
    if (data?.length) return null;
  }
  throw new Error('coach cover: changed by others on every try');
}
