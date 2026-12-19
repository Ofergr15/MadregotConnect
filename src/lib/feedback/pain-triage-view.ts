/**
 * The web screen's half of GET /api/coach/pain-triage (TP #7, F-11): pure shaping only.
 * Pain reports are named health data — this file adds nothing to what the route sent,
 * and the screen shows only these fields: the runner's name, the body area, side,
 * severity, effect, the triage state and its three flags, and how old the report is.
 * No note and no message body (the route sends no thread; the note stays on the detail).
 */

import type { TriagePayload, TriageItem } from './pain-triage-server';
import type { TriageState } from './pain-triage';

export type { TriagePayload, TriageItem } from './pain-triage-server';

/** The chips, in the order drawn: staff's turn first, then each state, then everything. */
export type TriageChip = 'all' | 'needsReply' | TriageState;
export const TRIAGE_CHIPS: readonly TriageChip[] = ['all', 'needsReply', 'new', 'runner_waiting', 'seen', 'answered', 'withdrawn'];

export function triageKey(chip: TriageChip): string {
  return chip === 'all' ? '/api/coach/pain-triage' : `/api/coach/pain-triage?state=${chip}`;
}

/** A chip's count from the route's counts (always over the whole list, whatever the filter). */
export function chipCount(counts: TriagePayload['counts'] | undefined, chip: TriageChip): number {
  if (!counts) return 0;
  if (chip === 'all') return counts.new + counts.runner_waiting + counts.seen + counts.answered + counts.withdrawn;
  return counts[chip] ?? 0;
}

/**
 * The list in two parts, in the route's order (it already sorts staff's turn first):
 * the reports waiting on staff, then the rest.
 */
export function splitTriage(items: TriageItem[]): { waiting: TriageItem[]; rest: TriageItem[] } {
  return { waiting: items.filter((i) => i.triage.needsReply), rest: items.filter((i) => !i.triage.needsReply) };
}

/** The three flags drawn as badges, most urgent first. */
export function triageBadges(t: TriageItem['triage']): Array<'escalated' | 'severe' | 'worsening'> {
  return (['escalated', 'severe', 'worsening'] as const).filter((k) => t[k]);
}

export const PAIN_AREA_KEYS = [
  'foot', 'ankle', 'achilles', 'shin', 'calf', 'knee', 'hamstring', 'quad',
  'hip', 'groin', 'glute', 'lower_back', 'upper_back', 'shoulder', 'other',
] as const;

/** The i18n key of an area, or null for a value this screen has no words for (the route's Hebrew label is used). */
export function areaKey(area: string): string | null {
  return (PAIN_AREA_KEYS as readonly string[]).includes(area) ? area : null;
}

/** Where the row goes: the existing pain report detail (/coach/pain/<id>, Q-103). */
export function detailHref(id: string): string {
  return `/coach/pain/${encodeURIComponent(id)}`;
}

/** 404 = the flag is off for this caller. */
export function triageErrorKey(status: number | undefined): 'off' | 'staffOnly' | 'failed' {
  if (status === 404) return 'off';
  if (status === 401 || status === 403) return 'staffOnly';
  return 'failed';
}
