import type { JourneyPerson } from '@/lib/onboarding/journey';
import { israelToday } from '@/lib/utils';
import { israelWallToUtc } from '@/lib/plan-builder/schedule';

/**
 * Owner 13.12 F2 — מצטרפים: everyone counted at the top can be opened and reminded.
 *
 * The joiners screen (native JoinersScreen, the PWA's /dashboard/onboarding-funnel) counts everybody on the
 * way in at the top — four steps over the club lane — but its lists only held who was stuck and who waited
 * for approval, so the number at the top was bigger than the lists under it. This is the list behind the
 * number: every club person still on the way in, grouped by the same four steps the native hero draws, each
 * with their stage and the one reminder that stage already has.
 *
 * Pure. The read (lib/onboarding/journey-load.ts, the funnel's own) and the sends live in in-progress-server.ts.
 * Flag `joiners_in_progress`; contract docs/native-contracts/joiners-in-progress.md.
 *
 * U21 youth closed world (lib/youth/world.ts): youth and adults never share a list — each gets its own,
 * and a reminder is always one named person, never a list.
 */

export const JOINERS_IN_PROGRESS_FEATURE = 'joiners_in_progress' as const;

/** The four steps on the way in (club lane), in order — the native JoinStep, so both apps count alike. */
export type JoinStep = 'approve' | 'app' | 'watch' | 'firstRun';
export const JOIN_STEPS: readonly JoinStep[] = ['approve', 'app', 'watch', 'firstRun'];

/** The funnel's club stage → step. null = done (no stage) or a stage this does not know (never guessed). */
export function stepOf(stage: string | null): JoinStep | null {
  switch (stage) {
    case 'requested': case 'approved': return 'approve';
    case 'link': case 'installed': case 'logged_in': case 'push': return 'app';
    case 'watch': return 'watch';
    case 'active': return 'firstRun';
    default: return null;
  }
}

/**
 * The reminder each stage already has — nothing new is written to anybody:
 *  - `join_link`: approved, never opened the link → the approval mail again (POST /api/admin/registrations/resend).
 *    Not for a Strava sign-in, which has no link to open.
 *  - `entry_nudge`: everything after that, for a person with a row → the entry reminder
 *    (POST /api/admin/entry-queue/nudge: push, email when there is no device).
 *  - null: waiting for approval is the staff's step, not the joiner's — there is nobody to remind.
 */
export type Reminder = 'entry_nudge' | 'join_link';

export function reminderFor(p: Pick<JourneyPerson, 'at' | 'athleteId' | 'requestId' | 'strava'>): Reminder | null {
  const step = stepOf(p.at);
  if (!step || step === 'approve') return null;
  if (p.at === 'link' && p.requestId && !p.strava) return 'join_link';
  return p.athleteId ? 'entry_nudge' : null;
}

export type World = 'adult' | 'youth';

export interface InProgressPerson {
  /** The funnel's person key: the athlete id, else `req:<signup request id>`. POST /remind takes this. */
  key: string;
  name: string;
  athleteId: string | null;
  /** The funnel's club stage (`requested` … `active`). */
  stage: string;
  step: JoinStep;
  stuck: boolean;
  /** When they reached this stage, and how long ago (hours). */
  waitingSince: string;
  waitingHours: number;
  startedAt: string;
  /** What POST /api/admin/joiners/remind would send; null = nothing to send at this stage. */
  reminder: Reminder | null;
  /** A reminder already went to them today (Israel day), from here or the entry queue. */
  remindedToday: boolean;
}

export interface StepList { step: JoinStep; count: number; stuck: number; people: InProgressPerson[] }
export interface WorldList { world: World; total: number; steps: StepList[] }
export interface InProgressBoard { total: number; lists: WorldList[] }

/** Today's reminders, as read from the logs (in-progress-server.ts). */
/** `byMail`: those of `athletes` whose reminder today was a mail, not a push. */
export interface RemindedToday { athletes: ReadonlySet<string>; requests: ReadonlySet<string>; byMail?: ReadonlySet<string> }
export const NOBODY_REMINDED: RemindedToday = { athletes: new Set(), requests: new Set() };

export function wasRemindedToday(p: Pick<JourneyPerson, 'athleteId' | 'requestId'>, r: RemindedToday): boolean {
  return (!!p.athleteId && r.athletes.has(p.athleteId)) || (!!p.requestId && r.requests.has(p.requestId));
}

/** Longest at the stage first, then by name — the native board's order. */
const byWait = (a: InProgressPerson, b: InProgressPerson) =>
  b.waitingHours - a.waitingHours || a.name.localeCompare(b.name, 'he');

/** One person on the board, or null when they are not on the way in (done, or a stage nobody knows). */
export function toInProgress(p: JourneyPerson, reminded: RemindedToday): InProgressPerson | null {
  const step = stepOf(p.at);
  if (!step || !p.at) return null;
  return {
    key: p.key, name: p.name, athleteId: p.athleteId, stage: p.at, step, stuck: p.stuck,
    waitingSince: p.waitingSince, waitingHours: p.waitingHours, startedAt: p.startedAt,
    reminder: reminderFor(p), remindedToday: wasRemindedToday(p, reminded),
  };
}

/** A person is youth by their athlete row only (no row = not youth: a request has no minor flag). */
export const worldOf = (p: Pick<JourneyPerson, 'athleteId'>, youth: ReadonlySet<string>): World =>
  p.athleteId && youth.has(p.athleteId) ? 'youth' : 'adult';

function stepLists(people: InProgressPerson[]): StepList[] {
  return JOIN_STEPS.map((step) => {
    const at = people.filter((x) => x.step === step).sort(byWait);
    return { step, count: at.length, stuck: at.filter((x) => x.stuck).length, people: at };
  });
}

/**
 * The board: the club lane's people on the way in, per world, per step. `total` (and each list's) is exactly
 * the people listed — the count at the top is the sum of the lists under it. The adult list is always
 * there; the youth list only when somebody youth is on the way in.
 */
export function inProgressBoard(club: JourneyPerson[], youth: ReadonlySet<string>, reminded: RemindedToday = NOBODY_REMINDED): InProgressBoard {
  const byWorld: Record<World, InProgressPerson[]> = { adult: [], youth: [] };
  for (const p of club) {
    if (p.lane !== 'club') continue;
    const row = toInProgress(p, reminded);
    if (row) byWorld[worldOf(p, youth)].push(row);
  }
  const lists: WorldList[] = [{ world: 'adult', total: byWorld.adult.length, steps: stepLists(byWorld.adult) }];
  if (byWorld.youth.length) lists.push({ world: 'youth', total: byWorld.youth.length, steps: stepLists(byWorld.youth) });
  return { total: byWorld.adult.length + byWorld.youth.length, lists };
}

/** 00:00 Israel today, as UTC ISO — the rate limit's day starts here, not at UTC midnight. */
export function israelDayStartIso(now: Date = new Date()): string {
  return israelWallToUtc(israelToday(now), 0);
}
