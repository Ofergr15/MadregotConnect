import type { createServerClient } from '@/lib/supabase/server';
import { coachIdsByTrainee, coachesOf } from '@/lib/academy/trainee-coaches';
import { holdsAcademyCoachRole } from '@/lib/academy/coaches';
import { isRosterTrainee } from '@/lib/academy/report';
import { chosenTrack } from '@/lib/academy/online';
import { trackFromFormOn } from '@/lib/academy/track-rule';
import { isU21 } from '@/lib/academy/u21';
import { INQUIRIES_FEATURE } from '@/lib/admin/inquiries-access';
import { norm } from '@/lib/admin/leads';
import { isClosedRow } from '@/lib/auth/closed-row';
import { grantedRoles, heldRoles, type GrantableRole } from '@/lib/auth/roles';
import { clubManagersToChange } from '@/lib/club-numbers/access';
import { canApprove, COACH_ID, isSuperUser } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import type { FeatureKey } from '@/lib/features/flags';
import { featureKnown, featureOnForAnyone, readEnablementRows } from '@/lib/features/server';
import { leadsPack, PAIN_ANSWERS_FEATURE, painAnswersOpenSince } from '@/lib/feedback/pain-relations';
import { alertsByEveryRole, ROUTED_KINDS, routingMatrix, type RoutingMatrix } from '@/lib/notifications/routing';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { ageOn, U21_MAX_AGE } from '@/lib/u21/intake';
import { isMissingTable, selectKnownColumns } from '@/lib/supabase/schema-drift';
import { packIndex } from '@/lib/coach/packs-overview';
import { grantsToChange, levelsFor, type Grants } from './grants';

/**
 * ניהול ← הרשאות ← מפה (rows 20 and 23, drawing madregot-access-map-26-12): who sees what, and who is with whom. A read for
 * admins; it opens nothing, and it changes nothing.
 *
 * Each cell says what the ROUTES answer today, from the same rules they ask: `staffMaySeePain`, `leadsPack` (pain-relations), `isAcademyManager`,
 * `mayReadInquiries`, `publishGate`, `mayViewNumbers`, `canOrderForOthers`, `recipientsForKind`. A rule that changes there has to
 * change here too (accessMap.test.ts compares the ones that can be asked).
 *
 * A part that was not read is null: "not loaded", never "sees nothing". Under 21 (marked, by birth date, or by the form they
 * filled): in no list, no count and no name. Where somebody is left out, the answer says "not shown", without a reason. No
 * mail, phone, pain, break or run is in the answer.
 */

type Db = ReturnType<typeof createServerClient>;

export const ACCESS_MAP_FEATURE = 'native_mgmt_access_map' satisfies FeatureKey;

interface Row {
  id: string; name: string | null; email: string | null; role: string | null; extra_roles?: string[] | null;
  status?: string | null; approved?: boolean | null; group_id?: string | null;
  is_academy?: boolean | null; academy_coach_id?: string | null; academy_track?: string | null;
  birth_date?: string | null; is_youth?: boolean | null; is_test_account?: boolean | null;
  is_super_user?: boolean | null; is_approver?: boolean | null; is_story_editor?: boolean | null;
}
const COLUMNS = 'id, name, email, role, extra_roles, status, approved, group_id, is_academy, academy_coach_id, academy_track, birth_date, is_youth, is_test_account, is_super_user, is_approver, is_story_editor';

export type Scope = 'all' | 'none';
export interface MapPerson {
  id: string;
  name: string;
  /** Highest first; a super user has `admin`. Empty = no role, only something given to them. */
  roles: GrantableRole[];
  /** `some`: only the pack they lead. */
  runners: Scope | 'some' | null;
  /** `some`: every trainee's week and how it was run, as all staff; `own` adds the plan, the feedback reviews and the tests of theirs. */
  academy: Scope | 'own' | 'some' | null;
  /** `pack`: only the pain answers of the pack they lead (`pain_answers_to_leaders`), alone or beside what the role gives. */
  pain: Scope | 'academy' | 'club' | 'own' | 'club_own' | 'pack' | 'own_and_pack' | 'academy_and_pack' | null;
  inquiries: 'yes' | 'names' | 'none' | null;
  content: Scope | 'some' | null;
  numbers: boolean | null;
  podium: boolean | null;
  /** How many of the management alerts are sent to them. Their own mute is theirs, and is not counted off. */
  alerts: number | null;
}
export type MapTrack = 'packs' | 'online' | null;
export interface MapTrainee { id: string; name: string; track: MapTrack }
export interface AccessMap {
  people: MapPerson[];
  /** False = staff with no member's row were not read, so somebody may be missing from `people`. */
  complete: boolean;
  /** The personal list of 'פניות'. `addable`: who can be put on it. */
  inquiries: { list: Array<{ id: string; name: string; byRole: boolean }>; addable: string[] } | null;
  coaching: {
    coaches: Array<{ id: string; name: string; roles: GrantableRole[]; trainees: Array<MapTrainee & { also: string[] }> }>;
    noCoach: MapTrainee[];
    /** They have a coach, who is not shown here. */
    notShown: MapTrainee[];
    /** Trainees with more than one coach: counted at each of them. */
    shared: number;
  } | null;
  packs: { packs: Array<{ id: string; index: number; name: string; members: number; leaders: string[]; moreLeaders: boolean }>; noPack: number } | null;
}

