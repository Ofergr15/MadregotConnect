import { COACH_ID } from '@/lib/constants';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { bodyRev } from '@/lib/plan-builder/draft-version';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { fromRow, type DaySession } from './model';

/**
 * R56: a second one-day session on a date, for some of the packs (switch `day_session_second`, the whole club, off;
 * supabase/drafts/day_sessions_second.NOT-RUN.sql). The packs named here have this one, and everybody else the date's own
 * (./server.ts). With `also` (item 143) they have both, a morning and an evening one, and then nothing of the date's own changes for them.
 *
 * It lives in a table of its own, so nothing that reads "the date's row" can meet it: not the send to the watches, not
 * taking a session off them, not "send again". IT IS NOT SENT TO A WATCH, and nobody gets a push about it. Taking the day's
 * session off an Apple Watch drops the date's rows whatever their key (./watch.ts removeFromOneWatch), so two sessions of a
 * date are not safe there yet.
 *
 * What it does change on the way out: the date's own session is not sent, and not told, to somebody whose session is this one.
 */
export const DAY_SESSION_SECOND_FEATURE = 'day_session_second' as const;

type Db = ReturnType<typeof createServerClient>;
const TABLE = 'day_sessions_second';
const COLS = 'id, session_date, pack_ids, also, start_time, place, title, quick_text, steps, description, quality, nutrition, published_at, created_by, updated_by, updated_at';
/** Ids per request: they travel in the address. */
const PAGE = 100;

export interface SecondSession extends DaySession {
  second: true;
  packIds: string[];
  /** Beside the date's own and not instead of it. */
  also: boolean;
  /** Always false: it is shown, and not sent to a watch. */
  onWatch: false;
}

const shaped = (r: Record<string, unknown>): SecondSession => ({
  ...fromRow(r), notify: false, second: true, packIds: Array.isArray(r.pack_ids) ? r.pack_ids.map(String) : [], also: r.also === true, onWatch: false,
});

/** Null: the switch was not read. */
async function switchKnown(db: Db): Promise<boolean | null> {
  try {
    const { rows, failed } = await readClubEnablementRows([DAY_SESSION_SECOND_FEATURE], db);
    return failed ? null : resolveClubScope(DAY_SESSION_SECOND_FEATURE, rows ?? []);
  } catch {
    return null;
  }
}

/** For a screen: not read is off. */
export const secondOn = async (db: Db): Promise<boolean> => (await switchKnown(db)) === true;

/** The date's second session, published or not. Asks no switch: the route does. */
export async function readSecond(db: Db, date: string): Promise<{ setup: boolean; session: SecondSession | null }> {
  const { data, error } = await db.from(TABLE).select(COLS).eq('session_date', date).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return { setup: false, session: null };
    throw error;
  }
  return { setup: true, session: data ? shaped(data as unknown as Record<string, unknown>) : null };
}

/** The second sessions of these dates, oldest first. No table = none; not read throws. */
async function between(db: Db, from: string, to: string | null, published: boolean): Promise<SecondSession[]> {
  let q = db.from(TABLE).select(COLS).gte('session_date', from);
  if (to) q = q.lte('session_date', to);
  if (published) q = q.not('published_at', 'is', null);
  const { data, error } = await q.order('session_date', { ascending: true }).limit(60);
  if (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
  return ((data || []) as unknown as Record<string, unknown>[]).map(shaped);
}

/** The coach's list, from this date on. Null while the switch is off. */
export async function secondsFrom(db: Db, from: string): Promise<SecondSession[] | null> {
  return (await secondOn(db)) ? between(db, from, null, false) : null;
}

/** The published ones of one pack, by date. Empty while the switch is off; not read throws. */
export async function secondsOfPack(db: Db, packId: string | null | undefined, from: string, to: string): Promise<Map<string, SecondSession>> {
  if (!packId || !(await secondOn(db))) return new Map();
  return new Map((await between(db, from, to, true)).filter((s) => s.packIds.includes(packId)).map((s) => [s.date, s]));
}

async function packsOf(db: Db, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += PAGE) {
    const { data, error } = await db.from('athletes').select('id, group_id').in('id', ids.slice(i, i + PAGE));
    if (error) throw error;
    for (const a of (data || []) as Array<{ id: string; group_id: string | null }>) if (a.group_id) out.set(a.id, a.group_id);
  }
  return out;
}

/** Each of these people's published second sessions: `(athleteId, date)`. Null = there is none for anybody in these dates. */
export async function secondsOfPeople(
  db: Db, ids: string[], from: string, to: string,
): Promise<((athleteId: string, date: string) => SecondSession | null) | null> {
  if (!ids.length || !(await secondOn(db))) return null;
  const found = await between(db, from, to, true);
  if (!found.length) return null;
  const packs = await packsOf(db, [...new Set(ids)]);
  return (athleteId, date) => {
    const pack = packs.get(athleteId);
    return (pack && found.find((s) => s.date === date && s.packIds.includes(pack))) || null;
  };
}

