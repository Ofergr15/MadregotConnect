// What somebody asked for and wrote in the sign-up form, for the staff who decide on them: one short line on the row and in the
// search, and every answer on the card. Behind `native_mgmt_signup_answers`. Facts only: the app puts the words.
//
// Nobody reads a form here that they do not read already:
//   the club's form      whoever approves, as GET /api/admin/join-requests
//   the academy's form   the academy manager and admins, as GET /api/academy/candidates
// and never while viewing as somebody. Never the birth date (only the age) and never a parent's phone.

import type { createServerClient } from '@/lib/supabase/server';
import type { SessionUser } from '@/lib/auth-session';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { GROUP_DISPLAY } from '@/lib/academy/intake-display';
import { staffPlaceOf } from '@/lib/academy/place';
import { COACH_ID } from '@/lib/constants';
import { cleanIntake, type HeardFrom } from '@/lib/join/intake';
import type { Distance } from '@/lib/join/pace';
import { ageOn, readJoiner } from '@/lib/join-flow/joiner';
import { groupDisplayName, israelToday } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;
type Pack = { id: string; name: string };

export const SIGNUP_ANSWERS_FEATURE = 'native_mgmt_signup_answers' as const;

export interface FormReads { club: boolean; academy: boolean }

export function formReads(c: Pick<SessionUser, 'role' | 'roles' | 'isSuperUser' | 'canApprove' | 'viewingAsBy'>): FormReads {
  return c.viewingAsBy ? { club: false, academy: false } : { club: c.canApprove === true, academy: isAcademyManager(c) };
}

export interface SignupAsked {
  /** The club's pack they chose. `unsure`: they chose none. `unknown`: an approval writes over it, so it is not known any more. */
  pack: { state: 'chosen'; id: string; name: string } | { state: 'unsure' | 'unknown' } | null;
  /** The academy's level they chose, 4 to 9: what they wrote, also when staff chose another since. */
  level: number | null;
  result: { distance: Distance; seconds: number } | null;
  /** They wrote that they have no race yet. */
  noRace: boolean;
}

export interface SignupAnswers {
  race: string | null;
  year: number | null;
  age: number | null;
  heardFrom: HeardFrom | null;
  heardWho: string | null;
  academyInterest: boolean;
  /** null: the form did not ask. */
  canAttend: boolean | null;
}

/** null: no form was filled (somebody who came in through Strava, or from before the forms). */
export function askedOfClub(req: Row | null | undefined, packs: Pack[]): SignupAsked | null {
  const form = cleanIntake(req?.intake);
  const pack = packs.find((p) => p.id === req?.group_id);
  if (!req || (!form && !pack)) return null;
  // Only a request that waits or was declined still holds the pack the person chose.
  const kept = req.status === 'pending' || req.status === 'rejected';
  return {
    pack: !kept ? { state: 'unknown' } : pack ? { state: 'chosen', id: pack.id, name: groupDisplayName(pack.name) } : { state: req.group_id ? 'unknown' : 'unsure' },
    level: null,
    result: form?.bestDistance && form.bestSeconds ? { distance: form.bestDistance, seconds: form.bestSeconds } : null,
    noRace: form?.noRace === true,
  };
}

export function askedOfAcademy(intake: unknown): SignupAsked | null {
  if (!intake || typeof intake !== 'object') return null;
  const moved = staffPlaceOf(intake)?.group;
  const said = moved ? moved.form : (intake as Row).group;
  const level = GROUP_DISPLAY[typeof said === 'string' ? said.trim() : '']?.n ?? null;
  return level === null ? null : { pack: null, level, result: null, noRace: false };
}

export function answersOfClub(req: Row | null | undefined, now: Date): SignupAnswers | null {
  const form = cleanIntake(req?.intake);
  if (!form) return null;
  const born = readJoiner(req?.intake)?.birthDate;
  return {
    race: form.race, year: form.year, age: born ? ageOn(born, israelToday(now)) : null,
    heardFrom: form.heardFrom, heardWho: form.heardWho, academyInterest: form.academyInterest, canAttend: form.canAttend ?? null,
  };
}

/** What the people in a search answer asked for, by `ref`. Throws on a failed read. */
export async function askedOfHits(db: Db, hits: Array<{ ref: string; refs: string[]; track: string }>, reads: FormReads): Promise<Map<string, SignupAsked>> {
  const idOf = (h: { track: string; refs: string[] }) => {
    const source = h.track === 'club' && reads.club ? 'signup:' : h.track === 'academy' && reads.academy ? 'academy:' : null;
    return source ? h.refs.find((r) => r.startsWith(source))?.slice(source.length) ?? null : null;
  };
  const wanted = hits.flatMap((h) => { const id = idOf(h); return id ? [{ ref: h.ref, track: h.track, id }] : []; });
  const ids = (track: string) => wanted.filter((w) => w.track === track).map((w) => w.id);
  const read = async (table: string, cols: string, list: string[]): Promise<Map<string, Row>> => {
    if (!list.length) return new Map();
    const { data, error } = await db.from(table).select(cols).in('id', list);
    if (error) throw error;
    return new Map(((data ?? []) as unknown as Row[]).map((r) => [String(r.id), r]));
  };
  const [requests, cards, packs] = await Promise.all([
    read('signup_requests', 'id, status, group_id, intake', ids('club')),
    read('academy_candidates', 'id, intake', ids('academy')),
    ids('club').length ? db.from('groups').select('id, name').eq('coach_id', COACH_ID).then(({ data, error }) => {
      if (error) throw error;
      return ((data ?? []) as Array<{ id: string; name: string | null }>).map((g) => ({ id: g.id, name: g.name ?? '' }));
    }) : [],
  ]);
  const out = new Map<string, SignupAsked>();
  for (const w of wanted) {
    const asked = w.track === 'club' ? askedOfClub(requests.get(w.id), packs) : askedOfAcademy(cards.get(w.id)?.intake);
    if (asked) out.set(w.ref, asked);
  }
  return out;
}
