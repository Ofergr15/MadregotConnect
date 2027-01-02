import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { academyTraineeRemovedCopy, academyTraineesAssignedCopy } from '@/lib/notifications/copy';
import { notifyAthlete } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { canTakeTrainees, type CoachCandidateRow } from './coaches';
import { onlineOf } from './injured-band';
import { isAcademyManager, setPairCoaches } from './pairing-server';
import { coachesOf, coachIdsByTrainee } from './trainee-coaches';

/**
 * The coach of an academy pack (the owner, 2.1.2027): staff choose a pack, and the coach follows from it. Whoever runs the academy says who
 * coaches each pack. Kept in `academy_bands.pace_profile.coachId`, beside the pack's other marks (open-packs, injured-band): no migration.
 *
 * One coach takes the whole pack, with no limit of trainees (the owner, 2.1.2027, 18:47): a pack is opened, it gets its coach, and then it receives
 * runners. Who coaches a PERSON is still read from the pairing (trainee-coaches) alone; this file is what keeps the two the same in TEAMS.
 * A trainee of ONLINE has a coach of their own, whatever pack they are in.
 */
type Db = ReturnType<typeof createServerClient>;
export interface PackCoach { id: string; name: string }

export const packCoachId = (b: { pace_profile?: unknown } | null | undefined): string | null => {
  const v = (b?.pace_profile as { coachId?: unknown } | null | undefined)?.coachId;
  return typeof v === 'string' && v ? v : null;
};

/** Of these, the ones who coach in the academy now. Somebody who left or lost the role is the coach of nothing. Throws when not read. */
export async function standingCoaches(db: Db, ids: Array<string | null>): Promise<Map<string, PackCoach>> {
  const asked = [...new Set(ids.filter((i): i is string => !!i))];
  if (!asked.length) return new Map();
  const { data, error } = await db.from('athletes').select('id, name, role, extra_roles, status, approved').eq('coach_id', COACH_ID).in('id', asked);
  if (error) throw error;
  return new Map(((data ?? []) as Array<CoachCandidateRow & { name: string | null }>).filter(canTakeTrainees).map((c) => [c.id, { id: c.id, name: c.name ?? '' }]));
}

/** Everybody who may coach a pack, by name. */
export async function academyCoaches(db: Db): Promise<PackCoach[]> {
  const people = await fetchAllRows<CoachCandidateRow & { name: string | null }>((from, to) => db.from('athletes').select('id, name, role, extra_roles, status, approved')
    .eq('coach_id', COACH_ID).order('name').order('id').range(from, to) as never);
  return people.filter(canTakeTrainees).map((c) => ({ id: c.id, name: c.name ?? '' }));
}

async function coachOfPack(db: Db, bandId: string): Promise<PackCoach | null> {
  const { data, error } = await db.from('academy_bands').select('id, pace_profile').eq('id', bandId).maybeSingle();
  if (error) throw error;
  const own = packCoachId(data as { pace_profile?: unknown } | null);
  return own ? (await standingCoaches(db, [own])).get(own) ?? null : null;
}

/** A coach who does not run the academy, and a pack that another coach has: they put nobody in it. */
export async function packOfAnother(db: Db, caller: VerifiedCaller, bandId: string | null): Promise<boolean> {
  if (!bandId || isAcademyManager(caller)) return false;
  const coach = await coachOfPack(db, bandId);
  return !!coach && coach.id !== caller.athleteId;
}

/** These people to this coach alone. The coaches are told; the trainees are not. Who was moved. */
async function handOver(db: Db, caller: VerifiedCaller, coach: PackCoach, people: Array<{ id: string; name: string | null; coaches: string[]; waits?: boolean }>): Promise<Set<string>> {
  const done = new Set<string>();
  const lost = new Map<string, string[]>();
  const gained: string[] = [];
  for (const p of people) {
    if (p.id === coach.id) continue;
    if (p.coaches.length === 1 && p.coaches[0] === coach.id) { done.add(p.id); continue; }
    const r = await setPairCoaches(p.id, [coach.id], 'מאמן הדבוקה').catch((err: unknown) => { console.error('pack coach: not paired:', errorCode(err)); return null; });
    if (!r?.ok) continue;
    done.add(p.id);
    // Nobody let them in yet: their coach hears of them at the acceptance (admit-server).
    if (p.waits) continue;
    if (r.added.includes(coach.id)) gained.push(p.name ?? '');
    for (const c of r.removed) lost.set(c, [...(lost.get(c) ?? []), p.name ?? '']);
  }
  const tell = (athleteId: string, kind: string, copy: Parameters<typeof notifyAthlete>[0]['copy']) => (athleteId === caller.athleteId ? null
    : notifyAthlete({ athleteId, kind, actorAthleteId: caller.athleteId, copy, url: '/dashboard/academy?tab=members', tag: 'academy-trainees' } as Parameters<typeof notifyAthlete>[0])
      .catch((err: unknown) => console.error('pack coach: push failed:', errorCode(err))));
  await Promise.all([
    gained.length ? tell(coach.id, 'academy_trainee_assigned', (locale) => academyTraineesAssignedCopy(locale, { names: gained })) : null,
    ...[...lost].map(([id, names]) => tell(id, 'academy_trainee_removed', (locale) => academyTraineeRemovedCopy(locale, { names }))),
  ]);
  return done;
}

