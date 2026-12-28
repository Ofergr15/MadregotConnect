import { isUnder21 } from '@/lib/athletes/injury-right';
import { isU21 } from '@/lib/academy/u21';
import { staffMaySeePain } from '@/lib/feedback/pain';
import { FEWEST_DAYS, readDays, type EasyDays } from './easy-week';

/**
 * THE STAFF PAGE OF SEVERAL EASY WEEKS (item 158), the pure half: who may open it, who can be on it, and the draft. It is not a pack: nobody's pack
 * changes, and each easy week is the one of lib/plans/easy-week.ts.
 */

/** On this page 3 or 4 runs a week, as drawn. The runner's own page allows 5. */
export const MOST_HERE = 4;
export const LONGEST_SEARCH = 60;
export const FOUND_AT_MOST = 20;

/** Club coaches and admins: whoever may see a club runner's pain. Not a pack leader, an academy coach, an academy manager or a runner. */
export const mayOpenInjuredPack = (caller: { athleteId?: string | null; isStaff: boolean; isSuperUser: boolean; role?: string | null; roles?: string[] | null }): boolean =>
  (caller.isStaff || caller.isSuperUser)
  && staffMaySeePain({ athleteId: caller.athleteId ?? null, isSuperUser: caller.isSuperUser, roles: caller.roles ?? (caller.role ? [caller.role] : []) }, { isAcademy: false, academyCoachIds: [] });

export interface PackPerson {
  id: string; name: string | null; status: string | null; is_academy: boolean | null; group_id: string | null; birth_date: string | null;
  is_youth?: boolean | null; role?: string | null; extra_roles?: unknown;
  availability?: unknown; availability_since?: string | null; academy_pause_reason?: unknown;
}

/** An active runner of a pack who is KNOWN to be 21 or older. No birth date = not known, and then they are on no list, with no word about why. */
export function canBeHere(p: PackPerson, today: string): boolean {
  if (p.is_academy === true || !p.group_id || p.status !== 'active') return false;
  return !!p.birth_date && !Number.isNaN(Date.parse(p.birth_date)) && !isU21(p) && !isUnder21(p, today);
}

/** 3 or 4 days, whole minutes. null = not that. */
export function readDaysHere(v: unknown): EasyDays | null {
  const days = readDays(v);
  const n = days ? Object.keys(days).length : 0;
  return days && n >= FEWEST_DAYS && n <= MOST_HERE ? days : null;
}

/**
 * The draft of the page's next publish, one app_settings row. `id` is new with every save: of two who write, the second is told. `own`: whoever gets
 * another week than `days`. `put` / `told`: whose week this draft changes, and who was told of it already, so that a press after a cut goes on and
 * tells nobody twice. `published`: everybody has it, and the names in it are gone.
 */
export interface PackDraft { v: 1; id: string; week: string; days: EasyDays; own: Record<string, EasyDays>; by: string | null; at: string; put: string[]; told: string[]; published?: string }

export const DRAFT_KEY = 'injured_pack_draft';
/** One row for each person who waits for the next publish. Until it, nothing of theirs changes. */
export const ROW_PREFIX = 'injured_pack:';
export const rowKey = (athleteId: string): string => ROW_PREFIX + athleteId;

/** Everybody's own days, or null when one of them is not 3 or 4 days. */
export function readOwn(v: unknown): Record<string, EasyDays> | null {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, EasyDays> = {};
  for (const [id, d] of Object.entries(v)) {
    const days = readDaysHere(d);
    if (!days) return null;
    out[id] = days;
  }
  return out;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function draftOf(v: unknown): PackDraft | null {
  const d = v as Partial<PackDraft> | null;
  const days = readDaysHere(d?.days);
  const own = readOwn(d?.own);
  if (!d || !days || !own || typeof d.id !== 'string' || typeof d.week !== 'string') return null;
  return { v: 1, id: d.id, week: d.week, days, own, by: typeof d.by === 'string' ? d.by : null, at: String(d.at ?? ''), put: strings(d.put), told: strings(d.told), ...(typeof d.published === 'string' ? { published: d.published } : {}) };
}

export const daysFor = (draft: Pick<PackDraft, 'days' | 'own'>, athleteId: string): EasyDays => draft.own[athleteId] ?? draft.days;

/** The draft without one person: their account is deleted (lib/account/stored-ids). null = they are not in it. */
export function draftWithout(value: string | null, id: string): string | null {
  let d: PackDraft | null = null;
  try { d = draftOf(JSON.parse(value ?? '')); } catch { return null; }
  if (!d || !(d.by === id || d.own[id] || d.put.includes(id) || d.told.includes(id))) return null;
  const own = Object.fromEntries(Object.entries(d.own).filter(([k]) => k !== id));
  return JSON.stringify({ ...d, own, by: d.by === id ? null : d.by, put: d.put.filter((x) => x !== id), told: d.told.filter((x) => x !== id) });
}

/** The words of the one message, after a publish or a return: always the same ones, for others see a locked screen too. No reason, no pack, no kind of week. */
export const WEEK_UPDATED = {
  he: { title: 'השבוע שלך עודכן', body: 'הצוות עדכן את השבוע שלך. אפשר לראות אותו באפליקציה.' },
  en: { title: 'Your week was updated', body: 'The staff updated your week. You can see it in the app.' },
} as const;