const RANK: readonly GrantableRole[] = ['admin', 'academy_manager', 'coach', 'academy_coach'];
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'he');

/** One part of the map, on its own: its failure is null and leaves the others standing. */
async function part<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try { return await read(); } catch (err) { noteSwallowed(`access-map.${what}`, err); return null; }
}

interface Facts { row: Row; name: string; roles: GrantableRole[]; isSuper: boolean; isOwner: boolean; approver: boolean; staff: boolean; admin: boolean; manager: boolean; coaches: boolean | null; member: boolean }

/** What the role and the pairing give on a trainee, and on pain (staffMaySeePain over every runner). */
function academyScope(f: Facts): MapPerson['academy'] {
  if (f.admin || f.manager) return 'all';
  if (!f.staff) return 'none';
  if (holdsAcademyCoachRole(f.row)) return 'own';
  // Any staff member reads every trainee's week (GET /api/coach/roster); the rest is requireTraineeAccess.
  return f.coaches === null ? null : f.coaches ? 'own' : 'some';
}
function painScope(f: Facts, reads: boolean | null): MapPerson['pain'] {
  const byRole = rolePain(f);
  // The club's coaches read those runners already.
  if (byRole === 'all' || byRole === 'club' || byRole === 'club_own' || reads === false) return byRole;
  if (byRole === null || reads === null) return null;
  return byRole === 'none' ? 'pack' : `${byRole}_and_pack`;
}
function rolePain(f: Facts): 'all' | 'none' | 'academy' | 'club' | 'own' | 'club_own' | null {
  const club = f.roles.includes('coach'), own = academyScope(f) === 'own';
  if (f.admin || (f.manager && club)) return 'all';
  if (f.manager) return 'academy';
  if (f.staff && !own && f.coaches === null) return null;
  return club ? (own ? 'club_own' : 'club') : own ? 'own' : 'none';
}

/**
 * Who reads the pain answers of a pack as its leader, asked as GET /api/packs/[id]/pain-answers asks: open for this person, and
 * leading that pack now. null = that was not read. The switch off for everybody = one read, and nobody.
 */
async function packPainReaders(db: Db, leaders: Array<{ pack_id: string; athlete_id: string }> | null, known: (id: string) => boolean): Promise<(id: string) => boolean | null> {
  const on = await featureOnForAnyone(PAIN_ANSWERS_FEATURE, db);
  if (on === false) return () => false;
  if (!leaders) return () => null;
  const packs = new Map<string, string[]>();
  for (const l of leaders) if (known(l.athlete_id)) packs.set(l.athlete_id, [...(packs.get(l.athlete_id) ?? []), l.pack_id]);
  const reads = new Map(await Promise.all([...packs].map(async ([id, ids]): Promise<[string, boolean | null]> => {
    if (on === null) return [id, null];
    // The gate takes a failed read for "closed"; here it has to be told apart.
    if ((await painAnswersOpenSince(db, id)) === null) return [id, (await featureKnown(PAIN_ANSWERS_FEATURE, id, db)) === false ? false : null];
    return [id, await part('pack pain', async () => (await Promise.all(ids.map((pack) => leadsPack(db, id, pack)))).some(Boolean))];
  })));
  return (id) => reads.get(id) ?? (reads.has(id) ? null : false);
}

