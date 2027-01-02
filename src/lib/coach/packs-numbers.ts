/**
 * RR-24 (Ofer, 24.12): the academy manager's view of the packs. EVERY pack, as numbers and
 * the planned week, and nobody in it: no name, no id, no photo, no activity, no pain, no
 * attendance of a person.
 *
 * The answer is built here field by field from pack-level values. It never starts from the
 * coach's answer (packs-overview) with fields taken out, so a field added there does not
 * reach the manager by itself. Not even the pack's database id or its free-text name is in
 * it: a pack is "pack-1" / "Group 1" (resolveGroup), and a group that is not one of the
 * three packs is left out.
 *
 * From Saturday 20:00 the week shown is the next one (getDisplayWeekStart). Until it begins, Sunday in
 * Israel, nothing in it can be done: what counts "done" is null, "do not show", never a 0.
 *
 * Under PACK_MIN_MEMBERS members a pack has no numbers at all, its size included.
 */
import type { PackWeekAggregate } from '@/lib/club/pack-week';
import { PACK_MIN_MEMBERS } from '@/lib/club/pack-week';
import { fourthDayPace, fourthField, overviewDays, stepPaceText, type PackPaces, type SessionPaces } from '@/lib/coach/packs-overview';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { listOfIndex, resolveGroup } from '@/lib/utils';

export interface PlannedDay {
  dayOfWeek: number;
  date: string;
  /** The planned session's own name ("טמפו"). */
  name: string;
  paceText: string | null;
  /** Each pack's own pace (packs-overview `PackPaces`): paces of the plan, nobody's running. */
  packPaces?: PackPaces;
  /** The fourth pack's own pace, only when one is written (packs-overview). */
  fourthPace?: string;
  steps: Array<{ name: string; paceText: string | null; packPaces?: PackPaces; fourthPace?: string }>;
}

/** The pack's plan week in totals (lib/club/pack-week has each definition). */
export interface PackNumbers {
  /** Due so far, not the whole week's; null, like everything done, before the week begins. */
  sessionsPlanned: number | null;
  sessionsDone: number | null;
  sessionsDonePct: number | null;
  kmPlanned: number | null;
  kmDone: number | null;
  kmDonePct: number | null;
  /** How many members ran at least once in the plan week. */
  ranThisWeek: number | null;
  /** How many ran today; null when the week shown is not the current one. */
  ranToday: number | null;
  /** Six plan weeks, oldest first, the shown week last. */
  trend: Array<{ weekStart: string; kmPlanned: number; kmDone: number | null; donePct: number | null }>;
}

export interface PackNumbersRow {
  /** "pack-1".."pack-4": a key for lists. Not a database id. */
  id: string;
  /** 1-4 (resolveGroup). */
  index: number;
  displayName: string;
  hex: string;
  /** Under 4 members: `memberCount` and `numbers` are null. */
  hidden: boolean;
  memberCount: number | null;
  numbers: PackNumbers | null;
  /** The pack's own planned week. */
  days: PlannedDay[];
}

export interface PacksNumbers {
  view: 'numbers';
  weekStart: string;
  hasPlan: boolean;
  /** The club's planned week, every pack's pace in each step. */
  days: PlannedDay[];
  packs: PackNumbersRow[];
}

const flat = (steps: WorkoutStep[]): WorkoutStep[] => steps.flatMap((s) => (s.repeatSteps?.length ? flat(s.repeatSteps) : [s]));

function plannedDay(w: ParsedWorkout, weekStart: string, own: SessionPaces): PlannedDay {
  const steps = flat(w.steps || []).map((s, i) => ({ name: String((s as { name?: string }).name ?? s.type ?? ''), paceText: stepPaceText(s), packPaces: own.steps?.[i] }));
  const paces = [...new Set(steps.map((s) => s.paceText).filter((p): p is string => !!p))];
  return { dayOfWeek: w.dayOfWeek, date: planDayKey(weekStart, w.dayOfWeek), name: w.name ?? '', paceText: paces.length ? paces.join(' · ') : null, packPaces: own.day, steps };
}

/** The fourth pack's own day: it runs pack 3's list, and says its own pace where one is written. As in the coaches' answer, in `paceText` alone. */
function fourthDay(w: ParsedWorkout, weekStart: string, p: SessionPaces): PlannedDay {
  const day = plannedDay(w, weekStart, {});
  const own = fourthDayPace(p);
  return own === undefined ? day : { ...day, paceText: own, steps: day.steps.map((s, k) => ({ ...s, paceText: p.steps ? p.fourth?.steps[k] ?? p.steps[k]?.[2] ?? null : s.paceText })) };
}

function numbersOf(w: PackWeekAggregate, today: string): PackNumbers {
  const begun = <T>(week: string, v: T): T | null => (week <= today ? v : null);
  return {
    sessionsPlanned: begun(w.week, w.sessionsPlanned), sessionsDone: begun(w.week, w.sessionsDone), sessionsDonePct: begun(w.week, w.sessionsDonePct),
    kmPlanned: w.kmPlanned, kmDone: begun(w.week, w.kmDone), kmDonePct: begun(w.week, w.kmDonePct),
    ranThisWeek: begun(w.week, w.ranThisWeek), ranToday: begun(w.week, w.ranToday),
    trend: (w.trend ?? []).map((t) => ({ weekStart: t.weekStart, kmPlanned: t.kmPlanned, kmDone: begun(t.weekStart, t.kmDone), donePct: begun(t.weekStart, t.donePct) })),
  };
}

export function buildPacksNumbers(input: {
  weekStart: string;
  /** Israel's calendar day. */
  today: string;
  plan: { parsed_workouts: unknown } | null;
  packs: Array<{ name: string | null; week: PackWeekAggregate | null }>;
}): PacksNumbers {
  const { club, byPack, paces } = overviewDays(input.plan?.parsed_workouts ?? null, input.weekStart);
  const seen = new Map<number, number>();
  const packs = input.packs
    .map((p) => ({ ...p, group: resolveGroup(p.name) }))
    .filter((p) => p.group.index >= 0)
    .sort((a, b) => a.group.index - b.group.index)
    .map(({ week, group }): PackNumbersRow => {
      const index = group.index + 1;
      const list = listOfIndex(group.index) ?? 1;
      const nth = (seen.get(index) ?? 0) + 1;
      seen.set(index, nth);
      const shown = !!week && !week.hidden && week.members >= PACK_MIN_MEMBERS;
      return {
        id: nth === 1 ? `pack-${index}` : `pack-${index}-${nth}`,
        index,
        displayName: group.displayName,
        hex: group.hex,
        hidden: !shown,
        memberCount: shown ? week.members : null,
        numbers: shown ? numbersOf(week, input.today) : null,
        days: byPack[list].map((w, i) => ({ w, own: paces[list][i] })).filter(({ w }) => Number.isInteger(w.dayOfWeek)).map(({ w, own }) => (index < 4 ? plannedDay : fourthDay)(w, input.weekStart, own))
          .sort((a, b) => a.dayOfWeek - b.dayOfWeek),
      };
    });
  return {
    view: 'numbers',
    weekStart: input.weekStart,
    hasPlan: !!input.plan,
    days: club.map((d) => ({
      dayOfWeek: d.dayOfWeek, date: d.date, name: d.name, paceText: d.paceText, packPaces: d.packPaces, ...fourthField(d.fourthPace),
      steps: d.steps.map((s) => ({ name: s.name, paceText: s.paceText, packPaces: s.packPaces, ...fourthField(s.fourthPace) })),
    })),
    packs,
  };
}
