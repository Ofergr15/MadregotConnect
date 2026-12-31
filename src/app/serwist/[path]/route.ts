import { createSerwistRoute } from '@serwist/turbopack';

// Identifies this deploy to the service worker, which puts it in its page-cache
// names so one build can never read the previous build's stored pages
// (src/lib/sw-caches.ts explains the failure that made this necessary).
//
// It has to be injected here. The worker is bundled by esbuild, not by Next, so
// none of Next's `NEXT_PUBLIC_*` inlining reaches it — but `define` is a supported
// esbuild option and this file is server code evaluated during the build, where
// Vercel's git env is available. Empty locally; sw.ts then falls back to
// APP_VERSION, which is enough to separate one dev session from the next.
const SW_BUILD_ID = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 8);

export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } =
  createSerwistRoute({
    // /offline.html lives in public/, so @serwist/turbopack already precaches
    // it automatically with a real content hash — adding it again here (as
    // this used to) creates a second entry for the same URL with a mismatched
    // (null) revision, which throws add-to-cache-list-conflicting-entries at
    // SW install time on real devices.
    swSrc: 'src/app/sw.ts',
    useNativeEsbuild: true,
    // The service worker is built by esbuild, which by default takes its target
    // from our `browserslist` — and that now names iOS/Safari 12 so the APP
    // bundle gets downlevelled for old iPhones. esbuild cannot downlevel
    // destructuring to safari12 ("not supported yet") and fails the whole build.
    //
    // Pinning the SW alone is correct rather than a workaround: a service worker
    // only ever runs in a browser that HAS service workers, and this one is
    // written against the Cache/Fetch APIs, so nothing about it needs a target
    // older than es2020. The old-iPhone target belongs on the app bundle, which
    // is the code that has to parse on the phone's main thread.
    esbuildOptions: {
      target: 'es2020',
      // JSON.stringify, not a bare value: `define` substitutes text, so the
      // replacement has to be a valid JS expression — an unquoted commit sha
      // would compile to an identifier.
      define: { __SW_BUILD_ID__: JSON.stringify(SW_BUILD_ID) },
    },
    // Keep the precache manifest to app-shell-sized files. Without this, every
    // visitor's browser downloads the full manifest (incl. rarely-used
    // features) in the background on install, and re-downloads it in full on
    // every deploy. Right now the only files anywhere near this size are the
    // run-chat feature's stream-chat-react bundle (~1.75MiB) and its AI-coach
    // avatar image (~1.98MiB) -- both used only by visitors who open chat.
    // 1MiB sits well above every core app-shell chunk (the largest is
    // ~408KiB) and well below both of those, so this only drops run-chat's
    // assets; core JS/CSS, the manifests, and `/offline.html` are untouched.
    // (`self.__SW_MANIFEST` in sw.ts is a plain `{url, revision}` array with
    // no size info, so this can only be done here, at manifest-generation
    // time, not in the worker itself.)
    maximumFileSizeToCacheInBytes: 1024 * 1024,
    // …and only the app shell from public/. Measured 2026-10-06: the manifest was
    // 344 files, 20 MB, 13 MB of it public/ pictures nothing needs to start the app
    // (what's-new art, tour screenshots, design previews, the install video). On a
    // freshly installed iPhone the worker cannot activate until all of it is down,
    // and "enable notifications" waits for an active worker — so on a phone
    // connection the very first notifications step just spun. Everything dropped
    // here is still fetched (and cached at runtime) the first time a screen uses it.
    manifestTransforms: [
      async (entries) => ({
        manifest: entries.filter((e) => isAppShell(e.url)),
        warnings: [],
      }),
    ],
  });

/** What the installed app needs before it has opened a single screen. */
function isAppShell(url: string): boolean {
  // At transform time an entry is still a build path (".next/static/chunks/x.js",
  // "public/images/icon-192.png"); the URL prefix is applied after. Compare on
  // the part that is the same either way.
  const path = url.replace(/^https?:\/\/[^/]+/, '').replace(/^\.?\//, '').replace(/^(\.next|_next|public)\//, '');
  return (
    path.startsWith('static/') ||
    path === 'offline.html' ||
    path === 'manifest.json' ||
    /^images\/(icon-|apple-touch-icon|favicon|logo|madregot-club-logo|opening-map)/.test(path)
  );
}
