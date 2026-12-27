// "כך זה ייראה בשעון": what a send would put on a Garmin, before it is sent (drawing madregot-watch-preview, P-33).
//
// Nothing here works a word out. Every line is read off the very workout the send builds (convertToGarminWorkout), from the
// same copies of the week the senders take, so the screen and the watch cannot say two things. The same reader is used on a
// workout that was already sent (workout_deliveries.workout_data), for "was / now" (lib/watch/changes).

import type { ParsedWorkout } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { withDayNote } from '@/lib/day-session/workout';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import type { GarminWorkout, GarminWorkoutStep, StoredPaceProfile } from '@/lib/garmin/types';
import { formatPace } from '@/lib/garmin/pace';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import type { PaceGroupKey } from '@/lib/plans/pace-group';
import { previewHints, stepAmount, type PreviewHint } from '@/lib/plans/watch-preview';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { firstOpenDay } from '@/lib/watch/local-day';

/** The app's switch and the routes': off = nobody is given a preview, and the app asks as it did before. */
export const PREVIEW_KEY = 'watch_send_preview' as const;

export interface SentLine {
  type: 'warmup' | 'interval' | 'rest' | 'recovery' | 'cooldown';
  /** "2 ק״מ", "400 מ׳", "1:30"; null = until the lap button. */
  duration: string | null;
  /** What the step says on the watch. */
  text?: string;
  /** The watch beeps outside of it ("3:47–3:53"). Only where a pace alarm really goes with the step. */
  band?: string;
}
export interface SentRepeat { repeat: number; lines: SentLine[] }
export type SentItem = SentLine | SentRepeat;
export const isRepeat = (i: SentItem): i is SentRepeat => 'repeat' in i;

export interface SentWorkout { name: string; items: SentItem[]; note?: string }
export interface PreviewSession extends SentWorkout { dayOfWeek: number; date: string; hints: PreviewHint[] }

/** One answer: the packs that get it, or the one trainee it is for. */
export interface PreviewCopy {
  packs?: Array<1 | 2 | 3>;
  athleteId?: string;
  name?: string;
  sessions: PreviewSession[];
}

const TYPES = new Set(['warmup', 'interval', 'rest', 'recovery', 'cooldown']);
const OUR_NOTE = 'Added by Madregot app';

const paceOf = (metersPerSecond: number) => formatPace(Math.round(1000 / metersPerSecond));

function lineOf(s: GarminWorkoutStep): SentLine {
  const key = s.stepType?.stepTypeKey;
  const end = s.endCondition?.conditionTypeKey;
  const value = Number(s.endConditionValue) || 0;
  const alarm = s.targetType?.workoutTargetTypeKey === 'pace.zone' && !!s.targetValueOne;
  const edges = alarm ? [s.targetValueOne!, s.targetValueTwo ?? s.targetValueOne!].map(paceOf) : [];
  return {
    type: (TYPES.has(key) ? key : 'interval') as SentLine['type'],
    duration: end === 'time' || end === 'distance' ? stepAmount(end, value) : null,
    ...(s.description ? { text: s.description } : {}),
    ...(alarm ? { band: edges[0] === edges[1] ? edges[0] : `${edges[0]}–${edges[1]}` } : {}),
  };
}

/** A Garmin workout in the app's words. Null for a row that holds none (a queued send, an Apple watch's). */
export function readSent(raw: unknown): SentWorkout | null {
  const g = raw as Partial<GarminWorkout> | null;
  const steps = g?.workoutSegments?.flatMap((x) => x.workoutSteps ?? []);
  if (!g || !steps?.length) return null;
  return {
    name: String(g.workoutName ?? ''),
    items: steps.map((s): SentItem => (s.type === 'RepeatGroupDTO'
      ? { repeat: Number(s.numberOfIterations ?? s.endConditionValue) || 1, lines: (s.workoutSteps ?? []).map(lineOf) }
      : lineOf(s))),
    ...(g.description && g.description !== OUR_NOTE ? { note: g.description } : {}),
  };
}

export interface SendAs { profile: StoredPaceProfile; paceTarget: boolean; note: boolean }

/** The sessions of one watch, as they would go: no rest rows, and no day that is behind. */
export function sessionsAsSent(workouts: ParsedWorkout[], weekStart: string, as: SendAs, open: string = firstOpenDay()): PreviewSession[] {
  return workouts.filter(hasSteps).flatMap((w) => {
    const date = planDayKey(weekStart, w.dayOfWeek);
    const sent = date >= open ? readSent(convertToGarminWorkout(w, as.profile, { paceTarget: as.paceTarget, note: as.note })) : null;
    return sent ? [{ dayOfWeek: w.dayOfWeek, date, ...sent, hints: previewHints(w) }] : [];
  });
}

