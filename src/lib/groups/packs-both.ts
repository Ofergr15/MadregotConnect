import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { bandMeaning, toBand } from '@/lib/academy/bands';
import { isInjuredBand, onlineOf } from '@/lib/academy/injured-band';
import { archivedApplicants } from '@/lib/academy/manage-server';
import { mayEditPack, mayOpenPack, mayRenameLevel, openPacksOn } from '@/lib/academy/open-packs';
import { academyCoaches, packCoachId } from '@/lib/academy/pack-coach';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { isRosterTrainee, waitsForAnswer } from '@/lib/academy/roster-trainee';
import { surelyNotU21 } from '@/lib/academy/surely-adult';
import { coachIdsByTrainee, coachesOf, coachesTrainee, type LegacyCoachRow } from '@/lib/academy/trainee-coaches';
import { settled } from '@/lib/athletes/away';
import { awayById, readAway } from '@/lib/athletes/away-server';
import { injuryList } from '@/lib/athletes/injury-list';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { groupDisplayName, israelToday } from '@/lib/utils';
import { clubPacks, isMember, packManageRight, surelyAdults, type PackManageRight } from './pack-manage-right';
import { goalKey, readStaffGoals, type StaffGoal } from './staff-goals';

/**
 * Item 160: packs 1-3 and the academy's levels in one answer. Who may do what is asked of the rules that are there and of nobody else: packs by
 * `packManageRight` (./pack-manage-right), levels by `isAcademyManager` and the trainee's own coaches. The moves are the routes that were there.
 */
type Db = ReturnType<typeof createServerClient>;

export interface BothRow {
  id: string; name: string | null; status: string | null; approved: boolean | null; is_academy: boolean | null; group_id: string | null;
  academy_coach_id: string | null; academy_band_id: string | null; onboarding_status?: string | null;
}
type Unread = { unread: true };
/** Names alone. Whoever is not surely 21 is not in it and not counted, and nothing says so. */
type Injured = { people: Array<{ name: string }> } | Unread;
type Goals = Map<string, StaffGoal> | null;

/** The switch, for this caller. Not read = off. */
export const packsBothOn = (db: Db, callerId: string | null | undefined): Promise<boolean> =>
  isFeatureEnabled('packs_both', callerId, db).catch(() => false);

export const readBothRows = (db: Db): Promise<BothRow[]> => fetchAllRows<BothRow>((from, to) => db.from('athletes')
  .select('id, name, status, approved, is_academy, group_id, academy_coach_id, academy_band_id, onboarding_status').eq('coach_id', COACH_ID)
  .order('name').order('id').range(from, to) as unknown as PromiseLike<{ data: BothRow[] | null; error: unknown }>);

const goalOf = (goals: Goals, kind: 'pack' | 'level', id: string) => {
  if (!goals) return {};
  const g = goals.get(goalKey(kind, id));
  return { goal: g?.goal ?? null, goalVersion: g?.version ?? 0 };
};

const byAge = async (db: Db, ids: string[]): Promise<Set<string>> => {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 40) for (const id of await surelyNotU21(db, ids.slice(i, i + 40))) out.add(id);
  return out;
};

const named = (rows: BothRow[], ids: Set<string>) => rows.filter((r) => ids.has(r.id)).map((r) => ({ name: r.name ?? '' }));

/** undefined = this caller is not told of it at all. */
async function clubInjured(db: Db, caller: VerifiedCaller, right: PackManageRight, members: BothRow[]): Promise<Injured | undefined> {
  // An admin and a club coach read who is injured in the coach's roster today. For whoever runs the academy it is a switch of its own, on top
  // of the right to see these packs with names.
  if (right !== 'all' && (right !== 'academy_and_packs' || !(await isFeatureEnabled('academy_sees_club_injured', caller.athleteId, db).catch(() => false)))) return undefined;
  try {
    const today = israelToday();
    const away = await readAway(db, members.map((p) => p.id));
    if (!away) return { unread: true };
    const out = away.filter((r) => settled(r as never, today).availability === 'injured').map((r) => r.id);
    return { people: named(members, await byAge(db, out)) };
  } catch (err) {
    console.error('[packs-both] injured not read:', errorCode(err));
    return { unread: true };
  }
}

