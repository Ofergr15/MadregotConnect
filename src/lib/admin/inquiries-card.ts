// "פניות", the 25.12 drawing (row 41): what a row and a card say beside today's answer. Behind `native_inquiries_card`.
// Pure rules on top, the reads below. Server-only.
//
// Who sees what is NOT widened here: the rows are the ones the list already gave this caller (lib/admin/leads-server.ts),
// and this only adds to them. On every row: whether there is a phone, the academy kind and the distance. For staff on the
// list also the coach, the pack and the goal. Never the number itself: one tap, one person (app/api/admin/leads/contact).

import type { createServerClient } from '@/lib/supabase/server';
import { coachesOf, coachIdsByTrainee, joinHebrewList } from '@/lib/academy/trainee-coaches';
import { hasGoal, type Goal } from '@/lib/academy/goal';
import { loadGoals } from '@/lib/academy/goal-server';
import { chosenTrack, trackFromForm } from '@/lib/academy/online';
import { GROUP_DISPLAY } from '@/lib/academy/intake-display';
import { COACH_ID } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { assignmentFor } from '@/lib/join/assignment';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { groupDisplayName } from '@/lib/utils';
import type { InquiriesAccess } from './inquiries-access';
import type { Lead } from './leads';
import { answersOfClub, askedOfAcademy, askedOfClub, type FormReads, type SignupAnswers, type SignupAsked } from './signup-answers';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

export const INQUIRIES_CARD_FEATURE = 'native_inquiries_card' as const;
/** "מסודרים" counts whoever arrived in these days; the older ones get no details. */
export const SETTLED_DAYS = 90;

export type Distance = 'marathon' | 'half' | '10k' | '5k' | '5k_10k' | 'other';
export type AcademyKind = 'packs' | 'online';

/** The academy form's required question: training with meetings, or online alone. Anything else is not an answer. */
export function kindFromForm(focus: unknown): AcademyKind | null {
  const track = trackFromForm(focus);
  return track === 'frontal' ? 'packs' : track;
}

/** The level asked for in the form, as a distance: about right until there is a goal. Beginners have none. */
export function distanceFromLevel(group: unknown): Distance | null {
  const n = GROUP_DISPLAY[typeof group === 'string' ? group.trim() : '']?.n ?? null;
  if (n === null) return null;
  if (n <= 6) return 'marathon';
  return n === 7 ? 'half' : n === 8 ? '5k_10k' : null;
}

const KINDS: Record<string, Distance> = { full: 'marathon', half: 'half', '10k': '10k', '5k': '5k', other: 'other' };
export const distanceFromGoal = (g: Goal): Distance | null => (g.goalType && KINDS[g.goalType]) || null;

export interface InquiryCard {
  /** null: their number is not given to this caller (somebody under 21, or while viewing as somebody). */
  hasPhone: boolean | null;
  /** The academy: since when they wait for THIS step. null: since they came. */
  waitingSince: string | null;
  /** `signup`: what they chose in the form. `staff`: what was chosen for them since. */
  academyKind: { value: AcademyKind; from: 'signup' | 'staff' } | null;
  distance: { value: Distance; from: 'goal' | 'level' } | null;
  // Staff on the list only.
  /** There is an approved account behind the name: their profile can be opened. */
  account?: boolean;
  coach?: string | null;
  pack?: { id: string; name: string; suggested: boolean } | null;
  academyInterest?: boolean;
  goal?: { race: string | null; date: string | null; location: string | null; distance: Distance | null; km: number | null; timeSec: number | null } | null;
  // `native_mgmt_signup_answers` only, each for whoever reads that form already (./signup-answers.ts). Absent: not theirs, or not read.
  asked?: SignupAsked | null;
  answers?: SignupAnswers | null;
}

/** What the card could not find out: said, never shown as "nothing". */
export type NotRead = 'form' | 'coach' | 'goal' | 'pack';

const CHUNK = 100;
async function byId(db: Db, table: string, cols: string[], ids: string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    for (const [n, c] of cols.entries()) {
      try {
        const rows = await fetchAllRows<Row>((from, to) =>
          db.from(table).select(c).in('id', chunk).order('id').range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>);
        for (const r of rows) out.set(String(r.id), r);
        break;
      } catch (err) {
        if (isMissingTable(err)) return out;
        if (!isMissingColumn(err) || n === cols.length - 1) throw err;
      }
    }
  }
  return out;
}

/**
 * The cards of these rows, by `ref`. A part that was not read is named in `notRead` and left out of every card.
 * `leads` are already the ones this caller may see; `seen`: who was let in, when the last step was, and who is under 21.
 */
