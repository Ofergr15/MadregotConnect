import createNextIntlPlugin from 'next-intl/plugin';
import { withSerwist } from '@serwist/turbopack';
import { withSentryConfig } from '@sentry/nextjs/config';
import { securityHeaders } from './src/lib/security-headers.mjs';
import { SUPABASE_IMAGE_HOSTS } from './src/lib/images/supabase-hosts.mjs';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The deploy this bundle belongs to, the same id the service worker answers with
  // (src/app/serwist/[path]/route.ts → sw.ts BUILD_ID). Lets UpdatePrompt see that a
  // freshly installed worker is the build the page is ALREADY running, which is the
  // usual case on the first open after a deploy (the document came from the
  // network), and skip the reload that would only repeat the open. Empty locally,
  // where both sides fall back to APP_VERSION.
  env: { NEXT_PUBLIC_BUILD_ID: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 8) },
  // CI and Vercel: the `typecheck` job of every pull request already runs tsc over the same files plus the route types (`next typegen` +
  // `npm run typecheck`). Next's own second pass is where a build peaks, 9.8 GB against 5.7 GB without it where there is room, on a machine of 8,
  // and it takes most of the time. So nothing goes to `production` before that job is green. A local build still type-checks.
  typescript: { ignoreBuildErrors: process.env.NEXT_BUILD_SKIP_TYPECHECK === '1' || process.env.VERCEL === '1' },
  // Next 16.3 keeps Turbopack's work of one build for the next. Starting from production's own saved copy, two deployments of 2.1.2027 ran out of
  // the build machine's 8 GB, while the same commits built from nothing passed. Without it a build starts clean, every time, and peaks around 5 GB.
  experimental: { turbopackFileSystemCacheForBuild: false },
  // resvg loads a platform-specific native binding at runtime.
  serverExternalPackages: ['@resvg/resvg-js', 'pdfjs-dist'],
  // Next 16 blocks cross-origin dev chunks by default. Allow the stable ngrok
  // tunnel used to exercise the local app from physical mobile devices, plus the
  // Mac's own LAN address — a phone on the same network reaches the dev server
  // directly, and without this entry it loads the HTML and none of the chunks.
  // The LAN entry is a wildcard on purpose: the Mac's address is DHCP, so a hard-coded
  // one silently stops working after a lease change and the phone gets HTML with no
  // chunks again — which looks exactly like "the server is down".
  // The `.local` name is the one to hand a phone: Bonjour resolves it to whatever
  // address the Mac holds right now, so it survives a lease change that a hard-coded
  // IP does not (this one moved three times in ten minutes on a corporate network).
  allowedDevOrigins: [
    'unstout-lustily-noma.ngrok-free.dev',
    'madregot.tal.bo',
    'ofer-grosfeld-H265YVFC9G.local',
    '*.local',
    '192.168.*.*',
    // Not only 192.168: the corporate Wi-Fi hands out 10.x, and the same phone that
    // worked at home then loaded HTML with no chunks at the office.
    '10.*.*.*',
    '172.*.*.*',
  ],
  images: {
    // PUBLIC buckets only. The optimizer answers anyone and keeps its own copy, so a
    // signed link (`/object/sign/…`, the gallery and chat photos) must never pass
    // through it: the copy would outlive the link.
    // Q-190: only our two projects (src/lib/images/supabase-hosts.mjs), never `**.supabase.co`.
    remotePatterns: SUPABASE_IMAGE_HOSTS.map((hostname) => ({
      protocol: 'https',
      hostname,
      pathname: '/storage/v1/object/public/**',
    })),
    // Q-190: 5 minutes (was 31 days). The optimizer's cache can't be cleared, so this is the
    // floor on how long a resized copy of a deleted or replaced feed photo / avatar keeps
    // being served by `/_next/image` (and kept by a phone) after the original is gone. 300 s
    // still covers a feed session (scrolling back, reopening a post) with no refetch; after
    // that a revalidation is one conditional request. Only `/_next/image` reads this: the
    // `/_next/static` and `/images/*` caching below is untouched, and new uploads skip the
    // optimizer anyway (stored WebP variants, lib/images/variants.ts).
    // Next takes the LARGER of this and the upstream object's own max-age.
    minimumCacheTTL: 300,
  },
  // Anything Next builds (`/_next/static/*`) is content-hashed and already served
  // `immutable`. Files in `public/` are not: Next answers them
  // `public, max-age=0`, so EVERY load — including a plain reload — spends a
  // round trip per file to be told 304. On a phone that is ~6 serialised RTTs
  // (logo, favicon, the touch icon, the landing photos) contending with the API
  // calls the screen is actually waiting for, which is a large part of why a
  // refresh feels like a cold start.
  //
  // These are brand assets that change roughly never, so: instant for a day, then
  // served from cache while a fresh copy is fetched in the background for a week.
  // ⚠️ The cost of that: replacing one of these files does NOT reach a device that
  // already has it for up to a day. If you change a logo or an icon and need it
  // out immediately, change the FILENAME too.
  async headers() {
    return [
      // CSP / framing / referrer / permissions for every route (src/lib/security-headers.mjs).
      { source: '/:path*', headers: securityHeaders() },
      {
        source: '/images/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
        ],
      },
    ];
  },
};

// Sentry: source maps upload only when SENTRY_AUTH_TOKEN is set (Vercel); local builds skip it.
export default withSentryConfig(withSerwist(withNextIntl(nextConfig)), {
  org: process.env.SENTRY_ORG || 'madregot',
  project: process.env.SENTRY_PROJECT || 'madregot-web',
  authToken: process.env.SENTRY_AUTH_TOKEN,
  sentryUrl: 'https://de.sentry.io/',
  silent: !process.env.CI,
  widenClientFileUpload: true,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN, deleteSourcemapsAfterUpload: true },
  telemetry: false,
});
