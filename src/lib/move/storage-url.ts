import { OLD_HOST } from '@/lib/move/old-project';

/**
 * Public storage links saved before the Tokyo → Frankfurt move, pointed at the project
 * the app is on now.
 *
 * Some rows still hold the full Tokyo address in a URL column (`club_perks.image_url`
 * was the reported case, 19.12: every partner tile showed its alt text). The Tokyo
 * project is gone, so its host no longer resolves, while the same object, at the same
 * bucket and path, was copied to Frankfurt by `supabase/ops/eu-move/copy-storage.sh`.
 * Swapping the host is therefore exact, not a guess.
 *
 * Deliberately narrow:
 * - only the old host and only `/storage/v1/object/public/…`: a signed link carries a
 *   token minted by the old project and would not validate on the new one;
 * - nothing changes while the app is still on the old project, or when the connected
 *   URL can't be read.
 *
 * The stored rows should still be rewritten once
 * (`supabase/ops/eu-move/rewrite-old-storage-links.sql`); this keeps every screen right
 * until then, and after any row the rewrite misses.
 */
const PUBLIC_PATH = '/storage/v1/object/public/';

function connectedHost(): string {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || '').hostname;
  } catch {
    return '';
  }
}

/** [old prefix, new prefix], or null when there is nothing to rewrite to. */
function prefixes(): [string, string] | null {
  const host = connectedHost();
  if (!host || host === OLD_HOST) return null;
  return [`https://${OLD_HOST}${PUBLIC_PATH}`, `https://${host}${PUBLIC_PATH}`];
}

/** One stored link. Anything that isn't a public Tokyo storage link comes back as it was. */
export function currentStorageUrl<T extends string | null | undefined>(url: T): T {
  if (!url) return url;
  const p = prefixes();
  if (!p || !url.startsWith(p[0])) return url;
  return (p[1] + url.slice(p[0].length)) as T;
}

/**
 * Every public Tokyo storage link anywhere inside a JSON-shaped value, also inside
 * longer text (a post that quotes a photo link). Walks plain objects and arrays only,
 * and copies a branch only when something in it changed, so an untouched response is
 * handed back as the same object.
 */
export function rewriteOldStorageLinks<T>(value: T): T {
  const p = prefixes();
  if (!p) return value;
  const [from, to] = p;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.includes(from) ? v.split(from).join(to) : v;
    if (Array.isArray(v)) {
      let out: unknown[] | null = null;
      for (let i = 0; i < v.length; i++) {
        const next = walk(v[i]);
        if (next !== v[i]) (out ??= v.slice())[i] = next;
      }
      return out ?? v;
    }
    if (v && typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return v;
      let out: Record<string, unknown> | null = null;
      for (const [k, item] of Object.entries(v)) {
        const next = walk(item);
        if (next !== item) (out ??= { ...(v as Record<string, unknown>) })[k] = next;
      }
      return out ?? v;
    }
    return v;
  };
  return walk(value) as T;
}

const INSTALLED = Symbol.for('madregot.storageLinkRewrite');

/**
 * Rewrite old links in every JSON body the server sends (`Response.json`, which
 * `NextResponse.json` goes through), so the web app and the iPhone app both get links
 * that load, from every route, without each route having to know. Install once per
 * process, from instrumentation.ts. Returns the undo, for tests.
 */
export function installStorageLinkRewrite(): () => void {
  const holder = globalThis as { [INSTALLED]?: boolean };
  if (holder[INSTALLED]) return () => {};
  const originalJson = Response.json;
  const json: typeof Response.json = (body, init) => {
    let next = body;
    try {
      next = rewriteOldStorageLinks(body);
    } catch {
      /* never the reason a route fails */
    }
    return originalJson.call(Response, next, init);
  };
  Response.json = json;
  holder[INSTALLED] = true;
  return () => {
    if (Response.json === json) Response.json = originalJson;
    delete holder[INSTALLED];
  };
}
