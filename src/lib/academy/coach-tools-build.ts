/**
 * The coach tools for a set of trainees: reads (coach-tools-server.ts) → decisions
 * (coach-tools.ts) → the payload. Server-only. One function so the home's list and the
 * pace-update route agree on what the suggestion IS: the route recomputes it rather than
 * trusting numbers the phone sends back.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import type { ParsedWorkout } from '@/lib/ai/types';
import { errorCode } from '@/lib/errors/swallowed';
import { loadTrainees, loadTraineeWeeks } from './book-server';
import type { ZoneOverrides } from './pace-kinds';
import { ZONE_INTENSITY, resolveIntensity } from './library';
import {
  activeAdjust, copyWeek, detectMissed, detectPaceSuggestion, evidenceSince, gatePaceSuggestion, isMissedDecided, isPaceSnoozed, missedKey, pickNote,
  preselectMissed, type CoachDecision, type PaceKind, type PaceSuggestion,
} from './coach-tools';
import {
  loadDecisions, loadEvidence, loadNotes, loadTestBasis, type TestBasis,
} from './coach-tools-server';
import { approvedSuggestion, loadOpenPaceUpdates, type OpenPaceUpdate } from './pace-update-work';
import { loadNoDataIds } from './no-data-server';
import { loadReadinessInputs, type ReadinessRead } from './readiness-server';
import type {
  CoachToolsResponse, EmptyNextPayload, MissedPayload, PaceReadiness, PaceSuggestionPayload, PausedPacePayload, TraineeStrip,
} from './coach-tools-payload';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

const zone = (T: number, z: keyof typeof ZONE_INTENSITY) => {
  const { min, max } = resolveIntensity(T, ZONE_INTENSITY[z]);
  return Math.round((min + max) / 2);
};

/** Today's pace per kind straight from the test (plus the update in force), for kinds with no session. */
export function zoneCurrent(T: number, adjust: Partial<Record<PaceKind, number>>): Partial<Record<PaceKind, number>> {
  return {
    reps: zone(T, 'interval') + (adjust.reps ?? 0),
    tempo: zone(T, 'tempo') + (adjust.tempo ?? 0),
    easy: zone(T, 'easy') + (adjust.easy ?? 0),
  };
}

const km = (workouts: ParsedWorkout[], T: number | null, self: string) => {
  if (!workouts.length) return null;
  const copied = copyWeek({ workouts, sourceThresholdSec: T, targetThresholdSec: T, sameTrainee: true, mode: 'same' });
  void self;
  return Math.round(copied.reduce((s, c) => s + c.distanceM, 0) / 100) / 10;
};

export interface CoachToolsContext {
  basis: Record<string, TestBasis | null>;
  decisions: CoachDecision[];
  stored: boolean;
}

/** What the pace screen and C2 say about a suggestion that goes through. */
export function paceReadinessOf(read: ReadinessRead): PaceReadiness {
  const i = read.inputs;
  return {
    form: i.pmcToday?.form ?? null,
    bandKey: i.bandKey,
    rhrFlag: i.rhr.streak.flag,
    rhrKnown: !!i.rhr.range,
    pain: i.pain7,
    feelKey: i.feelFace != null ? `trainee.feel.faces.${i.feelFace}` : null,
    gender: read.gender,
  };
}

