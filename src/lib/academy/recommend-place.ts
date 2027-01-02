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

/** The slowest marathon a pack is for, and with a range also the fastest. */
export interface PackGoal { goalSec: number; fromSec?: number }

const seconds = (h: string, m: string) => Number(h) * 3600 + Number(m) * 60;

/**
 * "3:05-3:10" (the owner's own way, 2.1.2027: the slower time is the limit), "SUB 3:20", "סאב 3:20", "מרתון עד 3:20". A time said any other way
 * ("באזור 3:30") is not a limit, and a range beside the word pace or km is a pace per km.
 */
export function goalIn(text: string | null | undefined): PackGoal | null {
  const said = (text ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  const range = /(?<![\d:])([2-6]):([0-5]\d)\s*[-–—־]\s*([2-6]):([0-5]\d)(?![\d:])/.exec(said);
  if (range && !/קצב|ק["״']?מ|pace|km/i.test(said)) {
    const [fromSec, goalSec] = [seconds(range[1], range[2]), seconds(range[3], range[4])].sort((a, b) => a - b);
    return { goalSec, fromSec };
  }
  const m = /(?:sub|סאב|מרתון עד)[\s-]*(\d):([0-5]\d)(?!\d)/i.exec(said);
  return m ? { goalSec: seconds(m[1], m[2]) } : null;
}

/** What the pack is called now, then what it is for, and only then the goal it was created with: a level that was renamed keeps the old one. */
export const academyPackGoal = (b: { name?: string | null; purpose?: string | null; marathonGoal?: string | null }): PackGoal | null =>
  goalIn(b.name) ?? goalIn(b.purpose) ?? goalIn(b.marathonGoal);

export interface PlacePack { id: string; name: string; coachId?: string; injured?: true; goalSec?: number; fromSec?: number }

export type RecommendCode =
  | 'fits_pack' | 'slowest_pack' | 'online_coach'
  | 'no_result' | 'no_pack_goals' | 'no_online_coach' | 'no_track' | 'under_21';

/** Why staff should look again. Empty = clear. */
export type CheckWhy = 'estimated' | 'near_limit' | 'slower_than_packs';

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
  const fits = recommend(marathonSec, timed);
  // Slower than every pack: the slowest one, and staff look again (Ofer, 2.1.2027).
  const pack = fits ?? timed.reduce((a, b) => (b.goal > a.goal ? b : a));

  // With a range: between it and the faster pack's. With a limit alone: near its own, or only just outside the faster pack's.
  const faster = pack.fromSec !== undefined && marathonSec < pack.fromSec;
  const between = faster && timed.some((p) => p.goal < marathonSec);
  const near = !!fits && (pack.fromSec !== undefined ? between : timed.some((p) => Math.abs(marathonSec - p.goal) <= p.goal * NEAR_LIMIT));
  const fit = !fits ? 'איטי מהיעד של כל הדבוקות, וזו האיטית מביניהן.' : between ? 'בין שתי דבוקות, וזו האיטית מביניהן.' : faster ? 'מהיר מהטווח של הדבוקה.' : `בתוך היעד של הדבוקה.${near ? ' קרוב לגבול בין דבוקות.' : ''}`;
  const check: CheckWhy[] = [...(distance === 'marathon' ? [] : ['estimated' as const]), ...(near ? ['near_limit' as const] : []), ...(fits ? [] : ['slower_than_packs' as const])];
  const coach = nameOf(pack.coachId);
  return {
    kind: 'pack', code: fits ? 'fits_pack' : 'slowest_pack', track, packId: pack.id, packTitle: pack.name, coachId: coach?.id ?? null, coachName: coach?.name ?? null,
    certainty: check.length ? 'check' : 'clear', check, marathonSec,
    reason: `${as}, ${fit}`,
  };
}
