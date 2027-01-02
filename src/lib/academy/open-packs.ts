import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { isFeatureEnabled } from '@/lib/features/server';
import { isOpenedPack, levelName, isClubNumber } from './bands';
import { INJURED_KIND, isInjuredBand, keptOutOf, ONLINE_NO_PACK } from './injured-band';
import { followPack, packOfAnother, type PackCoach } from './pack-coach';
import { isAcademyManager } from './pairing-server';
import { isRosterTrainee, waitsForAnswer } from './roster-trainee';
import { coachIdsByTrainee, coachesTrainee, type LegacyCoachRow } from './trainee-coaches';

/**
 * Packs of the academy that the staff open themselves (switch `academy_open_packs`, docs/native-contracts/academy-packs.md).
 *
 * An opened pack is a row of `academy_bands`, beside the six goal levels, so a trainee is in one of them at a time and everything that reads
 * a trainee's level (the week for one level, the feed filter, the lists) reads an opened pack too. Never a row of `groups`: the club's week
 * goes by exactly three packs there, and a trainee with a `group_id` is sent the club's week.
 */
type Db = ReturnType<typeof createServerClient>;

export const PACK_NAME_MAX = 40;
export const PACK_PURPOSE_MAX = 120;
/** People in one request, as the members' bulk route. */
export const PACK_PEOPLE_MAX = 100;
const FIRST_NUMBER = 10;

export const openPacksOn = (db: Db, callerId: string | null | undefined): Promise<boolean> =>
  isFeatureEnabled('academy_open_packs', callerId, db).catch(() => false);

/** Who opens a pack: whoever runs the academy, and every coach. Not while viewing as somebody. */
export const mayOpenPack = (c: VerifiedCaller): boolean =>
  !c.viewingAsBy && !!c.athleteId && (isAcademyManager(c) || hasRole(c, 'academy_coach') || hasRole(c, 'coach'));

export interface PackRow { id: string; band_number: number; name: string; goal?: string | null; pace_profile?: unknown; active?: boolean | null }

const profileOf = (raw: unknown): Record<string, unknown> =>
  (raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {});

/** Its name, what it is for, and closing it: whoever runs the academy, for every pack and level (the owner's packs A1 to A6 took the place of levels
 * 5 to 9, 2.1.2027), and the coach who opened it. */
export const mayEditPack = (c: VerifiedCaller, row: PackRow): boolean =>
  mayOpenPack(c) && (isAcademyManager(c) || (isOpenedPack(row.band_number) && profileOf(row.pace_profile).openedBy === c.athleteId));

/** One line with no breaks. undefined = not a line of 1 to `max` characters. */
export function packLine(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const line = v.replace(/\s+/g, ' ').trim();
  return line && line.length <= max ? line : undefined;
}

export type PackFailure = { status: number; code: string; error: string; more?: object };
export const packFailure = (status: number, code: string, error: string, more?: object): PackFailure => ({ status, code, error, ...(more ? { more } : {}) });
export const isFailure = (x: object): x is PackFailure => 'code' in x && 'status' in x;

const PACK = 'id, band_number, name, goal, pace_profile, active';

export async function readPack(db: Db, id: string): Promise<PackRow | null> {
  const { data, error } = await db.from('academy_bands').select(PACK).eq('id', id).maybeSingle();
  if (error) throw error;
  return data as unknown as PackRow | null;
}

const key = (name: string) => levelName(name).replace(/\s+/g, ' ').trim().toLowerCase();

/** What the six levels say, name and line: whoever runs the academy alone. A level is found by its number everywhere, so its name is free. */
export const mayRenameLevel = (c: VerifiedCaller, row: Pick<PackRow, 'band_number'>): boolean =>
  mayOpenPack(c) && isAcademyManager(c) && !isOpenedPack(row.band_number);

/** An open pack or level that people would read as the same one. */
const nameTaken = (rows: PackRow[], name: string, except?: PackRow): boolean =>
  // "דבוקה 2" and "רמה 5" are read as a club pack and as one of the six levels, whatever is in them.
  // A level may take its own number back.
  (/^(דבוקה|רמה)\s*\d{1,2}$/.test(name) && !(except && !isOpenedPack(except.band_number) && key(name) === `רמה ${except.band_number}`)) || rows.some((r) => r.active !== false && r.id !== except?.id && key(r.name) === key(name));