/** Story, survey, message, greeting and photos: all of them may be published = 'all'. Anything less, a draft or a look too, = 'some'. */
function contentScope(f: Facts, grants: Grants): Scope | 'some' {
  // As publishGate asks: beside the route's own rule, only the grant counts.
  const g = levelsFor({ role: 'runner' }, grants[f.row.id]);
  const inside = f.staff || f.isSuper || f.approver;
  const publishes = [inside || g.circle >= 3, f.admin || g.surveys >= 3, f.approver || g.messages >= 3, f.approver || g.cheers >= 3, inside || g.photos >= 3];
  if (publishes.every(Boolean)) return 'all';
  return publishes.some(Boolean) || f.row.is_story_editor === true || Object.values(g).some((l) => l >= 1) ? 'some' : 'none';
}

/**
 * The alerts sent to this person (lib/notifications/routing), with the four kinds whose senders have a rule of their own.
 * `everyRole` (`routed_alerts_all_roles`): a kind that is set also finds them by a role beside the main one.
 */
export function alertsOf(f: Pick<Facts, 'row' | 'roles' | 'isSuper' | 'isOwner' | 'approver' | 'manager' | 'coaches'>, matrix: RoutingMatrix | null, approverRouted: boolean, everyRole = false): number {
  const manages = f.manager || f.isSuper;
  return ROUTED_KINDS.filter(({ kind }) => {
    const set = matrix?.[kind];
    const known = !!set && Object.keys(set).length > 0;
    const to = (role: string) => (known ? (set as Record<string, boolean>)[role] === true : role === 'admin');
    const nobody = known && !Object.values(set!).some(Boolean);
    const routed = to(f.row.role || 'runner') || (f.isOwner && to('admin')) || (everyRole && known && heldRoles(f.row.role, f.row.extra_roles).some(to));
    if (kind === 'pain_report') {
      if (nobody) return false;
      return manages || ((f.roles.includes('coach') || f.coaches === true) && (!known || f.roles.some(to)));
    }
    if (kind === 'ask_coach') return f.coaches === true || (known ? routed : manages);
    if (kind === 'academy_applicant') return routed || f.roles.includes('academy_manager') || f.isOwner;
    if (kind === 'signup_request') return routed && (f.approver || !approverRouted);
    return routed;
  }).length;
}

/**
 * `only: 'with'` = who is with whom alone (lib/access/org-overview): what is given to people, 'פניות', the alerts and the pain
 * answers are not read at all, and `people` means nothing.
 */