const MOST_WORKOUTS = 21;
const MOST_STEPS = 60;

/**
 * The workouts of a week from a request body. Only the shape is checked: what a send would take is previewed as the send
 * takes it. A string is the 400.
 */
export function readPreviewWorkouts(v: unknown): ParsedWorkout[] | string {
  if (!Array.isArray(v) || v.length > MOST_WORKOUTS) return `workouts must be a list of at most ${MOST_WORKOUTS}`;
  const isSteps = (x: unknown, depth: number): boolean => Array.isArray(x) && x.length <= MOST_STEPS
    && x.every((s) => !!s && typeof s === 'object' && (s.repeatSteps == null || (depth < 2 && isSteps(s.repeatSteps, depth + 1))));
  for (const w of v as Array<Partial<ParsedWorkout> | null>) {
    if (!w || typeof w.name !== 'string' || !Number.isInteger(w.dayOfWeek) || w.dayOfWeek! < 0 || w.dayOfWeek! > 6) return 'a workout needs a name and a day';
    if (w.steps != null && !isSteps(w.steps, 0)) return 'steps must be a list of steps';
  }
  return (v as ParsedWorkout[]).map((w) => ({ ...w, steps: w.steps ?? [] }));
}

const PACKS: Array<[1 | 2 | 3, PaceGroupKey]> = [[1, 'group1'], [2, 'group2'], [3, 'group3']];
export type PackProfiles = Partial<Record<PaceGroupKey, StoredPaceProfile>>;

/** Packs whose watches get the same are one answer, so a screen has something to choose only when they differ. */
function together(of: (key: PaceGroupKey) => PreviewSession[]): PreviewCopy[] {
  const out: Array<PreviewCopy & { as: string }> = [];
  for (const [n, key] of PACKS) {
    const sessions = of(key);
    const as = JSON.stringify(sessions);
    const same = out.find((c) => c.as === as);
    if (same) same.packs!.push(n);
    else out.push({ packs: [n], sessions, as });
  }
  return out.map((c) => ({ packs: c.packs, sessions: c.sessions }));
}

/** A club week from the plan builder: the steps of plan-builder/server.ts pushToAthletes. No alarms, and no note. */
export function clubWeekPreview(body: { workouts: ParsedWorkout[] }, weekStart: string, profiles: PackProfiles, open?: string): PreviewCopy[] {
  const packs = splitIntoGroups({ workouts: normalizeWorkoutParts(body).workouts });
  return together((k) => sessionsAsSent(withGroupPaces(packs[k].workouts, packs), weekStart, { profile: profiles[k] ?? {}, paceTarget: false, note: false }, open));
}

/** A one-day session: the steps of day-session/watch.ts startDaySessionSend. No alarms; the coach's note goes. */
export function dayPreview(s: { date: string; title: string; steps: ParsedWorkout['steps']; description?: string | null }, profiles: PackProfiles, open?: string): PreviewCopy[] {
  const dayOfWeek = new Date(`${s.date}T12:00:00Z`).getUTCDay();
  const sunday = new Date(`${s.date}T12:00:00Z`);
  sunday.setUTCDate(sunday.getUTCDate() - dayOfWeek);
  const weekStart = sunday.toISOString().slice(0, 10);
  const base = normalizeWorkoutParts({ workouts: [{ dayOfWeek, name: s.title || 'אימון', steps: s.steps }] }).workouts;
  const packs = splitIntoGroups({ workouts: base });
  return together((k) => {
    const own = withGroupPaces(normalizeWorkoutParts({ workouts: packs[k]?.workouts ?? base }).workouts, packs);
    return sessionsAsSent(withDayNote(own, s), weekStart, { profile: profiles[k] ?? {}, paceTarget: false, note: true }, open);
  });
}

/** What is not the same in the two, in order: the start and the end they share are left out. */
export function changedItems(was: SentItem[], now: SentItem[]): { was: SentItem[]; now: SentItem[] } {
  const same = (a: SentItem | undefined, b: SentItem | undefined) => JSON.stringify(a) === JSON.stringify(b);
  if (was.length === now.length) {
    const at = was.map((_, i) => i).filter((i) => !same(was[i], now[i]));
    return { was: at.map((i) => was[i]), now: at.map((i) => now[i]) };
  }
  let head = 0;
  while (head < was.length && head < now.length && same(was[head], now[head])) head++;
  let tail = 0;
  while (tail < was.length - head && tail < now.length - head && same(was[was.length - 1 - tail], now[now.length - 1 - tail])) tail++;
  return { was: was.slice(head, was.length - tail), now: now.slice(head, now.length - tail) };
}