/** The club's packs, 1 to 4. null = this caller has nothing to do with them. */
export async function clubPart(db: Db, caller: VerifiedCaller, rows: BothRow[], goals: Goals) {
  const right = await packManageRight(db, caller);
  const manager = isAcademyManager(caller) && !caller.viewingAsBy;
  if (right !== 'all' && !manager) return null;
  const names = right === 'all' || right === 'academy_and_packs';
  const [packs, tests] = await Promise.all([clubPacks(db), testAccountIds(db, { orThrow: true })]);
  const members = rows.filter((p) => isMember(p) && !tests.has(p.id));
  const adults = right === 'all' ? null : names ? await surelyAdults(db, members.filter((p) => p.is_academy !== true).map((p) => p.id)) : new Set<string>();
  const shown = (p: BothRow) => names && (!adults || p.is_academy === true || adults.has(p.id));
  const inPack = (id: string | null) => {
    const all = members.filter((p) => p.group_id === id);
    if (!names) return { count: all.length };
    const people = all.filter(shown).map((p) => ({ id: p.id, name: p.name ?? '', isAcademy: p.is_academy === true }));
    return { count: all.length, people, notShown: all.length - people.length };
  };
  const ids = new Set(packs.map((g) => g.id));
  // Somebody of a group that is none of the club's packs is in no row here, so not in the total either.
  const here = members.filter((p) => p.group_id === null || ids.has(p.group_id));
  const injured = await clubInjured(db, caller, right, here);
  return {
    names,
    total: here.length,
    packs: packs.map((g) => ({
      id: g.id, n: g.n, name: g.name ?? '', marathonGoal: String(g.pace_profile?.marathonGoal ?? '').trim() || null,
      ...(names ? goalOf(goals, 'pack', g.id) : {}), ...inPack(g.id),
    })),
    // Numbers alone: as the packs screen of today, which does not count them for this caller.
    ...(names ? { noPack: inPack(null) } : {}),
    ...(injured ? { injured } : {}),
    // Out of every pack, and somebody who is in none into one: an admin and a club coach (OUT_AND_IN in ./pack-manage-right).
    may: { move: names, outAndIn: right === 'all', goal: names },
  };
}

const BAND = 'id, band_number, name, goal, pace_profile, active';
interface BandRow { id: string; band_number: number; name: string; goal?: string | null; pace_profile?: unknown; active?: boolean | null }

/**
 * The academy's levels with everybody in them, for whoever runs the academy and for its coaches: the coaches check where each person is before a
 * week goes out (the owner, 2.1.2027). Names, pack, track and coach alone; `mine` = a coach's own trainee, and they still move and hear of an
 * injury only for those. null = no part in the academy.
 */
