import { addDaysToDateStr, israelNow, israelToday, planWeekStartOf } from '@/lib/utils';
import { DEADLINE_PUBLISH, LATE_PUBLISH_HOURS } from './constants';
import type { MessageApproval } from './message-approval';
import { israelWallToUtc } from './schedule';

// Item 145 (Ofer, 28.12): the coming week's plan is entered by Saturday 14:00. The rules alone, no reads (./deadline-server.ts).
// Every hour here is Israel's.

export const DEADLINE_FEATURE = 'coach_plan_deadline' as const;
/** Friday: the coaches' push, and their card from here on. */
export const REMIND_HOUR = 12;
/** Saturday: entered by. */
export const DUE_HOUR = 14;
/** Where "no plan this week" is kept: a slot of the week's own changes (lib/week-setup, `week_notif_overrides`). */
export const OFF_SLOT = 'planDeadline';

export interface Window { week: string; deadline: string; usual: string; late: boolean; /** Before Friday 12:00: only the managers' card. */ early: boolean }

/** Friday and Saturday, about the Sunday after them. Null on any other day. */
export function deadlineWindow(now: Date): Window | null {
  const { weekday, hour } = israelNow(now);
  if (weekday !== 5 && weekday !== 6) return null;
  const week = addDaysToDateStr(planWeekStartOf(israelToday(now)), 7);
  const deadline = israelWallToUtc(addDaysToDateStr(week, -1), DUE_HOUR);
  return {
    week, deadline, usual: israelWallToUtc(addDaysToDateStr(week, DEADLINE_PUBLISH.weekday - 7), DEADLINE_PUBLISH.hour),
    late: now.getTime() >= Date.parse(deadline), early: weekday === 5 && hour < REMIND_HOUR,
  };
}

/** `out`: published. `timed`: goes out by itself at `at`. `draft`: begun, and nothing sends it. Only the first two are "entered". */
/** `lost`: a draft that had an hour, until a save took it off (an app before the switch does that on every save). */
export interface Entry { state: 'out' | 'timed' | 'draft' | 'none'; at: string | null; lost?: true }
export const isEntered = (e: Entry): boolean => e.state === 'out' || e.state === 'timed';

export interface VersionLine { state: string; publish_at: string | null; source?: { lostHour?: string; timedFor?: string } | null }
/** `planStatus`: of the week's plan rows, without those a runner or a race wrote (`manual`). */
export function entryOf(versions: VersionLine[], planStatus: Array<string | null>, given: readonly string[], now: Date): Entry {
  if (versions.some((v) => v.state === 'published') || planStatus.some((s) => !!s && given.includes(s))) return { state: 'out', at: null };
  // An hour that was missed: the clock does not send it any more, a person has to.
  const timed = versions.find((v) => v.state === 'scheduled' && Date.parse(v.publish_at ?? '') > now.getTime() - LATE_PUBLISH_HOURS * 3_600_000);
  if (timed) return { state: 'timed', at: new Date(timed.publish_at!).toISOString() };
  const begun = planStatus.length > 0 || versions.some((v) => v.state === 'draft' || v.state === 'scheduled' || v.state === 'unpublished');
  const lost = versions.some((v) => v.state === 'draft' && !!(v.source?.lostHour || v.source?.timedFor));
  return { state: begun ? 'draft' : 'none', at: null, ...(lost ? { lost: true as const } : {}) };
}

export interface Facts {
  week: string;
  off: boolean;
  club: Entry;
  /** Whose the packs' week is, by "who prepares the workouts". */
  clubOwners: string[];
  /** Every trainee who needs a week; `coachIds`: their coaches who are still staff. */
  trainees: Array<{ id: string; name: string; coachIds: string[]; entry: Entry; /** Of `coachIds`: who covers for a coach today, and their last day; null = runs the academy anyway (the push alone). */ byCover?: ReadonlyMap<string, string | null> }>;
  coachNames: Map<string, string>;
}
export interface Caller { id: string; admin: boolean; academyManager: boolean }

