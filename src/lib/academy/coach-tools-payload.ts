/** The payloads of the coach-tools routes, shared by the routes and the screens. */

import type { ParsedWorkout } from '@/lib/ai/types';
import type {
  KindEvidence, MissedOption, NoteReason, PaceAdjust, PaceKind, WeekSession,
} from './coach-tools';
import type { ZoneOverrides } from './pace-kinds';
import type { FormBandKey } from './form-bands';
import type { GateReason } from './readiness';

/**
 * Why a suggestion is NOT held (readiness-board.ts): what C2 and the pace screen say before
 * "אפשר לאשר" — "לא עייף מדי (−9, שומר), בלי כאב, והדופק לא מעל הטווח 3 בקרים".
 */
export interface PaceReadiness {
  /** Null while the engine is still learning the trainee (then nothing is said about it). */
  form: number | null;
  bandKey: FormBandKey | null;
  rhrFlag: boolean;
  /** The RHR range is known (else the RHR part says it is still being learned). */
  rhrKnown: boolean;
  pain: boolean;
  /** `trainee.feel.faces.N` of the last 4 runs' average, or null with no answers. */
  feelKey: string | null;
  gender: string | null;
}

/** A suggestion the readiness gate holds back (coach-tools.ts `gatePaceSuggestion`). */
export interface PausedPacePayload {
  athleteId: string;
  name: string;
  reasons: GateReason[];
}

export interface PaceSuggestionPayload {
  key: string;
  athleteId: string;
  name: string;
  basisTestDate: string;
  kinds: KindEvidence[];
  current: Partial<Record<PaceKind, number>>;
  /** Optional: absent from payloads older than the readiness gate. */
  readiness?: PaceReadiness;
  /** Approved already, and some written weeks did not get it: the same `action` again finishes it. */
  unfinished?: { action: 'apply' | 'half'; fromWeek: string };
  /** The paces the coach set by hand, sec/km per zone: approving changes none of them. Absent when there are none. */
  zones?: ZoneOverrides;
}

export interface MissedPayload {
  key: string;
  athleteId: string;
  name: string;
  /** The missed week, and the week the decision changes. */
  weekStart: string;
  targetWeek: string;
  rule: 'week' | 'long';
  missed: number;
  planned: number;
  sessions: WeekSession[];
  note: { text: string; at: string; reason: NoteReason | null } | null;
  preselect: MissedOption;
  /** Planned km of the target week as it stands (null = it is empty). */
  targetKm: number | null;
  /** Km of the light version. */
  lightKm: number | null;
  /** Km of the missed week (what "repeat" would plan). */
  missedKm: number | null;
  /** The plan of one of the two weeks was not read: a km that is null here is then not "an empty week". Said in `missing` too ('weeks'). Absent otherwise. */
  kmUnread?: true;
}

export interface EmptyNextPayload {
  key: string;
  weekStart: string;
  trainees: Array<{ id: string; name: string }>;
  /** Whose week the copy screen opens on. */
  sourceId: string | null;
}

export interface TraineeStrip {
  athleteId: string;
  name: string;
  planned: number;
  done: number;
  colors: WeekSession['color'][];
}

export interface CoachToolsResponse {
  today: string;
  thisWeek: string;
  nextWeek: string;
  /** Migration 141 is there: decisions are recorded and the card shows. */
  stored: boolean;
  pace: PaceSuggestionPayload[];
  /** Pace-up suggestions the readiness gate holds (very tired, RHR, pain, a weak feel). Optional for old clients. */
  paused?: PausedPacePayload[];
  missed: MissedPayload[];
  emptyNext: EmptyNextPayload | null;
  strips: TraineeStrip[];
  /** Not read: 'notes' = `missed[].note` is not known; 'nextWeek' = `emptyNext` is not known;
   *  'weeks' = the last weeks, or one of them, or the tests, the past decisions or the readiness a suggestion stands on, so a trainee absent from `pace` and `missed` is not "nothing to do", and `strips` may be empty; or the plan behind a missed week's km (`missed[].kmUnread`).
   *  Absent when all was read. */
  missing?: Array<'notes' | 'nextWeek' | 'weeks'>;
}

export interface PaceUpdateResponse {
  ok: boolean;
  stored: boolean;
  action: 'apply' | 'half' | 'snooze';
  changes?: PaceAdjust;
  fromWeek?: string;
  weeks?: string[];
  sent?: number;
  /** Weeks that did not get the update, or whose watch did not. Only with `error: 'unfinished'`. */
  failed?: number;
  error?: string;
  /** The error in words, for the coach. With `oldStays`: what the watch was left with. */
  message?: string;
  /** Days left as they are on the watch (lib/watch/old-stays). */
  oldStays?: true;
  code?: string;
  days?: string[];
  unclearDays?: string[];
}

export interface CopyWeekCandidate {
  id: string;
  name: string;
  /** Their test's threshold, else their band's own pace (`paceBasis: 'band'`, day-send.ts). */
  thresholdSec: number | null;
  paceBasis?: 'test' | 'band' | 'coach' | null;
  adjust: PaceAdjust;
  /** The same in each of `weeks`: an update counts from its own week, and the copy writes this one. */
  weekAdjusts?: Record<string, PaceAdjust>;
  existing: Record<string, number>;
  /** Which week each of those is now, to send back with the copy (lib/plan-builder/week-version.ts). '' = none. */
  weekVersions?: Record<string, string>;
  hasGarmin: boolean;
}

export interface CopyWeekSource {
  weekStart: string;
  thresholdSec: number | null;
  workouts: ParsedWorkout[];
}

export interface CopyWeekResponse {
  source: CopyWeekSource & { id: string; name: string };
  candidates: CopyWeekCandidate[];
  /** The next four plan weeks after the source week. */
  weeks: string[];
  today: string;
  /** A copy into the week that is running leaves its passed days as they were. Said only by a server that does it. */
  keepsPassedDays: true;
  /** Item 142: the messages of a copy to more than one trainee wait for an approval; 'unread' = not known. Not there = they do not. */
  messageApproval?: 'needed' | 'unread';
}

/** The trainee card: "<coach> עדכן את הקצבים שלך". */
export interface PaceUpdateCard {
  coachName: string | null;
  createdAt: string;
  fromWeek: string;
  direction: 'faster' | 'slower';
  /** "4 מ־5 האחרונים" of the kind that moved most. */
  moved: number;
  of: number;
  kinds: Array<{ kind: PaceKind; fromSec: number; toSec: number }>;
}