/**
 * After somebody was moved to a pack by whoever runs the academy: the pack's coach is theirs, whoever coached them before. Only in TEAMS. A pack with
 * no coach changes nobody's. A coach moves people only into a pack that is not another coach's (packOfAnother). Never fails the move, which is
 * already written. Out: whose coach is now the pack's.
 */
export async function followPack(db: Db, caller: VerifiedCaller, bandId: string | null, moved: Array<{ id: string }>): Promise<Map<string, PackCoach>> {
  const out = new Map<string, PackCoach>();
  if (!bandId || !moved.length || !isAcademyManager(caller)) return out;
  try {
    const coach = await coachOfPack(db, bandId);
    if (!coach) return out;
    const [people, online] = await Promise.all([readPeople(db, moved.map((m) => m.id)), onlineOf(db, moved.map((m) => m.id))]);
    for (const id of await handOver(db, caller, coach, people.filter((p) => !online.has(p.id)))) out.set(id, coach);
  } catch (err) {
    console.error('pack coach: did not follow the move:', errorCode(err));
  }
  return out;
}

async function readPeople(db: Db, ids: string[]) {
  const { data, error } = await db.from('athletes').select('id, name, is_academy, approved, academy_band_id, academy_coach_id').eq('coach_id', COACH_ID).in('id', ids);
  if (error) throw error;
  const rows = ((data ?? []) as Array<{ id: string; name: string | null; is_academy: boolean | null; approved: boolean | null; academy_band_id: string | null; academy_coach_id: string | null }>).filter((r) => r.is_academy);
  const sets = await coachIdsByTrainee(db, rows.map((r) => r.id), rows, { orThrow: true });
  return rows.map((r) => ({ id: r.id, name: r.name, band: r.academy_band_id, waits: r.approved === false, coaches: coachesOf(sets, r.id) }));
}

export type SetPackCoach =
  | { coach: PackCoach | null; people: Array<{ athleteId: string; ok: boolean }> }
  | { status: number; code: string; error: string; more?: object };

/**
 * Who coaches this pack from now on. `from`: the coach that was shown. `people`: who of the pack moves to the new coach with it, as the
 * screen listed them before the press; nobody else is touched. Somebody who left the pack meanwhile, or is in ONLINE, is not moved.
 */
export async function setPackCoach(db: Db, caller: VerifiedCaller, bandId: string, input: { coachId: string | null; from?: string | null; people?: string[] }): Promise<SetPackCoach> {
  const coach = input.coachId ? (await standingCoaches(db, [input.coachId])).get(input.coachId) ?? null : null;
  if (input.coachId && !coach) return { status: 400, code: 'coach_invalid', error: 'Not a coach of the academy' };
  const { data, error } = await db.from('academy_bands').select('id, pace_profile, active').eq('id', bandId).maybeSingle();
  if (error) throw error;
  const row = data as { pace_profile: unknown; active: boolean | null } | null;
  if (!row || row.active === false) return { status: 404, code: 'no_such_pack', error: 'No such pack' };
  const now = packCoachId(row);
  // Whoever no longer coaches here was shown as nobody: that is not somebody else's change.
  const gone = !!now && input.from === null && !(await standingCoaches(db, [now])).has(now);
  if (!gone && input.from !== undefined && input.from !== now && now !== input.coachId) return { status: 409, code: 'coach_changed', error: 'Somebody set another coach since', more: { coachId: now } };
  if (now !== input.coachId) {
    const { coachId: _was, ...rest } = (row.pace_profile && typeof row.pace_profile === 'object' && !Array.isArray(row.pace_profile) ? row.pace_profile : {}) as Record<string, unknown>;
    const saved = await db.from('academy_bands').update({ pace_profile: coach ? { ...rest, coachId: coach.id } : rest, updated_at: new Date().toISOString() }).eq('id', bandId);
    if (saved.error) throw saved.error;
  }
  const ids = coach ? input.people ?? [] : [];
  if (!coach || !ids.length) return { coach, people: [] };
  // The pack has its coach whatever happens to the people: each is answered for.
  const people = await readPeople(db, ids).catch((err: unknown) => { console.error('pack coach: people not read:', errorCode(err)); return []; });
  const online = people.length ? await onlineOf(db, people.map((p) => p.id)) : new Set<string>();
  const done = await handOver(db, caller, coach, people.filter((p) => p.band === bandId && !online.has(p.id)));
  return { coach, people: ids.map((athleteId) => ({ athleteId, ok: done.has(athleteId) })) };
}
