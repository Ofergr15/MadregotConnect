/**
 * The coach tools for a set of trainees: reads (coach-tools-server.ts) → decisions
 * (coach-tools.ts) → the payload. Server-only. One function so the home's list and the
 * pace-update route agree on what the suggestion IS: the route recomputes it rather than
 * trusting numbers the phone sends back.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import type { ParsedWorkout } from '@/lib/ai/types';
import { loadTrainees, loadTraineeWeeks } from './book-server';
import type { ZoneOverrides } from './pace-kinds';
import { ZONE_INTENSITY, resolveIntensity } from './library';
import {
  activeAdjust, copyWeek, detectMissed, detectPaceSuggestion, gatePaceSuggestion, isMissedDecided, isPaceSnoozed, missedKey, pickNote,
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
    console.error(`coach-tools: ${part} not read:`, err);
    if (!missing.includes(part)) missing.push(part);
    return null;
  });
  const [basis, decided, notesRead, nextWeeks, thisWeeks, open] = await Promise.all([
    loadTestBasis(supabase, ids),
    loadDecisions(supabase, ids),
    orMissing('notes', loadNotes(supabase, ids, new Date(now.getTime() - 14 * 86_400_000).toISOString())),
    orMissing('nextWeek', loadTraineeWeeks(supabase, ids, nextWeek, { orThrow: true })),
    // Who trains this week decides whose empty next week is worth saying, so it is the same part.
    orMissing('nextWeek', loadTraineeWeeks(supabase, ids, thisWeek, { orThrow: true })),
    loadOpenPaceUpdates(supabase, ids, { now }),
  ]);
  const thresholds = Object.fromEntries(ids.map(id => [id, basis[id]?.thresholdSec ?? null]));
  const evidence = await loadEvidence(supabase, ids, thresholds, today);
  const decisions = decided.rows;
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
    const sug = detectPaceSuggestion({
      athleteId: id,
      name: nameOf.get(id) ?? '',
      basisTestDate: b.testDate,
      since: active.fromWeek,
      sessions: evidence[id]?.paceSessions ?? [],
      fallbackCurrent: zoneCurrent(b.thresholdSec, active.adjust),
    });
    if (sug) found.push({ id, sug, testDate: b.testDate, zones: active.adjust.zones });
  }
  // The readiness gate (spec §3.6), read only for the trainees with a suggestion — usually
  // none or one, so the home pays nothing for it on most days. Before the snooze check: a
  // held suggestion is listed as held whatever was decided about it.
  const need = found.map(f => f.id).filter(id => !opts.readiness?.[id]);
  const readiness: Record<string, ReadinessRead> = {
    ...(opts.readiness ?? {}),
    ...(need.length ? await loadReadinessInputs(supabase, need, today, { write: opts.write ?? true }) : {}),
  };
  const pace: PaceSuggestionPayload[] = [];
  const paused: PausedPacePayload[] = [];
  for (const { id, sug, testDate, zones, left } of found) {
    const read = readiness[id];
    const gated = read && !left ? gatePaceSuggestion(sug, read.inputs.gate) : { held: false as const, suggestion: sug };
    if (gated.held) {
      paused.push({ athleteId: id, name: sug.name, reasons: gated.reasons });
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
  for (const id of ids) {
    const weeks = evidence[id]?.weeks ?? [];
    const found = detectMissed(weeks, today);
    if (!found || noData.has(id)) continue;
    if (isMissedDecided(decisions, id, found.weekStart)) continue;
    const week = weeks.find(w => w.weekStart === found.weekStart);
    const targetWeek = addDaysToDateStr(found.weekStart, 7);
    const note = pickNote(notes[id] ?? [], addDaysToDateStr(found.weekStart, -3));
    let targetKm: number | null = null, lightKm: number | null = null, missedKm: number | null = null;
    if (opts.withMissedKm !== false) {
      const T = thresholds[id];
      const [target, missedPlan] = await Promise.all([
        loadTraineeWeeks(supabase, [id], targetWeek),
        loadTraineeWeeks(supabase, [id], found.weekStart),
      ]);
      const targetWorkouts = target[id]?.workouts ?? [];
      const missedWorkouts = missedPlan[id]?.workouts ?? [];
      targetKm = km(targetWorkouts, T, id);
      missedKm = km(missedWorkouts, T, id);
      const base = targetWorkouts.length ? targetWorkouts : missedWorkouts;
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
    today, thisWeek, nextWeek, stored: decided.stored, pace, paused, missed, emptyNext, strips,
    // In a fixed order, not the order the reads failed in.
    ...(missing.length ? { missing: (['notes', 'nextWeek'] as const).filter(p => missing.includes(p)) } : {}),
    context: { basis, decisions, stored: decided.stored },
  };
}
