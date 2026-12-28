/**
 * `packs.manage`: who may manage the club's packs and who is in them. The one right that the older writes ask while the club's switch
 * `pack_manage_right` is on: /api/groups, PUT and POST /api/athletes, POST /api/athletes/update-group. Off = those routes ask `isStaff`, as before.
 *
 *   'all'                an admin or a club coach: every pack, every person, new and deleted packs
 *   'academy'            an academy manager or an academy coach: the pack and the status of academy people. Never a pack itself
 *   'academy_and_packs'  an academy manager while `academy_manages_club_packs` is on for them too: also moves, adds and takes out club people in
 *                        packs 1-3, and writes those packs' goal line. Not a new or deleted pack, its name, its paces or its marathon goal, and
 *                        nobody under 21, nor a club person who is not surely 21 (lib/academy/surely-adult.ts)
 *   'none'               everybody else; and nobody while viewing as someone
 *
 * What a person may do for themselves is not asked here. POST /api/admin/pack-move and the requests to move keep their own right
 * (./pack-move-right), and `mayManageClubPerson` below adds to it.
 */
import { isAdminCaller } from '@/lib/auth/require-admin';
import { hasRole } from '@/lib/auth/roles';
import { surelyNotU21 } from '@/lib/academy/surely-adult';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { CLUB_SCOPE_ID, resolveClubScope, type EnablementRow } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE, isFeatureEnabled } from '@/lib/features/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { resolveGroup } from '@/lib/utils';
import { packLaneOf, type PackRow } from './pack-lane';

type Db = ReturnType<typeof createServerClient>;
export type PackManageRight = 'all' | 'academy' | 'academy_and_packs' | 'none';
export interface ManageCaller { athleteId?: string | null; isSuperUser?: boolean; role?: string | null; roles?: string[] | null; viewingAsBy?: string | null }
/** null = go on. */
export type Refusal = { status: number; body: { error: string; code: string } } | null;

/** One rule for the club: only the club's row counts. Not read is not "off": it throws, and the write does not happen. */
export async function packManageOn(db: Db): Promise<boolean> {
  // Read here and not with readClubEnablementRows, which keeps the database's reason to itself: the route logs its code.
  const { data, error } = await db.from(ENABLEMENTS_TABLE).select('feature, scope_type, scope_id, enabled')
    .in('feature', ['pack_manage_right']).eq('scope_type', 'club').eq('scope_id', CLUB_SCOPE_ID);
  if (error && !isMissingTable(error)) throw error;
  return resolveClubScope('pack_manage_right', (error ? [] : data ?? []) as EnablementRow[]);
}

const managesAll = (c: ManageCaller): boolean => isAdminCaller(c) || hasRole(c, 'coach');

/** The right itself, for when `pack_manage_right` is on. */
export async function packManageRight(db: Db, c: ManageCaller): Promise<PackManageRight> {
  if (c.viewingAsBy) return 'none';
  if (managesAll(c)) return 'all';
  if (hasRole(c, 'academy_manager') && await isFeatureEnabled('academy_manages_club_packs', c.athleteId, db)) return 'academy_and_packs';
  return hasRole(c, 'academy_manager') || hasRole(c, 'academy_coach') ? 'academy' : 'none';
}

const no = (error: string, code: string): Refusal => ({ status: 403, body: { error, code } });
const NOT_ALLOWED = () => no('Managing the club\'s packs takes an admin or a club coach', 'packs_manage_required');
const NOT_ACADEMY = () => no('Only people in the academy', 'not_in_academy');

/** A pack made or deleted, or a new person of the club: 'all' alone. For 'all' nothing is read. */
export async function refuseClubOnly(db: Db, c: ManageCaller): Promise<Refusal> {
  return managesAll(c) || !(await packManageOn(db)) ? null : NOT_ALLOWED();
}

/** A pack's own settings. `fields` = what the request changes; `description` is the goal line. */
export async function refusePackEdit(db: Db, c: ManageCaller, packId: string, fields: readonly string[]): Promise<Refusal> {
  if (managesAll(c) || !(await packManageOn(db))) return null;
  if (await packManageRight(db, c) !== 'academy_and_packs' || !fields.length || fields.some((f) => f !== 'description')) return NOT_ALLOWED();
  return (await clubPacks(db)).some((p) => p.id === packId) ? null : NOT_ALLOWED();
}

interface Person {
  id: string; status: string | null; approved: boolean | null; is_academy: boolean | null; onboarding_status: string | null; group_id: string | null;
}

async function readPerson(db: Db, id: string): Promise<Person | null> {
  const { data, error } = await db.from('athletes').select('id, status, approved, is_academy, onboarding_status, group_id')
    .eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw error;
  return data as unknown as Person | null;
}

/** In the academy, or asked to be (the form of an academy applicant): what the academy's own screens work on. */
const isAcademyPerson = (p: Person): boolean => p.is_academy === true || (p.approved === false && p.onboarding_status === 'academy_pending');

