/**
 * The track and the level the staff choose for an applicant, on the card (Ofer, 2027-01-01).
 *
 * An applicant has no track of their own: it is read everywhere from what they answered in the form
 * (`intake.focus`, and `intake.group` for the level). So the choice is written in the same two answers, in the form's own
 * words, and every list, mail and filter says it with no change. What the person wrote is kept once in `staffPlace`.
 *
 * Pure. The writes are in place-server.ts.
 */
import { isClubNumber } from './bands';
import { GROUP_DISPLAY } from './intake-display';
import { chosenTrack, trackFromForm, type AcademyTrack } from './online';

/** The form's own two options, word for word (app/academy-register). */
export const FOCUS_OF: Record<PlaceTrack, string> = {
  teams: 'שילוב של תכנית און ליין עם מפגשים פיזיים',
  online: 'רק תכנית אימון און ליין ומעקב',
};

export type PlaceTrack = 'teams' | 'online';
export const trackColumn = (t: PlaceTrack): AcademyTrack => (t === 'online' ? 'online' : 'frontal');

/** The form's option of each level. 4 is read, for whoever asked before 2.1.2027, and not chosen any more (isClubNumber). */
export const GROUP_OF: ReadonlyMap<number, string> = new Map(Object.entries(GROUP_DISPLAY).map(([text, d]) => [d.n, text]));

export interface StaffPlace {
  at: string;
  /** The athlete id of who chose last. */
  by: string | null;
  /** Here only when staff chose the track; `form` is what the person answered. */
  focus?: { form: string | null };
  group?: { form: string | null };
}

type Intake = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

export function staffPlaceOf(intake: unknown): StaffPlace | null {
  const p = intake && typeof intake === 'object' ? (intake as Intake).staffPlace : null;
  return p && typeof p === 'object' ? (p as StaffPlace) : null;
}

/** The level staff chose, or null: nobody chose, or the choice was cleared. */
export function staffLevelOf(intake: unknown): number | null {
  if (!staffPlaceOf(intake)?.group) return null;
  const said = text((intake as Intake).group);
  return [...GROUP_OF].find(([, option]) => option === said)?.[0] ?? null;
}

/** The level the person asked for in the form, also after staff chose another. */
export function askedLevelOf(intake: unknown): number | null {
  const kept = staffPlaceOf(intake)?.group;
  const said = kept ? text(kept.form) : intake && typeof intake === 'object' ? text((intake as Intake).group) : null;
  return [...GROUP_OF].find(([, option]) => option === said)?.[0] ?? null;
}

const placeTrack = (t: AcademyTrack | null): PlaceTrack | null => t && (t === 'online' ? 'online' : 'teams');

/** The track they asked for in the form, and the one staff chose: on the account (`column`), or on the card of whoever still waits. */
export function tracksOf(intake: unknown, column?: unknown): { asked: PlaceTrack | null; staff: PlaceTrack | null } {
  const kept = staffPlaceOf(intake)?.focus;
  const said = intake && typeof intake === 'object' ? trackFromForm((intake as Intake).focus) : null;
  return { asked: placeTrack(kept ? trackFromForm(kept.form) : said), staff: placeTrack(chosenTrack(column) ?? (kept ? said : null)) };
}

/** What is asked for: a missing key is left as it is, null clears. */
export interface PlaceChange { track?: PlaceTrack | null; level?: number | null }

export function parsePlace(body: { track?: unknown; level?: unknown } | null | undefined): PlaceChange | null {
  const out: PlaceChange = {};
  if (body?.track !== undefined) {
    if (body.track !== null && body.track !== 'teams' && body.track !== 'online') return null;
    out.track = body.track;
  }
  if (body?.level !== undefined) {
    if (body.level !== null && !(typeof body.level === 'number' && GROUP_OF.has(body.level) && !isClubNumber(body.level))) return null;
    out.level = body.level as number | null;
  }
  return Object.keys(out).length ? out : null;
}

export function withPlace(intake: unknown, change: PlaceChange, who: { at: string; by: string | null }): Intake {
  const base: Intake = intake && typeof intake === 'object' ? { ...(intake as Intake) } : {};
  const was = staffPlaceOf(base);
  const place: StaffPlace = { ...was, ...who };
  const set = (key: 'focus' | 'group', value: string | null) => {
    place[key] = was?.[key] ?? { form: text(base[key]) };
    if (value === null) delete base[key]; else base[key] = value;
  };
  if (change.track !== undefined) set('focus', change.track && FOCUS_OF[change.track]);
  if (change.level !== undefined) set('group', change.level === null ? null : GROUP_OF.get(change.level)!);
  return { ...base, staffPlace: place };
}

/** The form came again: its answers are new, and what staff chose stays chosen. */
export function keepStaffPlace(before: unknown, form: Intake): Intake {
  const place = staffPlaceOf(before);
  const { staffPlace: _never, ...out } = form;
  if (!place) return out;
  const kept: StaffPlace = { ...place };
  for (const key of ['focus', 'group'] as const) {
    if (!place[key]) continue;
    kept[key] = { form: text(form[key]) };
    const chosen = (before as Intake)[key];
    if (chosen === undefined) delete out[key]; else out[key] = chosen;
  }
  return { ...out, staffPlace: kept };
}
