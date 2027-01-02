/**
 * `packs.manage`: who may manage the club's packs and who is in them. The one right that the older writes ask while the club's switch
 * `pack_manage_right` is on: /api/groups, PUT and POST /api/athletes, POST /api/athletes/update-group. Off = those routes ask `isStaff`, as before.
 *
 *   'all'                an admin or a club coach: every pack, every person, new and deleted packs
 *   'academy'            an academy manager or an academy coach: the pack and the status of academy people. Never a pack itself
 *   'academy_and_packs'  an academy manager while `academy_manages_club_packs` is on for them (item 168: on by default, and it works also while
 *                        `pack_manage_right` is off): also moves club people from one of packs 1-3 to another. Not out of every pack and not
 *                        somebody who is in none (OUT_AND_IN below). Not an admin or a super user, nobody under 21, nor a club person who is
 *                        not surely 21 (lib/academy/surely-adult.ts). The goal line of those packs only while `pack_manage_right` is on: there is no table yet that says who changed it
 *   'none'               everybody else; and nobody while viewing as someone
 *
 * What a person may do for themselves is not asked here. POST /api/admin/pack-move and the requests to move keep their own right
 * (./pack-move-right), and `refuseClubPerson` below adds to it.
 */
import { isAdminCaller } from '@/lib/auth/require-admin';
import { addressCarriesPowers } from '@/lib/auth/invite-token';
import { hasRole, heldRoles } from '@/lib/auth/roles';
import { surelyNotU21 } from '@/lib/academy/surely-adult';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { CLUB_SCOPE_ID, resolveClubScope, resolveFeature, type EnablementRow } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE, athleteFacts, readEnablementRows } from '@/lib/features/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { resolveGroup } from '@/lib/utils';
import { fourthPackId } from '@/lib/plans/pace-group';
import { packLaneOf, type PackRow } from './pack-lane';

type Db = ReturnType<typeof createServerClient>;
export type PackManageRight = 'all' | 'academy' | 'academy_and_packs' | 'none';
export interface ManageCaller { athleteId?: string | null; isSuperUser?: boolean; role?: string | null; roles?: string[] | null; viewingAsBy?: string | null; canApprove?: boolean; email?: string | null }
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

/**
 * Is this an academy manager whom `academy_manages_club_packs` lets into packs 1-3? null = the switch was not read. On by default, so "not read"
 * must be told from "no row": whoever opens something by it takes null for no.
 */
export async function managesClubPacks(db: Db, c: ManageCaller): Promise<boolean | null> {
  if (c.viewingAsBy || !c.athleteId || managesAll(c) || !hasRole(c, 'academy_manager')) return false;
  let unread = false;
  const [{ rows, failed }, facts] = await Promise.all([
    readEnablementRows(['academy_manages_club_packs'], db),
    athleteFacts(c.athleteId, db, () => { unread = true; }).catch(() => { unread = true; return null; }),
  ]);
  if (failed || unread) return null;
  return !!rows && !!facts && resolveFeature('academy_manages_club_packs', rows, facts).enabled;
}

/** The right itself, for when `pack_manage_right` is on. */
export async function packManageRight(db: Db, c: ManageCaller): Promise<PackManageRight> {
  if (c.viewingAsBy) return 'none';
  if (managesAll(c)) return 'all';
  if (await managesClubPacks(db, c)) return 'academy_and_packs';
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
  role: string | null; extra_roles?: unknown; is_super_user?: boolean | null; email: string | null;
}

async function readPerson(db: Db, id: string): Promise<Person | null> {
  const { data, error } = await db.from('athletes').select('id, status, approved, is_academy, onboarding_status, group_id, role, extra_roles, is_super_user, email')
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

/** The club's packs, 1 to 3 and the fourth, in their order. Any other group, the reviewer's own included, is not one of them. */
export async function clubPacks(db: Db): Promise<Array<PackRow & { n: 1 | 2 | 3 | 4 }>> {
  const [{ data, error }, testOnly] = await Promise.all([
    db.from('groups').select('id, name, pace_profile').eq('coach_id', COACH_ID).order('created_at', { ascending: true }),
    testOnlyGroupIds(db, { orThrow: true }),
  ]);
  if (error) throw error;
  const groups = (data ?? []) as PackRow[];
  const fourth = fourthPackId(groups.map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null, testOnly: testOnly.has(g.id) })));
  return groups.filter((g) => !testOnly.has(g.id)).flatMap((g) => {
    const named = resolveGroup(g.name).index;
    const n = g.id === fourth ? 4 : named >= 0 ? named + 1 : packLaneOf(groups, testOnly, g.id)?.lane;
    return n ? [{ ...g, n: n as 1 | 2 | 3 | 4 }] : [];
  }).sort((a, b) => a.n - b.n);
}

/** An admin or a super user, by the row or by the address: never the academy's to move. */
const runsTheClub = async (db: Db, p: Person): Promise<boolean> =>
  p.is_super_user === true || heldRoles(p.role, p.extra_roles).includes('admin') || addressCarriesPowers(db, p.email);

/** The owner's answer (item 168) is a move between packs 1-3. Out of every pack, and somebody who is in none into one, wait for their own answer. */
const OUT_AND_IN: boolean = false;
const BETWEEN_PACKS = () => no('Only a move from one of packs 1-3 to another: not out of every pack, and not somebody who is in none', 'between_packs_only');

