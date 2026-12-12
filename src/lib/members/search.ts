import { nameMatches } from '@/lib/search/match';
import { createWindowLimiter } from '@/lib/race-live/load-guard';

/**
 * Member search (round 11, task 308): find a teammate by FIRST name, optionally inside one
 * pack. Pure helpers here; the route (src/app/api/members/search/route.ts) does the gate,
 * the rate limit and the reads.
 */

export const MEMBER_SEARCH_LIMIT = 20; // results per answer
export const MEMBER_SEARCH_MIN_QUERY = 2;
/** Per caller: 30 searches a minute is far above typing-as-you-go and far below enumerating. */
export const MEMBER_SEARCH_RATE = 30;
export const MEMBER_SEARCH_WINDOW_MS = 60_000;

export const memberSearchLimiter = createWindowLimiter(MEMBER_SEARCH_RATE, MEMBER_SEARCH_WINDOW_MS);

export interface RosterRow {
  id: string;
  name: string | null;
  avatar_url?: string | null;
  group_id?: string | null;
}

export interface MemberHit {
  id: string;
  name: string;
  firstName: string;
  avatarUrl: string | null;
  pack: { id: string; name: string | null } | null;
}

/** The first word of a stored name ("Alon Lifshitz" → "Alon"). */
export function firstNameOf(name: string | null | undefined): string {
  return (name || '').trim().split(/\s+/)[0] || '';
}

/**
 * Does the typed text answer this member's first name? Hebrew meets the Latin roster the
 * same way as the global search (lib/search/match.ts), but only against the first word, so
 * "Levi" does not list every Levi in the club.
 */
export function firstNameMatches(name: string | null | undefined, query: string): boolean {
  const first = firstNameOf(name);
  const q = query.trim();
  if (!first || q.length < MEMBER_SEARCH_MIN_QUERY) return false;
  // One typed word is a first name; more words ("Alon L") fall back to the whole name.
  return /\s/.test(q) ? nameMatches(name, q) : nameMatches(first, q);
}

/**
 * The answer rows: only names that match, never anyone in `hidden` (pending applicants,
 * test accounts the caller must not see), only the fields a teammate may see — no email,
 * phone, status or birth date ever leaves here, whatever the caller selected.
 */
export function memberHits(
  rows: RosterRow[],
  query: string,
  opts: { hidden?: Set<string>; packId?: string | null; packNames?: Map<string, string>; limit?: number } = {},
): MemberHit[] {
  const hidden = opts.hidden ?? new Set<string>();
  const out: MemberHit[] = [];
  for (const r of rows) {
    if (!r.id || hidden.has(r.id)) continue;
    if (opts.packId && r.group_id !== opts.packId) continue;
    if (!firstNameMatches(r.name, query)) continue;
    out.push({
      id: r.id,
      name: (r.name || '').trim(),
      firstName: firstNameOf(r.name),
      avatarUrl: r.avatar_url || null,
      pack: r.group_id ? { id: r.group_id, name: opts.packNames?.get(r.group_id) ?? null } : null,
    });
    if (out.length >= (opts.limit ?? MEMBER_SEARCH_LIMIT)) break;
  }
  return out;
}