const PER_READ = 40; // ids go into the address of the read
/** Which club people an academy manager may see and move: the surely 21. Not known is not one of them; not read = nobody. */
export async function surelyAdults(db: Db, ids: string[]): Promise<Set<string>> {
  const adults = new Set<string>();
  try {
    for (let i = 0; i < ids.length; i += PER_READ) for (const id of await surelyNotU21(db, ids.slice(i, i + PER_READ))) adults.add(id);
    return adults;
  } catch (err) {
    console.warn('[packs.manage] ages not read:', errorCode(err));
    return new Set();
  }
}
/** Let in, and still here. */
export const isMember = (p: Pick<Person, 'approved' | 'status'>): boolean => p.approved !== false && !['removed', 'inactive', 'invited'].includes(p.status ?? '');

/** The club's packs 1-3, in their order. A group that is neither, the reviewer's own included, is not one of them. */
export async function clubPacks(db: Db): Promise<Array<PackRow & { n: 1 | 2 | 3 }>> {
  const [{ data, error }, testOnly] = await Promise.all([
    db.from('groups').select('id, name, pace_profile').eq('coach_id', COACH_ID).order('created_at', { ascending: true }),
    testOnlyGroupIds(db, { orThrow: true }),
  ]);
  if (error) throw error;
  const groups = (data ?? []) as PackRow[];
  return groups.filter((g) => !testOnly.has(g.id)).flatMap((g) => {
    const named = resolveGroup(g.name).index;
    const n = named >= 0 ? named + 1 : packLaneOf(groups, testOnly, g.id)?.lane;
    return n ? [{ ...g, n: n as 1 | 2 | 3 }] : [];
  }).sort((a, b) => a.n - b.n);
}

const clubPersonMoves = async (db: Db, p: Person, toGroupId: string | null): Promise<boolean> => {
  if (!isMember(p) || !(await surelyAdults(db, [p.id])).has(p.id)) return false;
  const ids = new Set((await clubPacks(db)).map((g) => g.id));
  return (p.group_id === null || ids.has(p.group_id)) && (toGroupId === null || ids.has(toGroupId));
};

/**
 * May this academy manager move this club person, from or to packs 1-3 or no pack? Both switches. For the two routes that have a right of
 * their own (POST /api/admin/pack-move, approving a request to move), which ask it only where they would refuse.
 */
export async function mayManageClubPerson(db: Db, c: ManageCaller, athleteId: string, toGroupId: string | null): Promise<boolean> {
  // Not read = as without the switch, which is a refusal.
  if (!hasRole(c, 'academy_manager') || !(await packManageOn(db).catch(() => false)) || await packManageRight(db, c) !== 'academy_and_packs') return false;
  const p = await readPerson(db, athleteId);
  return !!p && clubPersonMoves(db, p, toGroupId);
}

/**
 * A write on somebody's row by the staff. `toGroupId` undefined = the pack is not touched, null = out of their pack; `status` = active, paused,
 * removed; `academy` = in or out of the academy. Asked after the route's own staff gate.
 *
 * `clubPack` = allowed only by `academy_manages_club_packs`: the pack is all that may change, and the answer carries no address.
 */
export async function personEdit(
  db: Db, c: ManageCaller, athleteId: string, ask: { toGroupId?: string | null; status?: boolean; academy?: boolean },
): Promise<{ refused: Refusal; clubPack: boolean }> {
  const answer = (refused: Refusal, clubPack = false) => ({ refused, clubPack });
  // Somebody's own pack is their own business, as for every member.
  const pack = ask.toGroupId !== undefined && c.athleteId !== athleteId;
  if ((!pack && !ask.status && !ask.academy) || managesAll(c) || !(await packManageOn(db))) return answer(null);
  const right = await packManageRight(db, c);
  if (right === 'none') return answer(NOT_ALLOWED());
  const p = await readPerson(db, athleteId);
  if (!p) return answer(no('Athlete not in this club', 'not_found'));
  if (isAcademyPerson(p)) return answer(null);
  if (ask.status || (pack && right !== 'academy_and_packs')) return answer(NOT_ACADEMY());
  // Else: first into the academy, and then everything the academy may do to its own.
  if (ask.academy) return answer(NOT_ALLOWED());
  return await clubPersonMoves(db, p, ask.toGroupId ?? null) ? answer(null, true) : answer(NOT_ALLOWED());
}

/** The goal line of a pack: one line, as an academy pack's (PATCH /api/academy/bands). */
export const GOAL_LINE_MAX = 120;
export const goalLine = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, GOAL_LINE_MAX) : null);
/** The one stored on `groups.pace_profile`. */
export const storedGoalLine = (profile: unknown): string | null =>
  goalLine(profile && typeof profile === 'object' ? (profile as { description?: unknown }).description : null);