/** `cancels` = a change that waits for Saturday is taken back, and they stay in the pack they are in. */
const refuseClubMove = async (db: Db, p: Person, toGroupId: string | null, cancels = false): Promise<Refusal> => {
  // First, and by the pack alone: it says nothing about the person.
  if (!OUT_AND_IN && (p.group_id === null || (toGroupId === null && !cancels))) return BETWEEN_PACKS();
  return await clubPersonMoves(db, p, toGroupId) ? null : NOT_ALLOWED();
};

const clubPersonMoves = async (db: Db, p: Person, toGroupId: string | null): Promise<boolean> => {
  if (!isMember(p) || await runsTheClub(db, p) || !(await surelyAdults(db, [p.id])).has(p.id)) return false;
  const ids = new Set((await clubPacks(db)).map((g) => g.id));
  return (p.group_id === null || ids.has(p.group_id)) && (toGroupId === null || ids.has(toGroupId));
};

/**
 * May this academy manager move this club person between the club's packs? null = yes. For the two routes that have a right of
 * their own (POST /api/admin/pack-move, approving a request to move), which ask it only where they would refuse, in their own words: `otherwise`.
 */
export async function refuseClubPerson(db: Db, c: ManageCaller, athleteId: string, toGroupId: string | null, otherwise: string): Promise<Refusal> {
  // Not read = a refusal.
  const p = await managesClubPacks(db, c) ? await readPerson(db, athleteId) : null;
  const refused = p ? await refuseClubMove(db, p, toGroupId) : NOT_ALLOWED();
  return refused?.body.code === 'packs_manage_required' ? no(otherwise, 'not_in_academy') : refused;
}

interface PersonAsk { toGroupId?: string | null; cancels?: boolean; status?: boolean; academy?: boolean }
/** `from` = the pack a `clubPack` change was allowed from: it is written only while they are still in it. */
type PersonAnswer = { refused: Refusal; clubPack: false } | { refused: null; clubPack: true; from: string | null };
const refuse = (refused: Refusal): PersonAnswer => ({ refused, clubPack: false });
const clubPackAnswer = (refused: Refusal, p: Person): PersonAnswer => (refused ? refuse(refused) : { refused: null, clubPack: true, from: p.group_id });

/**
 * A write on somebody's row by the staff. `toGroupId` undefined = the pack is not touched, null = out of their pack (with
 * `cancels`: a change that waits for Saturday is taken back); `status` = active, paused, removed; `academy` = in or out of the academy. Asked after the route's own staff gate.
 *
 * `clubPack` = allowed only by `academy_manages_club_packs`: the pack is all that may change, it is written with its audit row
 * (writePackMove `audited`), and the answer carries no address.
 *
 * While `pack_manage_right` is off the staff's older writes are open as they were, with one exception: what an academy manager does to a CLUB
 * person's pack while `academy_manages_club_packs` is on follows that switch's rules here too, or it would be a way around them.
 */
export async function personEdit(
  db: Db, c: ManageCaller, athleteId: string, ask: PersonAsk,
): Promise<PersonAnswer> {
  // Somebody's own pack is their own business, as for every member.
  const pack = ask.toGroupId !== undefined && c.athleteId !== athleteId;
  if ((!pack && !ask.status && !ask.academy) || managesAll(c)) return refuse(null);
  if (!(await packManageOn(db))) return pack ? clubPackEdit(db, c, athleteId, ask) : refuse(null);
  const right = await packManageRight(db, c);
  if (right === 'none') return refuse(NOT_ALLOWED());
  const p = await readPerson(db, athleteId);
  if (!p) return refuse(no('Athlete not in this club', 'not_found'));
  if (isAcademyPerson(p)) return refuse(null);
  if (ask.status || (pack && right !== 'academy_and_packs')) return refuse(NOT_ACADEMY());
  // Else: first into the academy, and then everything the academy may do to its own.
  if (ask.academy) return refuse(NOT_ALLOWED());
  const refused = await refuseClubMove(db, p, ask.toGroupId ?? null, ask.cancels);
  return clubPackAnswer(refused, p);
}

async function clubPackEdit(
  db: Db, c: ManageCaller, athleteId: string, ask: PersonAsk,
): Promise<PersonAnswer> {
  const on = await managesClubPacks(db, c);
  if (on === null) throw new Error('academy_manages_club_packs was not read');
  const p = on ? await readPerson(db, athleteId) : null;
  // Off, nobody by that id (the write says so), or somebody of the academy: as before.
  if (!p || isAcademyPerson(p)) return refuse(null);
  // The pack of somebody who waits is chosen while they are let in: that is the approver's own right, not this one.
  if (p.approved === false && c.canApprove) return refuse(null);
  const refused = ask.status || ask.academy ? NOT_ALLOWED() : await refuseClubMove(db, p, ask.toGroupId ?? null, ask.cancels);
  return clubPackAnswer(refused, p);
}

/** The goal line of a pack: one line, as an academy pack's (PATCH /api/academy/bands). */
export const GOAL_LINE_MAX = 120;
export const goalLine = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, GOAL_LINE_MAX) : null);
/** The one stored on `groups.pace_profile`. */
export const storedGoalLine = (profile: unknown): string | null =>
  goalLine(profile && typeof profile === 'object' ? (profile as { description?: unknown }).description : null);