/** One reader's, by date. */
export async function secondsOfReader(db: Db, athleteId: string | null | undefined, from: string, to: string): Promise<Map<string, SecondSession>> {
  if (!athleteId || !(await secondOn(db))) return new Map();
  const found = await between(db, from, to, true);
  if (!found.length) return new Map();
  const pack = (await packsOf(db, [athleteId])).get(athleteId);
  return new Map(found.filter((s) => pack && s.packIds.includes(pack)).map((s) => [s.date, s]));
}

/** The dates' own sessions as this reader has them: theirs instead of the date's, or beside it, the earlier hour first. */
export function withTheirs<S extends DaySession>(sessions: S[], theirs: ReadonlyMap<string, SecondSession>): Array<S | SecondSession> {
  if (!theirs.size) return sessions;
  const hour = (s: DaySession) => s.startTime ?? '99';
  return [...sessions.filter((s) => theirs.get(s.date)?.also !== false), ...theirs.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || hour(a).localeCompare(hour(b)));
}

/**
 * Of these people, whose session on the date is the second one INSTEAD of its own: the date's own is not sent or told to them.
 * Throws when it was not read. A switch that was not read is not "off" here: the table is asked, and without one there is none.
 */
export async function haveSecond(db: Db, ids: string[], date: string): Promise<Set<string>> {
  if (!ids.length || (await switchKnown(db)) === false) return new Set();
  const { session } = await readSecond(db, date);
  if (!session?.publishedAt || session.also) return new Set();
  const packs = await packsOf(db, ids);
  return new Set(ids.filter((id) => session.packIds.includes(packs.get(id) ?? '')));
}

export interface Pack { id: string; name: string }

/** The club's packs, without the App Review one. Not read throws. */
export async function clubPacks(db: Db): Promise<Pack[]> {
  const [{ data, error }, testOnly] = await Promise.all([
    db.from('groups').select('id, name').eq('coach_id', COACH_ID).order('created_at', { ascending: true }),
    testOnlyGroupIds(db, { orThrow: true }),
  ]);
  if (error) throw error;
  return ((data || []) as Array<{ id: string; name: string | null }>).filter((g) => !testOnly.has(g.id)).map((g) => ({ id: g.id, name: g.name || '' }));
}

/** The packs of a save, or why not: `packs_required`, `pack_unknown`, `all_packs` (nobody would be left for the first; not with `also`). */
export function readPacks(raw: unknown, packs: Pack[], also = false): { packIds: string[] } | { code: 'packs_required' | 'pack_unknown' | 'all_packs' } {
  const asked = Array.isArray(raw) ? [...new Set(raw)] : [];
  if (!asked.length) return { code: 'packs_required' };
  if (!asked.every((id) => packs.some((p) => p.id === id))) return { code: 'pack_unknown' };
  if (!also && asked.length === packs.length) return { code: 'all_packs' };
  return { packIds: packs.map((p) => p.id).filter((id) => asked.includes(id)) };
}

export interface SecondRow {
  session_date: string; pack_ids: string[]; also: boolean; start_time: string | null; place: string | null; title: string; quick_text: string;
  steps: unknown; description: string | null; quality: boolean; nutrition: unknown; published_at: string | null; updated_by: string | null; created_by?: string | null;
}

/** The stored one already holds everything this save writes. */
export const secondHolds = (s: SecondSession | null, r: SecondRow): boolean =>
  !!s && bodyRev([[...s.packIds].sort(), s.also, s.startTime, s.place, s.title, s.quickText, s.steps, s.description, s.quality, s.nutrition, !!s.publishedAt])
    === bodyRev([[...r.pack_ids].sort(), r.also, r.start_time, r.place, r.title, r.quick_text, r.steps, r.description, r.quality, r.nutrition, !!r.published_at]);

/** Written only while `was` (the row's `updatedAt` as read a moment ago, null for no row) still stands: 'changed' otherwise. */
export async function saveSecond(db: Db, row: SecondRow, was: string | null): Promise<SecondSession | 'changed'> {
  const write = { ...row, updated_at: new Date().toISOString() };
  const { data, error } = was === null
    ? await db.from(TABLE).insert(write).select(COLS).single()
    : await db.from(TABLE).update(write).eq('session_date', row.session_date).eq('updated_at', was).select(COLS).maybeSingle();
  if (error) {
    if (was === null && (error as { code?: string }).code === '23505') return 'changed';
    throw error;
  }
  return data ? shaped(data as unknown as Record<string, unknown>) : 'changed';
}

/** Only this row goes: the date's own session, and what is on the watches, stay. False: there was none. */
export async function deleteSecond(db: Db, date: string): Promise<boolean> {
  const { data, error } = await db.from(TABLE).delete().eq('session_date', date).select('id');
  if (error) throw error;
  return (data || []).length > 0;
}