export async function academyPart(db: Db, caller: VerifiedCaller, rows: BothRow[], goals: Goals) {
  const manager = isAcademyManager(caller);
  const trainees = rows.filter(isRosterTrainee);
  // Whoever still waits for an answer, beside them: staff place them ahead of the acceptance. To a coach only once they have a pack.
  const waiting = await placedAhead(db, rows, manager);
  const all = [...trainees, ...waiting].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'he'));
  const waits = new Set(waiting.map((p) => p.id));
  const coaches = await coachIdsByTrainee(db, undefined, all as LegacyCoachRow[], { orThrow: true });
  const mine = manager ? trainees : trainees.filter((p) => coachesTrainee(coaches, p.id, caller.athleteId));
  const own = new Set(mine.map((p) => p.id));
  if (!manager && !mine.length && !hasRole(caller, 'academy_coach')) return null;
  const { data, error } = await db.from('academy_bands').select(BAND);
  if (error) throw error;
  const bands = ((data ?? []) as unknown as BandRow[]).sort((a, b) => a.band_number - b.band_number);
  const byId = new Map(bands.map((b) => [b.id, b]));
  const ids = all.map((p) => p.id);
  // Who coaches what. Set by whoever runs the academy alone (PUT /api/academy/packs/:id/coach): `may.coach`.
  const tells = !caller.viewingAsBy && await openPacksOn(db, caller.athleteId);
  const sets = tells && manager;
  const staff = tells ? await academyCoaches(db) : null;
  const ownOf = (b: BandRow) => { const id = packCoachId(b); return staff?.some((c) => c.id === id) ? id : null; };
  const [testRows, groupRows, injured, opens, online] = await Promise.all([
    ids.length ? db.from('academy_tests').select('athlete_id, status').in('athlete_id', ids) : { data: [], error: null },
    db.from('groups').select('id, name').eq('coach_id', COACH_ID),
    academyInjured(db, caller, mine, coaches),
    mayOpenPack(caller) ? openPacksOn(db, caller.athleteId) : false,
    // Who the pack of the injured does not take. Not read: the route of the move says it.
    onlineOf(db, ids).catch((err: unknown) => { console.error('[packs-both] tracks not read:', errorCode(err)); return new Set<string>(); }),
  ]);
  const tested = testRows.error ? null : new Set(((testRows.data ?? []) as Array<{ athlete_id: string; status?: string | null }>)
    .filter((r) => (r.status ?? 'approved') === 'approved').map((r) => r.athlete_id));
  const groupName = new Map(((groupRows.data ?? []) as Array<{ id: string; name: string | null }>).map((g) => [g.id, g.name ? groupDisplayName(g.name) : null]));
  const small = (b: BandRow) => ({ id: b.id, bandNumber: b.band_number, name: b.name, ...(isInjuredBand(b) ? { injured: true } : {}) });
  return {
    scope: 'academy' as const,
    bands: bands.filter((b) => b.active !== false).map((b) => ({ ...small(b), meaning: bandMeaning(toBand(b)), ...goalOf(goals, 'level', b.id),
      ...(opens && mayEditPack(caller, b) ? { mayEdit: true } : {}),
      // Beside mayEdit since 2.1.2027: an installed build that knows only this one still renames a level.
      ...(opens && mayRenameLevel(caller, b) ? { mayRename: true } : {}),
      ...(staff ? { coachId: ownOf(b) } : {}),
    })),
    members: all.map((p) => {
      const b = p.academy_band_id ? byId.get(p.academy_band_id) : undefined;
      const open = !!b && b.active !== false;
      return {
        athleteId: p.id, name: waits.has(p.id) ? `${p.name ?? ''} ${WAITS_HE}` : p.name ?? '', status: p.status, ...(waits.has(p.id) ? { waiting: true } : {}), ...(manager ? {} : { mine: own.has(p.id) }),
        band: open ? small(b) : null,
        // A level that was closed while they were in it. No number and no name = its row is not there.
        ...(p.academy_band_id && !open ? { inactiveBand: b ? small(b) : { id: p.academy_band_id, bandNumber: null, name: '' } } : {}),
        groupId: p.group_id, groupName: p.group_id ? groupName.get(p.group_id) ?? null : null,
        ...(online.has(p.id) ? { academyTrack: 'online' } : {}),
        ...(staff ? { coachIds: coachesOf(coaches, p.id) } : {}),
        ...(tested ? { hasTest: tested.has(p.id) } : {}),
      };
    }),
    ...(staff ? { coaches: staff } : {}),
    ...(injured ? { injured } : {}),
    may: { move: !caller.viewingAsBy, goal: manager && !caller.viewingAsBy, ...(opens ? { open: true } : {}), ...(sets ? { coach: true } : {}) },
  };
}

/** Beside the name, so a build that does not know `waiting` says it too. */
const WAITS_HE = '(מחכה לאישור)';

/** Applicants nobody answered, without the ones whose card is in the archive. Not read: none, and the trainees stand. */
async function placedAhead(db: Db, rows: BothRow[], manager: boolean): Promise<BothRow[]> {
  const waiting = rows.filter((p) => waitsForAnswer(p) && (manager || p.academy_band_id));
  if (!waiting.length) return [];
  try {
    const [archived, tests] = await Promise.all([archivedApplicants(db), testAccountIds(db, { orThrow: true })]);
    return waiting.filter((p) => !archived.has(p.id) && !tests.has(p.id));
  } catch (err) {
    console.error('[packs-both] applicants not read:', errorCode(err));
    return [];
  }
}

/** By the rule of the academy's own list (lib/athletes/injury-list), and of those only the surely 21. */
async function academyInjured(db: Db, caller: VerifiedCaller, mine: BothRow[], coaches: Map<string, string[]>): Promise<Injured | undefined> {
  try {
    const rows = await readAway(db, mine.map((p) => p.id));
    if (!rows) return { unread: true };
    const away = await awayById(db, rows, israelToday(), caller.athleteId, () => true);
    const list = await injuryList(db, caller, mine.map((p) => ({ id: p.id, coachIds: coachesOf(coaches, p.id) })), rows, away);
    if (!list) return undefined;
    if (list.unread) return { unread: true };
    const out = mine.map((p) => p.id).filter((id) => list.of.get(id)?.injuryListed && away.get(id)?.availability === 'injured');
    return { people: named(mine, await byAge(db, out)) };
  } catch (err) {
    console.error('[packs-both] injured trainees not read:', errorCode(err));
    return { unread: true };
  }
}

/** The goals, and what to say of them: 'none' = there is no table yet, so the app shows no goal row. */
export async function goalsPart(db: Db): Promise<{ goals: Goals; state: 'ready' | 'none' | 'unread' }> {
  try {
    const goals = await readStaffGoals(db);
    return { goals, state: goals ? 'ready' : 'none' };
  } catch (err) {
    console.error('[packs-both] goals not read:', errorCode(err));
    return { goals: null, state: 'unread' };
  }
}
