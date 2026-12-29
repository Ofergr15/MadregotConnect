import type { createServerClient } from '@/lib/supabase/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { saveOver, storedJson, storedRow, untilStored } from './stored-json';

type Db = ReturnType<typeof createServerClient>;

// ═════════════════════════════════════════════════════════════════════════════
// Per-account access to Content (mockups/access-hub.html, Ofer 10-23: "who can
// publish what, and who is exposed to what — another layer"). Each part of Content
// has a level per person: 0 not seen, 1 sees (what was published, what waits),
// 2 publishes for approval (lib/access/drafts — an admin approves it, then it goes
// out), 3 publishes. The role sets the floor: staff publish everything, as before this
// existed; a grant only ever adds. Stored like the club managers list — one JSON
// value in app_settings, no migration — with every change in a log beside it.
// ═════════════════════════════════════════════════════════════════════════════

export const CONTENT_KINDS = ['share', 'photos', 'messages', 'surveys', 'cheers', 'circle'] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];
export type Level = 0 | 1 | 2 | 3;
export type ContentLevels = Record<ContentKind, Level>;

export interface Grant {
  content?: Partial<Record<ContentKind, Level>>;
  /** Podium (Ofer, 10-29: "let Asaf order for other members"): may fill and send others' orders. */
  podium?: { forOthers?: boolean };
}
export type Grants = Record<string, Grant>;
export interface LogEntry {
  at: string; by: string | null; byName?: string | null; athleteId: string; name?: string | null;
  /** A Content level change… */
  kind?: ContentKind; from?: Level; to?: Level;
  /** …or anything else, said in words (a role, a switch, a page — the roles route writes these). */
  what?: string;
}

export const GRANTS_KEY = 'access_grants';
export const LOG_KEY = 'access_log';
const STAFF = ['admin', 'coach', 'academy_coach', 'academy_manager'];

export const NONE: ContentLevels = { share: 0, photos: 0, messages: 0, surveys: 0, cheers: 0, circle: 0 };
const ALL: ContentLevels = { share: 3, photos: 3, messages: 3, surveys: 3, cheers: 3, circle: 3 };

const asLevel = (v: unknown): Level => (v === 3 ? 3 : v === 2 ? 2 : v === 1 ? 1 : 0);
/** The parts a draft can stand for: what an admin can approve by replaying it. */
export const DRAFTABLE: ContentKind[] = ['messages', 'surveys', 'cheers', 'circle'];

/** What the role alone gives: staff publish every part (unchanged), anyone else nothing. */
export function roleLevels(c: { isSuperUser?: boolean; isStaff?: boolean; role?: string | null; roles?: string[] }): ContentLevels {
  const held = [c.role, ...(c.roles ?? [])].filter(Boolean) as string[];
  return c.isSuperUser || c.isStaff || held.some((r) => STAFF.includes(r)) ? { ...ALL } : { ...NONE };
}

/** The role's floor, raised by this person's grant. */
export function levelsFor(c: Parameters<typeof roleLevels>[0], grant: Grant | undefined): ContentLevels {
  const out = roleLevels(c);
  for (const k of CONTENT_KINDS) {
    const g = asLevel(grant?.content?.[k]);
    if (g > out[k]) out[k] = g;
  }
  return out;
}

export const seesAny = (l: ContentLevels) => CONTENT_KINDS.some((k) => l[k] >= 1);

