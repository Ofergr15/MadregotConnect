import { OLD_HOST, connectedHost } from '@/lib/move/state';

/**
 * A public storage link saved before the Tokyo → Frankfurt move, pointed at the
 * project the app is on now.
 *
 * Some rows still hold the full Tokyo address in a URL column (`club_perks.image_url`
 * is the reported case: every partner tile showed its alt text). The Tokyo project is
 * gone, so its host no longer resolves, while the same object, at the same bucket and
 * path, was copied to Frankfurt by `supabase/ops/eu-move/copy-storage.sh`. Swapping
 * the host is therefore exact, not a guess.
 *
 * Read-time only, and deliberately narrow:
 * - only the old host, only `/storage/v1/object/public/…` (a signed link carries a
 *   token minted by the old project and would not validate on the new one);
 * - nothing changes while the app is still on the old project, or when the
 *   connected URL can't be read;
 * - anything that isn't a URL is handed back untouched.
 *
 * The stored rows should still be rewritten once (`supabase/ops/eu-move/
 * rewrite-old-storage-links.sql`); this keeps the screens right until then and
 * after any row the rewrite misses.
 */
export function currentStorageUrl<T extends string | null | undefined>(url: T): T {
  if (!url) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.hostname !== OLD_HOST) return url;
  if (!parsed.pathname.startsWith('/storage/v1/object/public/')) return url;
  const host = connectedHost();
  if (!host || host === OLD_HOST) return url;
  parsed.hostname = host;
  return parsed.toString() as T;
}
