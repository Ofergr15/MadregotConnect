/**
 * Where to put somebody who asked for the academy, and under which coach (Ofer, 2.1.2027). A suggestion on the applicant's card: staff choose, and
 * nothing is written from it.
 *
 * TEAMS: the best result becomes a marathon equivalent (Riegel, as the sign-up form does it) and picks the fastest pack whose time they are
 * within; the coach is that pack's own. ONLINE has no pack: one fixed coach from the academy's settings (`onlineCoachId`).
 * No AI, and no health answer is read. Pure, so every threshold is a test. Contract: docs/native-contracts/academy-recommendation.md.
 */
import { ageFrom } from '@/lib/email/academy-new-applicant';
import { cleanIntake } from '@/lib/join/intake';
import { DISTANCE_LABEL, clock, equivalent, recommend, type Distance } from '@/lib/join/pace';
import type { PlaceTrack } from './place';

/** Within this part of the pack's time, one good or bad day is the difference between two packs. */
export const NEAR_LIMIT = 0.02;

/** "SUB 3:20", "סאב 3:20", "מרתון עד 3:20" → seconds. A time said any other way ("באזור 3:30") is not a limit, and is not read as one. */
export function goalIn(text: string | null | undefined): number | null {
  const m = /(?:sub|סאב|מרתון עד)[\s-]*(\d):([0-5]\d)(?!\d)/i.exec(text ?? '');
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 : null;
}

/** What the pack is called now, then what it is for, and only then the goal it was created with: a level that was renamed keeps the old one. */
export const academyPackGoal = (b: { name?: string | null; purpose?: string | null; marathonGoal?: string | null }): number | null =>
  goalIn(b.name) ?? goalIn(b.purpose) ?? goalIn(b.marathonGoal);

export interface PlacePack { id: string; name: string; coachId?: string; injured?: true; goalSec?: number }

export type RecommendCode =
  | 'fits_pack' | 'online_coach'
  | 'no_result' | 'no_pack_goals' | 'slower_than_packs' | 'no_online_coach' | 'no_track' | 'under_21';

/** Why staff should look again. Empty = clear. */
export type CheckWhy = 'estimated' | 'near_limit';

export interface PlaceRecommendation {
  kind: 'pack' | 'coach' | 'none';
  code: RecommendCode;
  track: PlaceTrack | null;
  packId: string | null;
  packTitle: string | null;
  /** null with a pack: it has no coach yet. */
  coachId: string | null;
  coachName: string | null;
  certainty: 'clear' | 'check' | null;
  check: CheckWhy[];
  marathonSec: number | null;
  /** One line in Hebrew. */
  reason: string;
}

const hm = (sec: number) => { const m = Math.round(sec / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };

export function recommendPlace(input: {
  intake: unknown; track: PlaceTrack | null; packs: PlacePack[]; coaches: Array<{ id: string; name: string }>; onlineCoachId: string | null; today?: Date;
}): PlaceRecommendation {
  const { intake, track, packs, coaches } = input;
  const nameOf = (id: string | null | undefined) => coaches.find((c) => c.id === id) ?? null;
  const none = (code: RecommendCode, reason: string, marathonSec: number | null = null): PlaceRecommendation =>
    ({ kind: 'none', code, track, packId: null, packTitle: null, coachId: null, coachName: null, certainty: null, check: [], marathonSec, reason });

  const age = ageFrom((intake as { birthDate?: unknown } | null)?.birthDate, input.today);
  if (age !== null && age < 21) return none('under_21', 'מתחת לגיל 21, ולכן אין המלצה אוטומטית.');
  if (!track) return none('no_track', 'עוד לא נבחר מסלול.');

  if (track === 'online') {
    const coach = nameOf(input.onlineCoachId);
    if (!coach) return none('no_online_coach', 'עוד לא הוגדר מאמן קבוע ל-ONLINE.');
    return { kind: 'coach', code: 'online_coach', track, packId: null, packTitle: null, coachId: coach.id, coachName: coach.name, certainty: 'clear', check: [], marathonSec: null, reason: 'המאמן הקבוע של ONLINE' };
  }

  const answers = cleanIntake(intake);
  if (!answers?.bestDistance || !answers.bestSeconds) return none('no_result', 'לא נמסרה תוצאת מרוץ.');
  const distance: Distance = answers.bestDistance;
  const marathonSec = Math.round(equivalent(answers.bestSeconds, distance, 'marathon'));
  // The pack of the injured is chosen by hand alone.
  const timed = packs.flatMap((p) => (!p.injured && p.goalSec ? [{ ...p, goal: p.goalSec }] : []));
  if (!timed.length) return none('no_pack_goals', 'עוד לא הוגדר זמן יעד לדבוקות באקדמיה.', marathonSec);
  const said = `${DISTANCE_LABEL[distance]} ב-${clock(answers.bestSeconds)}`;
  const as = distance === 'marathon' ? said : `${said} שווה בערך למרתון ${hm(marathonSec)}`;
  const pack = recommend(marathonSec, timed);
  if (!pack) return none('slower_than_packs', `${as}, ואין דבוקה עם זמן יעד כזה.`, marathonSec);

  // Near its own limit, or only just outside the faster pack's.
  const near = timed.some((p) => Math.abs(marathonSec - p.goal) <= p.goal * NEAR_LIMIT);
  const check: CheckWhy[] = [...(distance === 'marathon' ? [] : ['estimated' as const]), ...(near ? ['near_limit' as const] : [])];
  const coach = nameOf(pack.coachId);
  return {
    kind: 'pack', code: 'fits_pack', track, packId: pack.id, packTitle: pack.name, coachId: coach?.id ?? null, coachName: coach?.name ?? null,
    certainty: check.length ? 'check' : 'clear', check, marathonSec,
    reason: `${as}, בתוך היעד של הדבוקה.${near ? ' קרוב לגבול בין דבוקות.' : ''}`,
  };
}