let cache: { at: number; grants: Grants } | null = null;
/** `orThrow`: a failed read is thrown, for whoever must tell "no grant" from "not read". */
export async function readGrants(supabase: Db, opts: { orThrow?: boolean } = {}): Promise<Grants> {
  if (cache && Date.now() - cache.at < 60_000) return cache.grants;
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', GRANTS_KEY).maybeSingle();
  // Nobody is let in on a guess, but the next request asks again instead of reading "no grants" for a minute.
  if (error && !isSchemaMissing(error)) { if (opts.orThrow) throw error; noteSwallowed('access.grants', error); return {}; }
  let grants: Grants = {};
  try {
    const v = JSON.parse((data as { value?: string } | null)?.value || '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) grants = v as Grants;
  } catch { grants = {}; }
  cache = { at: Date.now(), grants };
  return grants;
}

/** The caller's levels: the role, raised by the grant (one cached read). */
export async function callerLevels(supabase: Db, c: Parameters<typeof roleLevels>[0] & { athleteId?: string | null }): Promise<ContentLevels> {
  const base = roleLevels(c);
  if (CONTENT_KINDS.every((k) => base[k] === 3) || !c.athleteId) return base;
  return levelsFor(c, (await readGrants(supabase))[c.athleteId]);
}

export async function readLog(supabase: Db): Promise<LogEntry[]> {
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', LOG_KEY).maybeSingle();
  if (error && !isSchemaMissing(error)) throw error;
  try { const v = JSON.parse((data as { value?: string } | null)?.value || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

// What a change is written on top of: never the cache, and never "nobody" for a failed read.
const isGrants = (v: unknown): v is Grants => !!v && typeof v === 'object' && !Array.isArray(v);
export const grantsToChange = async (supabase: Db): Promise<Grants> => (await storedJson(supabase, GRANTS_KEY, isGrants)) ?? {};
const changeLog = (supabase: Db, change: (log: LogEntry[]) => LogEntry[]): Promise<void> => untilStored('access log', async () => {
  const row = await storedRow(supabase, LOG_KEY, (v): v is LogEntry[] => Array.isArray(v));
  return await saveOver(supabase, LOG_KEY, row, change(row?.value ?? []).slice(0, 300)) ? { out: undefined } : null;
});

/** One entry in the log, newest first (kept to 300). Throws when the log cannot be read or written. */
export async function appendLog(supabase: Db, entry: Omit<LogEntry, 'at'>): Promise<void> {
  const line: LogEntry = { ...entry, at: new Date().toISOString() };
  await changeLog(supabase, (log) => [line, ...log]);
}

/** `grant` as this person's, or no entry for them when nothing is left in it. The others stay as read. */
function withGrant(grants: Grants, athleteId: string, grant: Grant): Grants {
  const { [athleteId]: _old, ...others } = grants;
  return Object.keys(grant).length ? { ...others, [athleteId]: grant } : others;
}

/** Who may order Podium for other members: the super user, an admin, and whoever was given it. */
export function canOrderForOthers(u: { athleteId: string | null; isSuperUser?: boolean; role?: string; roles?: string[] }, grants: Grants): boolean {
  if (u.isSuperUser || u.role === 'admin' || u.roles?.includes('admin')) return true;
  return !!(u.athleteId && grants[u.athleteId]?.podium?.forOthers);
}

/** Give or take "order Podium for others" (the permissions screen's group, 10-29). */
export async function setPodiumForOthers(supabase: Db, input: { athleteId: string; on: boolean }): Promise<Grants> {
  const next = await untilStored('access grants', async () => {
    const row = await storedRow(supabase, GRANTS_KEY, isGrants);
    const grants = row?.value ?? {};
    const { podium: _p, ...rest } = grants[input.athleteId] ?? {};
    const out = withGrant(grants, input.athleteId, input.on ? { ...rest, podium: { forOthers: true } } : rest);
    return await saveOver(supabase, GRANTS_KEY, row, out) ? { out } : null;
  });
  cache = { at: Date.now(), grants: next };
  return next;
}

/**
 * Set one person's level for one part, and write it to the log. Two admins at once: the later save reads
 * again and changes only its own part, so a right that was just taken away does not come back with it.
 * The log line is stored FIRST: a level never changes without its line. If the level is then not stored,
 * the line goes; only when that fails too does a line stay for a change that was not made.
 */
export async function setContentLevel(supabase: Db, input: {
  athleteId: string; kind: ContentKind; level: Level; by: string | null; byName?: string | null; name?: string | null;
}): Promise<Grants> {
  const at = new Date().toISOString();
  const mine = (e: LogEntry) => e.at === at && e.by === input.by && e.athleteId === input.athleteId && e.kind === input.kind;
  let logged: Level | null = null;
  try {
    const next = await untilStored('access grants', async () => {
      const row = await storedRow(supabase, GRANTS_KEY, isGrants);
      const grants = row?.value ?? {};
      // The other grants this person holds (podium) stay when the last content part goes.
      const { content: old, ...rest } = grants[input.athleteId] ?? {};
      const from = asLevel(old?.[input.kind]);
      if (from === input.level) {
        // Somebody else made this very change between our read and our save: theirs is the line that stays.
        if (logged !== null) await changeLog(supabase, (log) => log.filter((e) => !mine(e)));
        return { out: grants };
      }
      if (logged !== from) {
        const entry: LogEntry = { at, by: input.by, byName: input.byName ?? null, athleteId: input.athleteId, name: input.name ?? null, kind: input.kind, from, to: input.level };
        await changeLog(supabase, (log) => [entry, ...log.filter((e) => !mine(e))]);
        logged = from;
      }
      const { [input.kind]: _level, ...content } = old ?? {};
      if (input.level !== 0) Object.assign(content, { [input.kind]: input.level });
      const out = withGrant(grants, input.athleteId, Object.keys(content).length ? { ...rest, content } : rest);
      return await saveOver(supabase, GRANTS_KEY, row, out) ? { out } : null;
    });
    cache = { at: Date.now(), grants: next };
    return next;
  } catch (err) {
    if (logged !== null) await dropUnstored(supabase, input, mine).catch((e) => noteSwallowed('access.grants.log', e));
    throw err;
  }
}

/** The save failed: its log line goes, unless the level is there after all (stored, and only the answer was lost). */
async function dropUnstored(supabase: Db, input: { athleteId: string; kind: ContentKind; level: Level }, mine: (e: LogEntry) => boolean): Promise<void> {
  const row = await storedRow(supabase, GRANTS_KEY, isGrants);
  if (asLevel(row?.value?.[input.athleteId]?.content?.[input.kind]) === input.level) return;
  await changeLog(supabase, (log) => log.filter((e) => !mine(e)));
}