export async function buildCoachTools(supabase: Db, athleteIds: string[], opts: {
  now?: Date;
  withMissedKm?: boolean;
  /** False under view-as: the readiness read prices loads in memory and stores nothing. */
  write?: boolean;
  /** Readiness already read by the caller (C2), so it is not read twice. */
  readiness?: Record<string, ReadinessRead>;
  /** What this reader may see of a trainee's readiness, asked before the gate and the answer are made from it. */
  readinessFor?: (athleteId: string, read: ReadinessRead) => ReadinessRead;
} = {}): Promise<CoachToolsResponse & { context: CoachToolsContext }> {
  const now = opts.now ?? new Date();
  const today = israelToday(now);
  const thisWeek = planWeekStartOf(today);
  const nextWeek = addDaysToDateStr(thisWeek, 7);
  const trainees = (await loadTrainees(supabase, athleteIds)).filter(t => t.isAcademy && t.active);
  const ids = trainees.map(t => t.id);
  const nameOf = new Map(trainees.map(t => [t.id, t.name]));

  // Neither is worth the whole answer; an unread one is named, never told as "wrote nothing" or "has no plan".
  const missing: NonNullable<CoachToolsResponse['missing']> = [];
  const orMissing = <T>(part: 'notes' | 'nextWeek', p: Promise<T>) => p.catch((err: unknown) => {
    console.error(`coach-tools: ${part} not read:`, errorCode(err));
    if (!missing.includes(part)) missing.push(part);
    return null;
  });
  // Without the tests or the past decisions a suggestion would stand on other paces than the trainee's: what the coach set
  // by hand would be missing from it, and from the weeks its approval writes. No new one is made then, and it is said.
  const orWeeks = <T>(what: string, p: Promise<T>) => p.catch((err: unknown) => {
    console.error(`coach-tools: ${what} not read:`, errorCode(err));
    if (!missing.includes('weeks')) missing.push('weeks');
    return null;
  });
  const [basisRead, decided, notesRead, nextWeeks, thisWeeks, open, slowerWhenRose] = await Promise.all([
    orWeeks('tests', loadTestBasis(supabase, ids, { orThrow: true })),
    orWeeks('decisions', loadDecisions(supabase, ids, { orThrow: true })),
    orMissing('notes', loadNotes(supabase, ids, new Date(now.getTime() - 14 * 86_400_000).toISOString())),
    // A next week the coach took back is an empty one: the trainee has no plan in it.
    orMissing('nextWeek', loadTraineeWeeks(supabase, ids, nextWeek, { orThrow: true, skipTakenBack: true })),
    // Who trains this week decides whose empty next week is worth saying, so it is the same part.
    orMissing('nextWeek', loadTraineeWeeks(supabase, ids, thisWeek, { orThrow: true })),
    loadOpenPaceUpdates(supabase, ids, { now }),
    clubSwitchOn('pace_slower_when_hr_rose', supabase as never),
  ]);
  const basis: Record<string, TestBasis | null> = basisRead ?? {};
  const thresholds = Object.fromEntries(ids.map(id => [id, basis[id]?.thresholdSec ?? null]));
  const evidence = await loadEvidence(supabase, ids, thresholds, today, () => { if (!missing.includes('weeks')) missing.push('weeks'); });
  const decisions = decided?.rows ?? [];
  const stored = decided?.stored ?? false;
  const notes = notesRead ?? {};

  // ── Pace ──
  const found: Array<{ id: string; sug: PaceSuggestion; testDate: string; zones?: ZoneOverrides; left?: OpenPaceUpdate }> = [];
  for (const id of ids) {
    const b = basis[id];
    if (!b) continue;
    const active = activeAdjust(decisions.filter(d => d.athleteId === id), b.testDate);
    // An update some weeks did not get is listed until it is finished, with the change that was approved: whether
    // the runs since would still suggest it, how the trainee feels or a "not now" no longer matters to it.
    const left = open.find(o => o.athleteId === id && o.basisTestDate === b.testDate);
    if (left) {
      found.push({ id, sug: approvedSuggestion(left, nameOf.get(id) ?? '', b.testDate), testDate: b.testDate, zones: active.adjust.zones, left });
      continue;
    }
    if (!decided) continue;
    const sug = detectPaceSuggestion({
      athleteId: id,
      name: nameOf.get(id) ?? '',
      basisTestDate: b.testDate,
      since: evidenceSince(active),
      sessions: evidence[id]?.paceSessions ?? [],
      fallbackCurrent: zoneCurrent(b.thresholdSec, active.adjust),
      slowerWhenRose,
    });
    if (sug) found.push({ id, sug, testDate: b.testDate, zones: active.adjust.zones });
  }
  // The readiness gate (spec §3.6), read only for the trainees with a suggestion — usually
  // none or one, so the home pays nothing for it on most days. Before the snooze check: a
  // held suggestion is listed as held whatever was decided about it.
  const need = found.map(f => f.id).filter(id => !opts.readiness?.[id]);
  // Not read, or not all of it (`gateUnread`): nobody knows whom the gate would hold, so their faster paces stay out (a
  // slower one is never held), and the answer says that a trainee absent from `pace` is not "nothing to do". An app from before that part says there is no suggestion.
  const gateRead = need.length
    ? await loadReadinessInputs(supabase, need, today, { write: opts.write ?? true }).catch((err: unknown) => {
      console.error('coach-tools: readiness not read:', errorCode(err));
      return null;
    })
    : {};
  const readiness: Record<string, ReadinessRead> = { ...(opts.readiness ?? {}), ...(gateRead ?? {}) };
  const pace: PaceSuggestionPayload[] = [];
  const paused: PausedPacePayload[] = [];
  for (const { id, sug, testDate, zones, left } of found) {
    const whole = readiness[id];
    const read = whole && opts.readinessFor ? opts.readinessFor(id, whole) : whole;
    const gated = read && !left ? gatePaceSuggestion(sug, read.inputs.gate) : { held: false as const, suggestion: sug };
    if (gated.held) {
      paused.push({ athleteId: id, name: sug.name, reasons: gated.reasons });
      continue;
    }
    if (!left && (read ? read.gateUnread : !gateRead) && sug.kinds.some(k => k.direction === 'faster')) {
      if (!missing.includes('weeks')) missing.push('weeks');
      continue;
    }
    if (!left && isPaceSnoozed(decisions, id, testDate, now.getTime())) continue;
    pace.push({
      ...sug,
      ...(read ? { readiness: paceReadinessOf(read) } : {}),
      ...(left ? { unfinished: { action: left.action, fromWeek: left.fromWeek } } : {}),
      ...(zones ? { zones } : {}),
    });
  }

  // Nothing connected: nobody knows that they missed it.
  const noData = await loadNoDataIds(supabase, ids.filter(id => detectMissed(evidence[id]?.weeks ?? [], today)), today);

  // ── Missed ──
  const missed: MissedPayload[] = [];
  // The decisions not read: a missed week that was answered already is not asked about again (a second "light" cuts it twice).
  for (const id of decided ? ids : []) {
    const weeks = evidence[id]?.weeks ?? [];
    const found = detectMissed(weeks, today);
    if (!found || noData.has(id)) continue;
    if (isMissedDecided(decisions, id, found.weekStart)) continue;
    const week = weeks.find(w => w.weekStart === found.weekStart);
    const targetWeek = addDaysToDateStr(found.weekStart, 7);
    const note = pickNote(notes[id] ?? [], addDaysToDateStr(found.weekStart, -3));
    let targetKm: number | null = null, lightKm: number | null = null, missedKm: number | null = null;
    let kmUnread = false;
    if (opts.withMissedKm !== false) {
      const T = thresholds[id];
      const [target, missedPlan] = await Promise.all([
        orWeeks('the plan a missed week moves into', loadTraineeWeeks(supabase, [id], targetWeek, { orThrow: true, skipTakenBack: true })), // as missed-week writes it
        orWeeks('the plan of a missed week', loadTraineeWeeks(supabase, [id], found.weekStart, { orThrow: true })),
      ]);
      kmUnread = !target || !missedPlan;
      const targetWorkouts = target?.[id]?.workouts ?? [];
      const missedWorkouts = missedPlan?.[id]?.workouts ?? [];
      targetKm = km(targetWorkouts, T, id);
      missedKm = km(missedWorkouts, T, id);
      // The light week is made of the target week, and of the missed one only when the target is empty: not read is not empty.
      const base = targetWorkouts.length ? targetWorkouts : target ? missedWorkouts : [];
      if (base.length) {
        const light = copyWeek({ workouts: base, sourceThresholdSec: T, targetThresholdSec: T, sameTrainee: true, mode: 'light' });
        lightKm = Math.round(light.reduce((s, c) => s + c.distanceM, 0) / 100) / 10;
      }
    }
    missed.push({
      key: missedKey(id, found.weekStart),
      athleteId: id,
      name: nameOf.get(id) ?? '',
      weekStart: found.weekStart,
      targetWeek,
      rule: found.rule,
      missed: found.missed,
      planned: found.planned,
      sessions: week?.sessions ?? [],
      note: note ? { text: note.text, at: note.at, reason: note.reason } : null,
      preselect: preselectMissed(note?.reason ?? null),
      targetKm,
      lightKm,
      missedKm,
      ...(kmUnread ? { kmUnread: true as const } : {}),
    });
  }

  // ── Empty next week ──
  const empty = nextWeeks && thisWeeks ? ids.filter(id => (nextWeeks[id]?.workouts.length ?? 0) === 0) : [];
  const withThisWeek = ids.filter(id => (thisWeeks?.[id]?.workouts.length ?? 0) > 0);
  let emptyNext: EmptyNextPayload | null = null;
  if (empty.length && withThisWeek.length) {
    const most = (list: string[]) => [...list].sort((a, b) =>
      (thisWeeks?.[b]?.workouts.length ?? 0) - (thisWeeks?.[a]?.workouts.length ?? 0) || (nameOf.get(a) ?? '').localeCompare(nameOf.get(b) ?? ''))[0];
    const fromEmpty = empty.filter(id => withThisWeek.includes(id));
    emptyNext = {
      key: `copy:${nextWeek}:${[...empty].sort().join(',')}`,
      weekStart: nextWeek,
      trainees: empty.map(id => ({ id, name: nameOf.get(id) ?? '' })).sort((a, b) => a.name.localeCompare(b.name)),
      sourceId: (fromEmpty.length ? most(fromEmpty) : most(withThisWeek)) ?? null,
    };
  }

  // ── This week, per trainee ──
  const strips: TraineeStrip[] = ids.map(id => {
    const w = (evidence[id]?.weeks ?? []).find(x => x.weekStart === thisWeek);
    const sessions = w?.sessions ?? [];
    return {
      athleteId: id,
      name: nameOf.get(id) ?? '',
      planned: sessions.length,
      done: sessions.filter(s => s.color !== 'red' && s.color !== 'grey').length,
      colors: sessions.map(s => s.color),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));

  return {
    today, thisWeek, nextWeek, stored, pace, paused, missed, emptyNext, strips,
    // In a fixed order, not the order the reads failed in.
    ...(missing.length ? { missing: (['notes', 'nextWeek', 'weeks'] as const).filter(p => missing.includes(p)) } : {}),
    context: { basis, decisions, stored },
  };
}