export async function inquiryCards(db: Db, leads: Lead[], caller: Pick<InquiriesAccess, 'view'> & { viewing: boolean }, seen: { approved: Set<string>; lastStep: Map<string, string>; under21: Set<string> }, now: string, reads: FormReads = { club: false, academy: false }): Promise<{
  cards: Map<string, InquiryCard>; packs: Array<{ id: string; name: string }>; notRead: NotRead[];
}> {
  const notRead: NotRead[] = [];
  const part = async <T,>(key: NotRead, read: () => Promise<T>): Promise<T | null> => {
    try { return await read(); } catch (err) {
      noteSwallowed(`inquiries.card.${key}`, err);
      if (!notRead.includes(key)) notRead.push(key);
      return null;
    }
  };
  const staff = caller.view !== 'names';
  const oldest = new Date(Date.parse(now) - SETTLED_DAYS * 86_400_000).toISOString();
  const DONE = new Set(['ready', 'joined', 'accepted']);
  const shown = leads.filter((l) => !DONE.has(l.stage) || l.since >= oldest);
  const athleteIds = [...new Set(shown.flatMap((l) => l.athleteId ?? []))];
  const academy = shown.filter((l) => l.track === 'academy');
  const academyAthletes = [...new Set(academy.flatMap((l) => l.athleteId ?? []))];

  const [forms, athletes, signups, goals, coaches, packs] = await Promise.all([
    part('form', () => byId(db, 'academy_candidates', ['id, intake', 'id'], academy.flatMap((l) => l.candidateIds))),
    part('form', () => byId(db, 'athletes', ['id, academy_intake, academy_track, group_id', 'id, academy_intake, group_id', 'id'], athleteIds)),
    staff ? part('form', () => byId(db, 'signup_requests', ['id, status, intake, group_id', 'id'], shown.flatMap((l) => l.signupIds))) : null,
    part('goal', async () => (await loadGoals(db as never, academyAthletes)).goals),
    staff ? part('coach', async () => {
      const sets = await coachIdsByTrainee(db as never, academyAthletes, undefined, { orThrow: true });
      const names = await byId(db, 'athletes', ['id, name'], [...new Set([...sets.values()].flat())]);
      return new Map(academyAthletes.map((id) => [id, joinHebrewList(coachesOf(sets, id).map((c) => String(names.get(c)?.name ?? '')).filter(Boolean)) || null]));
    }) : null,
    staff ? part('pack', async () => {
      const { data, error } = await db.from('groups').select('id, name').eq('coach_id', COACH_ID);
      if (error) throw error;
      return ((data ?? []) as Array<{ id: string; name: string | null }>).map((g) => ({ id: g.id, name: g.name ?? '' }));
    }) : null,
  ]);

  const cards = new Map<string, InquiryCard>();
  // What was chosen for them, or asked for, was not read: neither is said, and the other one is not said in its place.
  const noForm = notRead.includes('form');
  for (const l of shown) {
    const a = l.athleteId ? athletes?.get(l.athleteId) : undefined;
    const form = l.candidateIds.map((id) => forms?.get(id)?.intake).find((x) => x && typeof x === 'object') ?? a?.academy_intake;
    const intake = (form && typeof form === 'object' ? form : {}) as Row;
    const goal = l.athleteId ? goals?.get(l.athleteId)?.goal ?? null : null;
    const chosen = chosenTrack(a?.academy_track);
    const asked = kindFromForm(intake.focus);
    const byGoal = goal ? distanceFromGoal(goal) : null;
    const byLevel = distanceFromLevel(intake.group);
    const card: InquiryCard = {
      hasPhone: caller.viewing || (caller.view !== 'full' && (l.tracks.includes('u21') || seen.under21.has(l.ref))) ? null : !!l.phone,
      waitingSince: l.track === 'academy' ? seen.lastStep.get(l.candidateIds[0]) ?? null : null,
      academyKind: l.track !== 'academy' || noForm ? null
        : chosen ? { value: chosen === 'online' ? 'online' : 'packs', from: 'staff' }
          : asked ? { value: asked, from: 'signup' } : null,
      distance: byGoal ? { value: byGoal, from: 'goal' } : byLevel ? { value: byLevel, from: 'level' } : null,
    };
    if (staff) {
      card.account = !!l.athleteId && seen.approved.has(l.athleteId);
      if (coaches) card.coach = (l.athleteId && coaches.get(l.athleteId)) || null;
      if (goals) {
        card.goal = goal && hasGoal(goal)
          ? { race: goal.targetRace, date: goal.targetRaceDate, location: goal.location ?? null, distance: byGoal, km: goal.distanceKm ?? null, timeSec: goal.goalTimeSec }
          : null;
      }
      const asks = l.signupIds.map((id) => signups?.get(id)).find((r) => !!r);
      const answers = asks?.intake as { academyInterest?: unknown } | null | undefined;
      card.academyInterest = answers?.academyInterest === true;
      if (packs && !noForm) {
        const own = packs.find((p) => p.id === a?.group_id) ?? packs.find((p) => p.id === asks?.group_id);
        const fit = own ? null : assignmentFor(asks?.intake, packs);
        const guess = fit?.kind === 'pack' ? packs.find((p) => p.id === fit.packId) : null;
        const pack = own ?? guess;
        card.pack = pack ? { id: pack.id, name: groupDisplayName(pack.name), suggested: !own } : null;
      }
    }
    if (!noForm && l.track === 'club' && reads.club && packs) {
      const request = signups?.get(l.signupIds[0]);
      card.asked = askedOfClub(request, packs);
      card.answers = answersOfClub(request, new Date(now));
    }
    if (!noForm && l.track === 'academy' && reads.academy) card.asked = askedOfAcademy(form);
    cards.set(l.ref, card);
  }
  return { cards, packs: (packs ?? []).map((p) => ({ id: p.id, name: groupDisplayName(p.name) })), notRead };
}