export interface MissingTrainee { id: string; name: string; draft: boolean; lost?: true }
export interface DeadlineCard {
  week: string;
  view: 'coach' | 'manager';
  deadline: string;
  /** Saturday 18:00: the hour a timed week is offered. */
  usual: string;
  late: boolean;
  off: boolean;
  /** May say "no plan this week". */
  mayOff: boolean;
  /** Nothing is missing. */
  done: boolean;
  /** The one hour everything that waits goes out at; null = none waits, or not all at one hour. */
  outAt: string | null;
  /** Switch `send_approval_gate`, put on by the route: a timed week goes out at its hour, its message only after an approval. */
  messageApproval?: MessageApproval;
  /** Null = not theirs. */
  club: Entry | null;
  /** The coach's own. Null = none, or the managers' card. */
  trainees: { done: number; total: number; missing: MissingTrainee[] } | null;
  /** The managers' card: a trainee of two coaches is under both. `missing`: who, once Saturday 14:00 passed. */
  coaches: Array<{ id: string; name: string; done: number; total: number; missing?: MissingTrainee[] }>;
  noCoach: number;
}

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, 'he');

/** What this person's home shows now, or null. */
export function cardFor(f: Facts, w: Window, me: Caller): DeadlineCard | null {
  const manager = me.admin || me.academyManager;
  if (!manager && (w.early || f.off)) return null;
  const club = me.admin || f.clubOwners.includes(me.id) ? f.club : null;
  const list = manager ? f.trainees : f.trainees.filter((t) => t.coachIds.includes(me.id));
  if (!club && !list.length) return null;
  const done = (!club || isEntered(club)) && list.every((t) => isEntered(t.entry));
  if (done && w.late && !f.off) return null;
  const hours = new Set([...(club ? [club] : []), ...list.map((t) => t.entry)].filter((e) => e.state === 'timed').map((e) => e.at));
  const count = (l: Facts['trainees']) => ({ done: l.filter((t) => isEntered(t.entry)).length, total: l.length });
  const missing = (l: Facts['trainees']): MissingTrainee[] => l.filter((t) => !isEntered(t.entry)).map((t) => ({ id: t.id, name: t.name, draft: t.entry.state === 'draft', ...(t.entry.lost ? { lost: true as const } : {}) })).sort(byName);
  const of = (id: string) => list.filter((t) => t.coachIds.includes(id));
  const coachIds = manager ? [...new Set(list.flatMap((t) => t.coachIds))] : [];
  return {
    week: w.week, view: manager ? 'manager' : 'coach', deadline: w.deadline, usual: w.usual, late: w.late, off: f.off, mayOff: me.admin, done,
    outAt: hours.size === 1 ? [...hours][0] : null, club,
    trainees: manager || !list.length ? null : { ...count(list), missing: missing(list) },
    coaches: coachIds.map((id) => ({ id, name: f.coachNames.get(id) ?? '', ...count(of(id)), ...(w.late ? { missing: missing(of(id)) } : {}) })).sort(byName),
    noCoach: manager ? list.filter((t) => !t.coachIds.length && !isEntered(t.entry)).length : 0,
  };
}

/**
 * Friday 12:00: each coach who still owes something, and how much. A manager is told only of what is theirs to enter.
 * `coverTo`: all of it is of a cover, whose last day this is. With one of their own in it, or the packs' week, there is none.
 */
export function whoOwes(f: Facts): Array<{ coachId: string; club: boolean; trainees: number; covers: number; coverTo?: string }> {
  if (f.off) return [];
  const missing = f.trainees.filter((t) => !isEntered(t.entry));
  const club = isEntered(f.club) ? [] : f.clubOwners;
  return [...new Set([...club, ...missing.flatMap((t) => t.coachIds)])]
    .map((coachId) => {
      const theirs = missing.filter((t) => t.coachIds.includes(coachId));
      const days = theirs.map((t) => t.byCover?.get(coachId));
      const coverTo = !club.includes(coachId) && days.every((d) => typeof d === 'string') ? [...days].sort().pop() : undefined;
      return { coachId, club: club.includes(coachId), trainees: theirs.length, covers: theirs.filter((t) => t.byCover?.has(coachId)).length, ...(coverTo ? { coverTo } : {}) };
    });
}