export async function buildAccessMap(db: Db, only?: 'with'): Promise<AccessMap> {
  const seen = async <T>(what: string, read: () => Promise<T>): Promise<T | null> => (only ? null : part(what, read));
  // The two reads everything stands on: not read = no map (it throws). Without the forms it would not be known who is under 21.
  const [all, forms] = await Promise.all([fetchAllRows<Row>(async (from, to) => {
    const { data, error } = await selectKnownColumns((cols) => db.from('athletes').select(cols).order('id').range(from, to), COLUMNS);
    return { data: data as unknown as Row[] | null, error };
  }), fetchAllRows<{ email: string | null }>((from, to) => db.from('u21_registrations').select('email').order('id').range(from, to))
    .catch((error: unknown) => { if (isMissingTable(error)) return []; throw error; })]);
  const formMails = new Set(forms.map((f) => norm(f.email)).filter(Boolean));
  const young = (r: Row) => isU21(r) || (ageOn((r.birth_date ?? '').slice(0, 10)) ?? U21_MAX_AGE) < U21_MAX_AGE || formMails.has(norm(r.email));
  const open = all.filter((r) => !isClosedRow(r));
  const openIds = new Set(open.map((r) => r.id));
  const living = open.filter((r) => !young(r));
  const byId = new Map(living.map((r) => [r.id, r]));
  const nameOf = (r: Row) => (r.name || '').trim() || '—';
  const trainee = living.filter((r) => isRosterTrainee(r) && r.is_test_account !== true);

  const [packsTrack, grants, managers, inq, routing, pairs, groups, leaders, staffOnly] = await Promise.all([
    trackFromFormOn(db),
    seen('grants', () => grantsToChange(db)),
    seen('numbers', async () => new Set(await clubManagersToChange(db))),
    seen('inquiries', async () => {
      const { rows, failed } = await readEnablementRows([INQUIRIES_FEATURE], db as never);
      if (failed) throw new Error('inquiries list not read');
      return new Set((rows ?? []).filter((r) => r.scope_type === 'athlete' && r.enabled === true).map((r) => r.scope_id));
    }),
    seen('alerts', async () => {
      let failed = false;
      const onFailedRead = () => { failed = true; };
      const everyRole = await alertsByEveryRole(db, onFailedRead);
      const matrix = await routingMatrix(db, onFailedRead, everyRole);
      if (failed) throw new Error('routing not read');
      return { matrix, everyRole };
    }),
    part('coaches', () => coachIdsByTrainee(db, undefined, open, { orThrow: true })),
    part('groups', async () => {
      const { data, error } = await db.from('groups').select('id, name').eq('coach_id', COACH_ID);
      if (error) throw error;
      return (data || []) as Array<{ id: string; name: string | null }>;
    }),
    part('leaders', async () => {
      const { data, error } = await db.from('pack_leaders').select('pack_id, athlete_id');
      // Alone, a table that is not there is "not loaded": the page asks just that.
      if (error && (only || !isMissingTable(error))) throw error;
      return (data || []) as Array<{ pack_id: string; athlete_id: string }>;
    }),
    // Staff of before: only in `coaches`, and staff all the same (lib/auth-session). An address with a member's row is that row.
    seen('staff', async () => {
      const rows = await fetchAllRows<{ id: string; name: string | null; email: string | null; role: string | null }>(
        (from, to) => db.from('coaches').select('id, name, email, role').order('id').range(from, to),
      ).catch((error: unknown) => { if (isMissingTable(error)) return []; throw error; });
      const taken = new Set(all.map((r) => norm(r.email)));
      return rows.filter((c) => {
        const mail = norm(c.email);
        if (!mail || taken.has(mail) || formMails.has(mail)) return false;
        taken.add(mail);
        return true;
      }).map((c): Row => ({ id: c.id, name: c.name, email: c.email, role: c.role || 'coach' }));
    }),
  ]);

  const readsPack: (id: string) => boolean | null = only ? () => false : await packPainReaders(db, leaders, (id) => byId.has(id));

  // Who coaches anybody at all, also somebody who is not shown here: the routes ask the pairs, not this map.
  const holders = pairs && new Set(open.flatMap((t) => coachesOf(pairs, t.id)));
  // Trainee → coaches who are still here. A pairing with somebody who left is no coach.
  const coachesFor = pairs && new Map(trainee.map((t) => [t.id, coachesOf(pairs, t.id).filter((c) => byId.has(c))]));
  const load = new Map<string, number>();
  for (const ids of coachesFor?.values() ?? []) for (const c of ids) load.set(c, (load.get(c) ?? 0) + 1);

  const facts = [...living.map((row) => ({ row, member: true })), ...(staffOnly ?? []).map((row) => ({ row, member: false }))].map(({ row, member }): Facts => {
    const isOwner = isSuperUser(row.email), isSuper = row.is_super_user === true || isOwner;
    const held = grantedRoles(row.role, row.extra_roles);
    const roles = RANK.filter((r) => held.includes(r) || (r === 'admin' && isSuper));
    return {
      row, name: nameOf(row), roles, isSuper, isOwner, staff: !member || held.length > 0, admin: roles.includes('admin'), manager: held.includes('academy_manager'),
      approver: row.is_approver === true || canApprove(row.email), coaches: member ? holders && holders.has(row.id) : false, member,
    };
  });
  const factOf = new Map(facts.map((f) => [f.row.id, f]));
  // A leader is a runner: in the table when they read their pack's answers, or when that is not known.
  const leads = (f: Facts) => readsPack(f.row.id) === true || (readsPack(f.row.id) === null && !!leaders);
  const leadsAny = leaders && new Set(leaders.map((l) => l.athlete_id));
  const given = (f: Facts) => leads(f) || f.approver || f.row.is_story_editor === true || !!managers?.has(f.row.id) || !!inq?.has(f.row.id)
    || !!grants?.[f.row.id]?.podium?.forOthers || (!!grants && contentScope(f, grants) !== 'none');

  const to = routing?.matrix?.signup_request;
  const everyRole = routing?.everyRole === true;
  const approverRouted = facts.some((f) => f.approver && f.row.status === 'active'
    && ((to && Object.keys(to).length ? (everyRole ? heldRoles(f.row.role, f.row.extra_roles) : [f.row.role || 'runner']).some((r) => (to as Record<string, boolean>)[r] === true)
      : f.row.role === 'admin') || f.isOwner));
  const rank = (f: Facts) => (f.roles.length ? RANK.indexOf(f.roles[0]) : RANK.length);
  const people = facts.filter((f) => f.staff || f.roles.length > 0 || given(f)).sort((a, b) => rank(a) - rank(b) || byName(a, b)).map((f): MapPerson => ({
    id: f.row.id, name: f.name, roles: f.roles,
    runners: f.staff || f.isSuper ? 'all' : !leadsAny ? null : leadsAny.has(f.row.id) ? 'some' : 'none',
    academy: academyScope(f), pain: painScope(f, readsPack(f.row.id)),
    inquiries: !inq ? null : !inq.has(f.row.id) ? 'none' : f.staff || f.isSuper || f.approver ? 'yes' : 'names',
    content: grants && contentScope(f, grants),
    numbers: managers && (f.admin || managers.has(f.row.id)),
    // All staff read and correct the orders (/api/admin/podium); the grant opens ordering for others.
    podium: f.staff || f.admin || (grants && grants[f.row.id]?.podium?.forOthers === true),
    // Who coaches whom is part of two of the kinds. An alert is sent to a member's row, and staff with none get no alert.
    alerts: !f.member ? 0 : routing && f.coaches !== null ? alertsOf(f, routing.matrix, approverRouted, everyRole) : null,
  }));

  const track = (r: Row): MapTrack => { const t = chosenTrack(r.academy_track); return t === 'online' ? 'online' : t ? 'packs' : null; };
  const out = (r: Row): MapTrainee => ({ id: r.id, name: nameOf(r), track: track(r) });
  const hasCoach = (t: Row) => coachesOf(pairs!, t.id).some((c) => openIds.has(c));
  const coaching = coachesFor && {
    coaches: facts.filter((f) => (load.get(f.row.id) ?? 0) > 0 || (holdsAcademyCoachRole(f.row) && f.row.approved !== false && f.row.status !== 'disconnected'))
      .sort((a, b) => (load.get(b.row.id) ?? 0) - (load.get(a.row.id) ?? 0) || byName(a, b))
      .map((f) => ({
        id: f.row.id, name: f.name, roles: f.roles,
        trainees: trainee.filter((t) => coachesFor.get(t.id)!.includes(f.row.id))
          .map((t) => ({ ...out(t), also: coachesFor.get(t.id)!.filter((c) => c !== f.row.id).map((c) => factOf.get(c)!.name) })).sort(byName),
      })),
    noCoach: trainee.filter((t) => !hasCoach(t)).map(out).sort(byName),
    notShown: trainee.filter((t) => hasCoach(t) && !coachesFor.get(t.id)!.length).map(out).sort(byName),
    shared: [...coachesFor.values()].filter((c) => c.length > 1).length,
  };

  const inClub = (r: Row) => r.approved !== false && r.status !== 'removed' && r.status !== 'disconnected';
  const members = living.filter((r) => inClub(r) && r.is_test_account !== true);
  // A group that holds somebody, and none of them is shown here, is the under-21 or the review account's group.
  const held = new Set(all.filter((r) => r.status !== 'removed' && r.group_id).map((r) => r.group_id as string));
  const shown = new Set(members.map((r) => r.group_id).filter(Boolean) as string[]);
  // A group beside packs 1-3 is named only when it holds somebody shown here and nobody under 21.
  const withYoung = new Set(all.filter((r) => young(r) && r.group_id).map((r) => r.group_id as string));
  const packs = groups && leaders && {
    packs: groups.filter((g) => (packIndex(g.name) > 0 ? shown.has(g.id) || !held.has(g.id) : shown.has(g.id) && !withYoung.has(g.id))).map((g) => ({
      id: g.id, index: packIndex(g.name), name: (g.name || '').trim(), members: members.filter((r) => r.group_id === g.id).length,
      leaders: leaders.filter((l) => l.pack_id === g.id && byId.has(l.athlete_id)).map((l) => nameOf(byId.get(l.athlete_id)!)).sort((a, b) => a.localeCompare(b, 'he')),
      moreLeaders: leaders.some((l) => l.pack_id === g.id && !byId.has(l.athlete_id)),
    })).sort((a, b) => (a.index || 9) - (b.index || 9) || byName(a, b)),
    // Runners of the club: a trainee of the online academy and the staff have no pack to miss. With `academy_track_from_form` on,
    // also a trainee the staff put in the packs track.
    noPack: members.filter((r) => !r.group_id && (!r.is_academy || (packsTrack && track(r) === 'packs')) && !factOf.get(r.id)!.roles.length && heldRoles(r.role, r.extra_roles)[0] !== 'viewer').length,
  };

  return {
    people,
    complete: staffOnly !== null,
    inquiries: inq && {
      list: people.filter((p) => inq.has(p.id)).map((p) => ({ id: p.id, name: p.name, byRole: p.inquiries === 'yes' })),
      addable: members.filter((r) => !inq.has(r.id)).map((r) => r.id),
    },
    coaching, packs,
  };
}