/**
 * A new pack, empty. `likeId` = the level whose paces it starts with: a pack with no paces of its own sends nothing to a trainee who has no
 * test yet. The number is the next free one from 10 on; two that open at once meet the unique index, and the second takes the next.
 */
export async function openPack(db: Db, by: string, input: { name: string; purpose: string | null; likeId: string | null; injured?: boolean; coachId?: string | null }): Promise<PackRow | PackFailure> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await db.from('academy_bands').select(PACK);
    if (error) throw error;
    const rows = (data ?? []) as unknown as PackRow[];
    if (nameTaken(rows, input.name)) return packFailure(409, 'name_taken', 'There is a pack with this name');
    const like = input.likeId ? rows.find((r) => r.id === input.likeId && r.active !== false) : null;
    if (input.likeId && !like) return packFailure(400, 'no_such_level', 'No such level to take the paces from');
    const from = profileOf(like?.pace_profile);
    const paces = Object.fromEntries(['offsetSeconds', 'level', 'thresholdPaceSec'].filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));
    const number = Math.max(FIRST_NUMBER - 1, ...rows.map((r) => r.band_number)) + 1;
    const made = await db.from('academy_bands').insert({
      band_number: number, name: input.name, goal: input.purpose, sort_order: number * 10, active: true,
      pace_profile: { ...paces, ...(input.coachId ? { coachId: input.coachId } : {}), openedBy: by, openedAt: new Date().toISOString(),
        ...(input.injured || isInjuredBand({ name: input.name }) ? { kind: INJURED_KIND } : {}) },
    }).select(PACK).single();
    if (!made.error) return made.data as unknown as PackRow;
    if ((made.error as { code?: string }).code !== '23505') throw made.error;
  }
  return packFailure(409, 'busy', 'Another pack was opened at the same moment');
}

/** `purpose` is what the trainees read under the name. The manager's older line (`description`) would hide it, so it goes. */
export async function editPack(db: Db, row: PackRow, change: { name?: string; purpose?: string | null }): Promise<PackRow | PackFailure> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (change.name !== undefined && change.name !== row.name) {
    const { data, error } = await db.from('academy_bands').select(PACK);
    if (error) throw error;
    if (nameTaken((data ?? []) as unknown as PackRow[], change.name, row)) return packFailure(409, 'name_taken', 'There is a pack with this name');
    patch.name = change.name;
  }
  if (change.purpose !== undefined) {
    const { description: _was, ...rest } = profileOf(row.pace_profile);
    patch.goal = change.purpose;
    patch.pace_profile = rest;
  }
  const { data, error } = await db.from('academy_bands').update(patch).eq('id', row.id).eq('active', true).select(PACK).maybeSingle();
  if (error) throw error;
  return (data as unknown as PackRow | null) ?? packFailure(404, 'no_such_pack', 'No such pack');
}

const peopleIn = async (db: Db, id: string): Promise<number> => {
  const { data, error } = await db.from('athletes').select('id, is_academy, approved, status, onboarding_status').eq('coach_id', COACH_ID).eq('academy_band_id', id);
  if (error) throw error;
  return ((data ?? []) as Array<Parameters<typeof isRosterTrainee>[0]>).filter((p) => isRosterTrainee(p) || waitsForAnswer(p)).length;
};

/** Only an empty pack closes: nobody loses their pack, and their paces with it, by somebody else's press. */
export async function closePack(db: Db, row: PackRow): Promise<{ closed: true } | PackFailure> {
  const full = (people: number) => packFailure(409, 'pack_not_empty', 'There are people in it', { people });
  const before = await peopleIn(db, row.id);
  if (before) return full(before);
  const { error } = await db.from('academy_bands').update({ active: false, updated_at: new Date().toISOString() }).eq('id', row.id);
  if (error) throw error;
  // Somebody was added between the two: it stays open.
  const after = await peopleIn(db, row.id);
  if (!after) return { closed: true };
  const back = await db.from('academy_bands').update({ active: true }).eq('id', row.id);
  if (back.error) throw back.error;
  return full(after);
}

