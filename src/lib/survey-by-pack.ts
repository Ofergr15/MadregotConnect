/**
 * A poll's results per pack for the staff read GET /api/surveys/:id/by-pack (gap 7, night
 * review 22.12: "coaches want the results by pack and how many answered").
 *
 * Built on surveyByGroup (task 154, the content hub's byGroup) and then made safe to hand to
 * any staff client: counts only, never a name or an athlete id, and a pack with fewer than
 * SURVEY_PACK_MIN_MEMBERS members in the poll's audience is not shown on its own — its
 * numbers go into one `other` bucket together with "no pack", so one small pack's vote
 * cannot be read off. If that bucket itself is under the minimum, its answered count and
 * per-option counts are null (suppressed) and only its member count is kept.
 *
 * `seen` is always null: there is no per-survey read signal (see the route).
 */
import { surveyByGroup } from '@/lib/survey-by-group';

export const SURVEY_PACK_MIN_MEMBERS = 4;
export const SURVEY_BY_PACK_FEATURE = 'survey_by_pack' as const;

export interface SurveyPackRow {
  groupId: string;
  name: string | null;
  lane: number | null;
  /** People in this pack the poll was sent to (its audience). */
  members: number;
  /** People in this pack who answered (once each, also on a multi-answer poll). */
  answered: number;
  /** Per option index, people in this pack who picked it. */
  counts: number[];
}

export interface SurveyOtherBucket {
  /** How many packs were folded in (no-pack people are not a pack and do not add to it). */
  packs: number;
  members: number;
  /** Null when the bucket itself is under the minimum. */
  answered: number | null;
  counts: number[] | null;
  suppressed: boolean;
}

export interface SurveyByPack {
  minPackSize: number;
  packs: SurveyPackRow[];
  other: SurveyOtherBucket | null;
  totals: { audience: number; answered: number; seen: null };
}

export function surveyByPack(p: Parameters<typeof surveyByGroup>[0]): SurveyByPack {
  const rows = surveyByGroup(p);
  const packs: SurveyPackRow[] = [];
  let merged = 0, oMembers = 0, oAnswered = 0, any = false;
  const oCounts = Array<number>(p.optionCount).fill(0);
  for (const r of rows) {
    if (r.groupId !== null && r.asked >= SURVEY_PACK_MIN_MEMBERS) {
      packs.push({ groupId: r.groupId, name: r.name, lane: r.lane, members: r.asked, answered: r.answered, counts: r.counts });
      continue;
    }
    any = true;
    if (r.groupId !== null) merged += 1;
    oMembers += r.asked;
    oAnswered += r.answered;
    r.counts.forEach((n, i) => { oCounts[i] += n; });
  }
  const suppressed = oMembers < SURVEY_PACK_MIN_MEMBERS;
  const other: SurveyOtherBucket | null = any
    ? { packs: merged, members: oMembers, answered: suppressed ? null : oAnswered, counts: suppressed ? null : oCounts, suppressed }
    : null;
  const answeredIds = new Set(p.responses.filter((r) => r.option_index >= 0 && r.option_index < p.optionCount).map((r) => r.athlete_id));
  return {
    minPackSize: SURVEY_PACK_MIN_MEMBERS,
    packs,
    other,
    totals: { audience: new Set(p.asked).size, answered: answeredIds.size, seen: null },
  };
}
