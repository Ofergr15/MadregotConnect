// The @-autocomplete's pure rules (task 249), shared by feed comments and the web group chat.
// The composer inserts the `@[Name](athleteId)` token (lib/feed/mentions.ts) — never plain "@name",
// which turns ambiguous the moment two members share a name. Pinned by mentionInput.test.ts.

import { mentionToken } from './mentions';
import { personMatches } from '@/lib/search/match';

export interface MentionCandidate { id: string; name: string; avatarUrl: string | null }

/** "@" right before the cursor with no whitespace since = an open search; the text after "@" is the query. */
export function detectMentionQuery(text: string, cursor: number): { query: string; start: number } | null {
  const m = text.slice(0, cursor).match(/(^|\s)@([^\s@[\]()]*)$/);
  if (!m) return null;
  return { query: m[2], start: cursor - m[2].length - 1 };
}

/** The text after picking someone for the open query, and where the cursor goes (after the token + a space). */
export function insertMention(value: string, start: number, queryLength: number, who: Pick<MentionCandidate, 'id' | 'name'>) {
  const before = value.slice(0, start);
  const after = value.slice(start + 1 + queryLength);
  const token = mentionToken(who.name.replace(/[[\]()]/g, ''), who.id);
  return { value: `${before}${token} ${after}`, cursor: before.length + token.length + 1 };
}

/** Who to offer: matching the query, never the person typing, no duplicates, at most `max`. */
export function filterCandidates(list: readonly MentionCandidate[], query: string, viewerId: string | null, max = 5): MentionCandidate[] {
  const seen = new Set<string>();
  return list.filter((a) => {
    if (!a.id || !a.name || a.id === viewerId || seen.has(a.id)) return false;
    seen.add(a.id);
    return personMatches(a.name, query);
  }).slice(0, max);
}

/** Arrow keys walk the list and wrap; anything else leaves the highlight where it is. */
export function moveHighlight(current: number, key: string, count: number): number {
  if (!count) return 0;
  if (key === 'ArrowDown') return (current + 1) % count;
  if (key === 'ArrowUp') return (current - 1 + count) % count;
  return Math.min(current, count - 1);
}