export interface PackAsk { athleteId: string; from: string | null }
type PackRefusal = 'not_yours' | 'pack_not_yours' | 'not_in_academy' | 'changed' | 'not_saved' | typeof ONLINE_NO_PACK;
export type PackAdded = { athleteId: string; ok: true; /** Theirs now, with the pack (pack-coach). */ coach?: PackCoach } | { athleteId: string; ok: false; code: PackRefusal };

/**
 * People into a pack. Each: only somebody this caller may coach (their own trainee, or anybody for whoever runs the academy), only while they
 * are still where the coach was shown (`from`), and one refusal does not stop the others. Nobody is told: a level move from this page tells nobody either.
 */
export async function addToPack(db: Db, caller: VerifiedCaller, packId: string, asks: PackAsk[]): Promise<PackAdded[]> {
  const ids = asks.map((a) => a.athleteId);
  const { data, error } = await db.from('athletes').select('id, is_academy, approved, status, onboarding_status, academy_coach_id, academy_band_id').eq('coach_id', COACH_ID).in('id', ids);
  if (error) throw error;
  type Person = Parameters<typeof isRosterTrainee>[0] & { id: string; academy_coach_id: string | null; academy_band_id: string | null };
  const people = new Map(((data ?? []) as unknown as Person[]).map((p) => [p.id, p]));
  const manager = isAcademyManager(caller);
  const coaches = manager ? null : await coachIdsByTrainee(db, undefined, [...people.values()] as unknown as LegacyCoachRow[], { orThrow: true });
  const kept = await keptOutOf(db, packId, [...people.keys()]);
  const another = await packOfAnother(db, caller, packId);
  const one = async ({ athleteId, from }: PackAsk): Promise<PackAdded> => {
    const no = (code: PackRefusal): PackAdded => ({ athleteId, ok: false, code });
    const p = people.get(athleteId);
    // To a coach, somebody who is not theirs and somebody who is not there read the same.
    if (coaches && (!p || !coachesTrainee(coaches, athleteId, caller.athleteId))) return no('not_yours');
    // Whoever still waits for an answer may be placed ahead by whoever runs the academy. It lets nobody in.
    if (!p || !(isRosterTrainee(p) || (manager && waitsForAnswer(p)))) return no('not_in_academy');
    if (p.academy_band_id === packId) return { athleteId, ok: true };
    if (another) return no('pack_not_yours');
    if (kept.has(athleteId)) return no(ONLINE_NO_PACK);
    if ((p.academy_band_id ?? null) !== from) return no('changed');
    const write = db.from('athletes').update({ academy_band_id: packId }).eq('id', athleteId).eq('coach_id', COACH_ID).eq('is_academy', true);
    const saved = await (from === null ? write.is('academy_band_id', null) : write.eq('academy_band_id', from)).select('id');
    if (saved.error) return no('not_saved');
    return saved.data?.length ? { athleteId, ok: true } : no('changed');
  };
  const out: PackAdded[] = [];
  for (let i = 0; i < asks.length; i += 10) out.push(...await Promise.all(asks.slice(i, i + 10).map(one)));
  const went = asks.filter((a) => a.from !== packId && out.some((o) => o.ok && o.athleteId === a.athleteId)).map((a) => ({ id: a.athleteId }));
  const coach = await followPack(db, caller, packId, went);
  return out.map((o) => (o.ok && coach.has(o.athleteId) ? { ...o, coach: coach.get(o.athleteId) } : o));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** `people: [{ athleteId, from }]`, each once. null = not that shape. Absent = nobody. */
export function packAsks(raw: unknown): PackAsk[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > PACK_PEOPLE_MAX) return null;
  const out = new Map<string, PackAsk>();
  for (const r of raw as Array<{ athleteId?: unknown; from?: unknown } | null>) {
    if (!r || !isId(r.athleteId) || !(r.from === null || isId(r.from))) return null;
    out.set(r.athleteId, { athleteId: r.athleteId, from: r.from });
  }
  return [...out.values()];
}

export const packOut = (row: PackRow) => ({ id: row.id, bandNumber: row.band_number, name: row.name, purpose: row.goal ?? null });

/** The table of migration 077 is not there. */
export const noPackTable = (err: unknown): boolean => isMissingTable(err as never);
