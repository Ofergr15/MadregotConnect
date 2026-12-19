/**
 * Which images Next's optimizer (/_next/image) may fetch, and how long it keeps them
 * (native#321). Shared by next.config.mjs (remotePatterns) and lib/images/variants.ts
 * (displayImageUrl only sends what the optimizer accepts), so the two can't drift.
 *
 * NARROWING ONLY. Before this, any `*.supabase.co` project's public bucket matched: the
 * optimizer answers anyone and keeps its own copy, so it could be used to fetch and cache
 * images from projects that are not ours. Now only our two projects (the EU one and the
 * old Tokyo one whose URLs are still stored in rows), plus the project this build itself
 * points at (NEXT_PUBLIC_SUPABASE_URL, which on a preview is the dev project). Still
 * PUBLIC buckets only: a signed link (`/object/sign/…`) never matches.
 */

/** Same two refs as lib/dev-seed/club.ts PRODUCTION_REFS (a test keeps them equal). */
export const SUPABASE_PROJECT_REFS = ['zrrklhonqtzycayjdbor', 'njzldypndkicpsmdtyll'];

const PROJECT_URL = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/;

/**
 * Hostnames the optimizer may fetch from. `process.env.NEXT_PUBLIC_SUPABASE_URL` is written
 * out literally so Next inlines it in the client bundle too.
 */
export function optimizerSupabaseHosts(supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL) {
  const refs = new Set(SUPABASE_PROJECT_REFS);
  const own = PROJECT_URL.exec((supabaseUrl || '').trim());
  if (own) refs.add(own[1]);
  return [...refs].map((ref) => `${ref}.supabase.co`);
}

/** next.config.mjs `images.remotePatterns`: exact hosts, public objects only. */
export function optimizerRemotePatterns(supabaseUrl) {
  return optimizerSupabaseHosts(supabaseUrl).map((hostname) => ({
    protocol: 'https',
    hostname,
    pathname: '/storage/v1/object/public/**',
  }));
}

/**
 * `images.minimumCacheTTL`, 1 day (was 31 days). The optimizer's cache can't be cleared, so
 * this floor is also how long a deleted feed photo's resized copy can outlive it when its
 * upstream answer carries no longer max-age. A changed photo is always a new URL (a fresh
 * random path per upload, `?v=` on avatars), so a shorter floor never shows stale bytes; it
 * only costs a re-resize. NOTE: the optimizer keeps max(minimumCacheTTL, upstream max-age),
 * so objects uploaded with a 1-year cacheControl keep 1 year; this lowers the floor only.
 */
export const OPTIMIZER_MIN_CACHE_TTL = 86400;
