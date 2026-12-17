/**
 * Paging for the native academy hub (Q-167 part 1, design/academy-wire/server-routes.md B6).
 *
 * Both readers keep their old answer when no paging parameter is sent: the web screens
 * call them bare, and a bare call must stay byte-for-byte what it was. Paging is opt-in,
 * and only narrows what the same caller already receives; it never widens a scope.
 */

/** The roster page the hub returns when only `cursor` is given. */
export const HUB_PAGE_DEFAULT = 50;
/** The largest roster page. */
export const HUB_PAGE_MAX = 200;
/** The thread page when only `before` is given. */
export const THREAD_PAGE_DEFAULT = 50;

export type PageParams<T> = { ok: true; page: T | null } | { ok: false; error: string };

/** A positive whole number up to `max`, or an error. `null` when the param is absent. */
function parseLimit(raw: string | null, max: number): number | null | 'bad' {
  if (raw == null || raw.trim() === '') return null;
  if (!/^\d+$/.test(raw.trim())) return 'bad';
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < 1) return 'bad';
  return Math.min(n, max);
}

// ── Hub roster: keyset on (name, athleteId) ────────────────────────────────

export interface RosterCursor { name: string; id: string }

export function encodeRosterCursor(c: RosterCursor): string {
  return Buffer.from(JSON.stringify([c.name, c.id]), 'utf8').toString('base64url');
}

export function decodeRosterCursor(raw: string): RosterCursor | null {
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'string' || !v[1]) return null;
    return { name: v[0], id: v[1] };
  } catch {
    return null;
  }
}

export function parseHubPage(params: URLSearchParams): PageParams<{ limit: number; cursor: RosterCursor | null }> {
  const limit = parseLimit(params.get('limit'), HUB_PAGE_MAX);
  const rawCursor = params.get('cursor');
  if (limit === 'bad') return { ok: false, error: `limit must be a whole number from 1 to ${HUB_PAGE_MAX}` };
  if (limit == null && rawCursor == null) return { ok: true, page: null };
  let cursor: RosterCursor | null = null;
  if (rawCursor != null && rawCursor !== '') {
    cursor = decodeRosterCursor(rawCursor);
    if (!cursor) return { ok: false, error: 'bad cursor' };
  }
  return { ok: true, page: { limit: limit ?? HUB_PAGE_DEFAULT, cursor } };
}

const byNameThenId = (a: RosterCursor, b: RosterCursor) =>
  a.name.localeCompare(b.name, 'he') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * One page of the roster, ordered by name (then id, so two trainees with one name never
 * swap between pages). Keyset, not offset: a trainee who joins or leaves between two
 * requests does not shift the next page.
 */
export function pageRoster<T extends { name?: string | null; athleteId: string }>(
  rows: T[],
  page: { limit: number; cursor: RosterCursor | null },
): { items: T[]; nextCursor: string | null } {
  const key = (r: T): RosterCursor => ({ name: r.name ?? '', id: r.athleteId });
  const sorted = [...rows].sort((a, b) => byNameThenId(key(a), key(b)));
  const after = page.cursor ? sorted.filter((r) => byNameThenId(key(r), page.cursor!) > 0) : sorted;
  const items = after.slice(0, page.limit);
  const more = after.length > page.limit;
  return { items, nextCursor: more && items.length ? encodeRosterCursor(key(items[items.length - 1])) : null };
}

// ── Thread: newest first, then older than a message id ──────────────────────

/** A Stream message id: letters, digits, `-` and `_` only. */
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function parseThreadPage(params: URLSearchParams, max: number): PageParams<{ limit: number; before: string | null }> {
  const limit = parseLimit(params.get('limit'), max);
  const rawBefore = params.get('before');
  if (limit === 'bad') return { ok: false, error: `limit must be a whole number from 1 to ${max}` };
  if (limit == null && rawBefore == null) return { ok: true, page: null };
  const before = rawBefore?.trim() || null;
  if (before && !MESSAGE_ID.test(before)) return { ok: false, error: 'bad before' };
  return { ok: true, page: { limit: limit ?? Math.min(THREAD_PAGE_DEFAULT, max), before } };
}

/**
 * The page marker for a slice Stream returned (oldest first). A full page may have
 * more behind it; a short one is the start of the thread.
 */
export function threadPageOf(raw: Array<{ id?: string | null; created_at?: string | Date | null }>, limit: number): { limit: number; hasMore: boolean; nextBefore: string | null } {
  const hasMore = raw.length >= limit;
  const oldest = [...raw]
    .filter((m) => m.id && m.created_at)
    .sort((a, b) => new Date(a.created_at!).getTime() - new Date(b.created_at!).getTime())[0];
  return { limit, hasMore, nextBefore: hasMore && oldest?.id ? oldest.id : null };
}
