import type { GroupedWeeklyPlans, ParsedWorkout } from '@/lib/ai/types';
import { planLinesCopy } from '@/lib/notifications/plan-lines-copy';
import { LINE_MAX, coachLinesOf, cutLine, slotKey, watchSentCopy, workoutLine } from '@/lib/notifications/watch-push-copy';
import { byDayAndPlace } from '@/lib/plans/day-order';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { clubPaceGroupOf, type PaceGroupKey, type PaceGroupSource } from '@/lib/plans/pace-group';
import { remapForAthlete, selectedSessions, sessionSlot } from '@/lib/plans/push-selection';
import type { PlanRunner } from '@/lib/plans/watch-status';
import { hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { activityLocalDateStr } from '@/lib/utils';

// 139d-N20: some days of a published week, or some people, sent to the watches from the week table. The route and the rules are the
// old planner's (POST /api/garmin/push-workouts, `batches`, `wholeWeek: false`): each person gets their own pack's copy. Pure; the
// screen is components/web-admin/WeekSend.

export const PACKS: PaceGroupKey[] = ['group1', 'group2', 'group3'];

export interface SendPerson { id: string; name: string; /** null = in none of the three packs: the club's week is not theirs. */ pack: PaceGroupKey | null; hasWatch: boolean }

/** The active runners, each in their pack. The App Review group is no pack. */
export function sendPeople(athletes: Array<{ id: string; name: string; status: string; group_id?: string | null; hasGarmin?: boolean }>, groups: PaceGroupSource[]): SendPerson[] {
  const review = new Set(groups.filter((g) => g.testOnly).map((g) => g.id));
  return athletes.filter((a) => a.status === 'active')
    .map((a) => ({ id: a.id, name: a.name, pack: a.group_id && review.has(a.group_id) ? null : clubPaceGroupOf(groups, a.group_id), hasWatch: a.hasGarmin === true }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface SendDay { day: number; date: string; names: string[]; /** It is over: not offered. */ past: boolean }

/** The days that have a workout for any pack. `today`: Israel's. */
export function sendDays(copies: GroupedWeeklyPlans, week: string, today: string): SendDay[] {
  const all = PACKS.flatMap((p) => copies[p].workouts.filter(hasSteps));
  return [...new Set(all.map((w) => w.dayOfWeek))].sort((a, b) => a - b).map((day) => {
    const date = planDayKey(week, day);
    return { day, date, names: [...new Set(all.filter((w) => w.dayOfWeek === day).map((w) => w.name))], past: date < today };
  });
}

export interface SendPlan {
  /** Who it goes to, and each one's days with a workout. */
  goes: Array<SendPerson & { days: number[] }>;
  noWatch: SendPerson[];
  /** Their pack has nothing on the chosen days. */
  noWorkout: SendPerson[];
  batches: Array<{ workouts: ParsedWorkout[]; athleteIds: string[] }>;
  /** One workout of one person to another day: which, and what that day has already. */
  move?: { what: string; from: number; to: number; holds: string[]; other: boolean };
}

/** What a choice comes to. Nothing chosen = nobody: there is no "everyone" here. */
export function planSend(copies: GroupedWeeklyPlans, people: SendPerson[], ids: ReadonlySet<string>, days: number[]): SendPlan {
  const chosen = people.filter((p) => ids.has(p.id) && p.pack);
  const out: SendPlan = { goes: [], noWatch: chosen.filter((p) => !p.hasWatch), noWorkout: [], batches: [] };
  for (const pack of PACKS) {
    const mine = chosen.filter((p) => p.pack === pack && p.hasWatch);
    const workouts = selectedSessions(copies[pack].workouts.filter(hasSteps), days);
    if (!mine.length) continue;
    if (!workouts.length) { out.noWorkout.push(...mine); continue; }
    const theirs = [...new Set(workouts.map((w) => w.dayOfWeek))];
    out.goes.push(...mine.map((p) => ({ ...p, days: theirs })));
    out.batches.push({ workouts, athleteIds: mine.map((p) => p.id) });
  }
  return out;
}

// ── One workout to another day, for one person. The old page's custom week (lib/plans/push-selection remapForAthlete): the workout keeps
// its key, so a run from the watch is still matched to it, and the copy on its own day goes (lib/garmin/push-week).

/** `key`: the workout's. `to`: the day it goes to, 0 = Sunday. */
export interface Move { id: string; key: string; to: number }

/** What was run in the week, by person. `free`: a run that is of no workout yet, so it may be the day's. */
export interface Ran { done: Set<string>; dates: Set<string>; free: Set<string> }

/** GET /api/plans/[planId]/matches. Null = not known, and then nothing is moved. */
export function ranOf(body: Record<string, unknown> | null): Ran | null {
  if (!body || body.matchesAvailable !== true || !Array.isArray(body.activities) || !Array.isArray(body.matches)) return null;
  const matches = (body.matches as Array<{ athlete_id: string; activity_id: string; workout_key: string | null }>).filter((m) => m.workout_key);
  const matched = new Set(matches.map((m) => m.activity_id));
  const runs = body.activities as Array<{ id: string; athlete_id: string; start_time: string }>;
  const at = (r: { athlete_id: string; start_time: string }) => `${r.athlete_id}:${activityLocalDateStr(r.start_time)}`;
  return { done: new Set(matches.map((m) => `${m.athlete_id}:${m.workout_key}`)), dates: new Set(runs.map(at)), free: new Set(runs.filter((r) => !matched.has(r.id)).map(at)) };
}

/** Why a workout, or a day, is not offered. */
export type Shut = 'past' | 'ran' | null;
export interface MoveSession { key: string; day: number; name: string; shut: Shut }

/** One person's workouts of the week: the ones of a day that is over, and the ones that were run, stay. */
export function moveSessions(copies: GroupedWeeklyPlans, p: SendPerson, week: string, today: string, ran: Ran): MoveSession[] {
  if (!p.pack) return [];
  return copies[p.pack].workouts.filter((w) => hasSteps(w) && w.workoutKey).sort(byDayAndPlace).map((w) => {
    const date = planDayKey(week, w.dayOfWeek);
    const shut = ran.done.has(`${p.id}:${w.workoutKey}`) || ran.free.has(`${p.id}:${date}`) ? 'ran' : date < today ? 'past' : null;
    return { key: w.workoutKey!, day: w.dayOfWeek, name: w.name, shut };
  });
}

const stands = (r: Pick<PlanRunner, 'days'> | undefined, day: number) => !!r && r.days[day] !== undefined && r.days[day] !== 'none' && r.days[day] !== 'failed';

export interface MoveDay { day: number; holds: string[]; /** Something of this week is on the watch that day, though their pack has nothing on it: it was moved there. */ other: boolean; shut: Shut }

/** The days one of their workouts may go to, and what is on each. Not a day that is over, nor one they ran on. */
export function moveDays(copies: GroupedWeeklyPlans, p: SendPerson, from: number, week: string, today: string, ran: Ran, runner: Pick<PlanRunner, 'days'> | undefined): MoveDay[] {
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== from).map((day) => {
    const date = planDayKey(week, day);
    const holds = p.pack ? copies[p.pack].workouts.filter((w) => hasSteps(w) && w.dayOfWeek === day).sort(byDayAndPlace).map((w) => w.name) : [];
    return { day, holds, other: !holds.length && stands(runner, day), shut: date < today ? 'past' : ran.dates.has(`${p.id}:${date}`) ? 'ran' : null };
  });
}

/** What a move comes to now. Nobody in `goes` = it can't be done any more. The day's own workout is not in the send, and so it stays. */
export function planMove(copies: GroupedWeeklyPlans, people: SendPerson[], move: Move, week: string, today: string, ran: Ran, runners: Array<Pick<PlanRunner, 'athleteId' | 'days'>>): SendPlan {
  const out: SendPlan = { goes: [], noWatch: [], noWorkout: [], batches: [] };
  const p = people.find((x) => x.id === move.id && x.pack);
  if (!p) return out;
  if (!p.hasWatch) return { ...out, noWatch: [p] };
  const one = moveSessions(copies, p, week, today, ran).find((s) => s.key === move.key);
  const day = one && moveDays(copies, p, one.day, week, today, ran, runners.find((r) => r.athleteId === p.id)).find((d) => d.day === move.to);
  const w = copies[p.pack!].workouts.find((x) => x.workoutKey === move.key);
  if (!one || one.shut || !day || day.shut || !w) return { ...out, noWorkout: [p] };
  return {
    ...out, goes: [{ ...p, days: [move.to] }], batches: [{ workouts: remapForAthlete([w], { [sessionSlot(w, 0)]: move.to }), athleteIds: [p.id] }],
    move: { what: w.name, from: one.day, to: move.to, holds: day.holds, other: day.other },
  };
}

// ── The coach's own line in the message (`notifyLines`): the route's limit and keys, and the route's own words around it.

export { LINE_MAX };
export interface Slot { key: string; day: number; names: string[]; /** What the message says of it without a line. */ auto: string }
/** As the route makes them of what it is sent. */
const asSent = (b: SendPlan['batches'][number]) => normalizeWorkoutParts({ workouts: b.workouts }).workouts;

/** The workouts of a send that can have a line, by day and place: one line for all the packs. */
export function lineSlots(batches: SendPlan['batches'], qualityDows: number[]): Slot[] {
  const by = new Map<string, Slot>();
  for (const w of batches.flatMap(asSent)) {
    const key = slotKey(w), was = by.get(key);
    if (!was) by.set(key, { key, day: w.dayOfWeek, names: [w.name], auto: workoutLine(w, 'he', { qualityDows }) });
    else if (!was.names.includes(w.name)) was.names.push(w.name);
  }
  return [...by.values()].sort((a, b) => a.day - b.day || a.key.localeCompare(b.key));
}

/** The lines that go with this send. */
export function linesFor(batches: SendPlan['batches'], typed: Record<string, string>): Record<string, string> {
  return Object.fromEntries(lineSlots(batches, []).flatMap(({ key }) => { const v = cutLine(typed[key] ?? ''); return v ? [[key, v]] : []; }));
}

/** Whose earlier copy the send takes the place of. `maybe`: a workout that moves is not on its own day, and may stand on another one since an earlier move. */
export interface Replaced { yes: Set<string>; maybe: Set<string> }
export function replacedFor(plan: SendPlan, runners: Array<Pick<PlanRunner, 'athleteId' | 'days'>>): Replaced {
  const out: Replaced = { yes: new Set(), maybe: new Set() };
  for (const p of plan.goes) {
    const r = runners.find((x) => x.athleteId === p.id);
    if ((plan.move ? [plan.move.from] : p.days).some((d) => stands(r, d))) out.yes.add(p.id);
    else if (plan.move && [0, 1, 2, 3, 4, 5, 6].some((d) => stands(r, d))) out.maybe.add(p.id);
  }
  return out;
}

export interface Message { title: string; body: string; names: string[] }
/** Each message of the send as it is read on the phone (in Hebrew), and who gets it. A `maybe` gets one of two, and both are here. */
export function messagesOf(plan: SendPlan, had: Replaced, lines: Record<string, string>, ctx: { week: string; today: string; qualityDows: number[] }): Message[] {
  const by = new Map<string, Message>();
  for (const b of plan.batches) {
    const sent = asSent(b);
    for (const id of b.athleteIds) {
      const name = plan.goes.find((p) => p.id === id)?.name ?? '';
      for (const updated of had.maybe.has(id) ? [false, true] : [had.yes.has(id)]) {
        const said = watchSentCopy('he', sent, { lines, qualityDows: ctx.qualityDows, weekStartDate: ctx.week, today: ctx.today, updated });
        const key = JSON.stringify(said);
        if (by.has(key)) by.get(key)!.names.push(name); else by.set(key, { ...said, names: [name] });
      }
    }
  }
  return [...by.values()];
}

/** The same when it waits for an approval: the club's fixed words, with the line in quotes. The approver reads these very words first. */
export function waitingMessagesOf(plan: SendPlan, had: Replaced, lines: Record<string, string>, ctx: { week: string; again: boolean }): Message[] {
  const by = new Map<string, Message>();
  for (const p of plan.goes) {
    const own = coachLinesOf(plan.batches.filter((b) => b.athleteIds.includes(p.id)).flatMap(asSent), lines);
    const said = planLinesCopy('he', { week: ctx.week, changed: ctx.again || had.yes.has(p.id), lines: own }), key = JSON.stringify(said);
    if (by.has(key)) by.get(key)!.names.push(p.name); else by.set(key, { ...said, names: [p.name] });
  }
  return [...by.values()];
}

/** What was sent, cut to these people and days: the same as planSend's batches as long as neither the week nor the packs changed. */
export function cutBatches(batches: SendPlan['batches'], ids: ReadonlySet<string>, days: number[]): SendPlan['batches'] {
  return batches.map((b) => ({ workouts: b.workouts.filter((w) => days.includes(w.dayOfWeek)), athleteIds: b.athleteIds.filter((id) => ids.has(id)) }))
    .filter((b) => b.workouts.length && b.athleteIds.length);
}

/**
 * A send that is on its way, kept in this tab until its answer is here. A lost answer, or the page loaded again in the middle, must
 * not end in a second send: it is looked up by this. Ids and times only.
 */
export interface SendMark { planId: string; startedAt: number; notify: boolean; /** It was one workout to another day. */ move?: Move; people: Array<{ id: string; days: number[]; /** When something was last sent to them before it. */ was: string | null }> }

const keyOf = (week: string) => `week-send:${week}`;
/** A send older than this is history: what is on the watches is read as it is. */
const KEEP_MS = 12 * 3_600_000;

export function keepMark(week: string, mark: SendMark | null): void {
  try {
    if (mark) sessionStorage.setItem(keyOf(week), JSON.stringify(mark)); else sessionStorage.removeItem(keyOf(week));
  } catch { /* no storage: the open page still holds it */ }
}
export function readMark(week: string, now = Date.now()): SendMark | null {
  try {
    const mark = JSON.parse(sessionStorage.getItem(keyOf(week)) ?? 'null') as SendMark | null;
    return mark && Array.isArray(mark.people) && now - mark.startedAt < KEEP_MS ? mark : null;
  } catch { return null; }
}

/** The route is stopped at 300 s: after this nothing more comes of a send. */
export const SEND_OVER_MS = 330_000;

/** 'unsure' = nothing new was seen for them, and an earlier copy of these days is there: not called failed, so it is not sent again by itself. */
export type Outcome = 'sent' | 'failed' | 'sending' | 'unsure';

/** What came of a send whose answer was lost, by the record of the sends (GET /api/plans/watch-status). */
export function outcomeOf(mark: SendMark, id: string, runners: Array<Pick<PlanRunner, 'athleteId' | 'days' | 'state' | 'at'>>, now = Date.now()): Outcome {
  const p = mark.people.find((x) => x.id === id)!;
  const r = runners.find((x) => x.athleteId === id);
  const over = now - mark.startedAt >= SEND_OVER_MS;
  const cells = p.days.map((d) => r?.days[d] ?? 'none');
  const there = cells.every((c) => c === 'ok' || c === 'waiting');
  if (!r || r.at === p.was) return !over ? 'sending' : there ? 'unsure' : 'failed';
  // A move that failed: what stands on that day is the day's own workout, or an earlier copy.
  if (there && mark.move && r.state === 'failed') return 'unsure';
  // Days may be finished one by one (lib/watch/new-first), and a day that waits its turn still shows its earlier copy.
  if (there) return p.days.length === 1 ? 'sent' : over ? 'unsure' : 'sending';
  if (cells.includes('failed') || r.state === 'failed') return 'failed';
  return over ? 'failed' : 'sending';
}
