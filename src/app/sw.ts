/// <reference lib="webworker" />
import { defaultCache, PAGES_CACHE_NAME } from '@serwist/turbopack/worker';
import type { PrecacheEntry, SerwistGlobalConfig } from 'serwist';
import { ExpirationPlugin, NetworkFirst, NetworkOnly, Serwist } from 'serwist';
import { BASEMAP_HOSTNAME } from '@/lib/basemap';
import { BUILD_ID_MESSAGE } from '@/lib/sw-build-id';
import { PAGE_CACHE_MAX_AGE_S, pageCacheName, staleCacheKeys } from '@/lib/sw-caches';
import { withNetworkRetry } from '@/lib/sw-page-retry';
import { networkErrorResponse } from '@/lib/sw-network-error';
import { hasStoredPage, preferStored } from '@/lib/sw-page-strategy';
import { APP_VERSION } from '@/lib/version';

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    // Injected by @serwist/next at build time: the precache manifest.
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

/** Substituted by esbuild `define` in src/app/serwist/[path]/route.ts. */
declare const __SW_BUILD_ID__: string;

// Which deploy this worker belongs to, used to scope the page caches (see
// src/lib/sw-caches.ts for why that matters).
//
// `typeof` rather than a bare read: if the define above ever stops being applied,
// a bare read is a ReferenceError at worker startup — the service worker fails to
// install and takes the whole PWA's offline behaviour with it. `typeof` on an
// undeclared identifier is the one form JavaScript guarantees won't throw, so the
// failure mode is "falls back to APP_VERSION", not "app has no service worker".
const BUILD_ID = (typeof __SW_BUILD_ID__ === 'string' && __SW_BUILD_ID__) || APP_VERSION;

/**
 * A NetworkFirst page cache for this build: fresh when online, bounded when not.
 *
 * TWO strategies over one bucket, chosen per request by whether that bucket
 * actually holds a usable page (lib/sw-page-strategy.ts explains why at length).
 * Short version: the 4-second timeout means "prefer a stored page over a slow
 * one", and on a cold open there is no stored page to prefer — so it used to cost
 * four seconds of nothing followed by the whole request again. These buckets are
 * build-scoped, so "cold" is the normal case after every deploy.
 *
 * Still wrapped in withNetworkRetry: an entry can be found by `cache.match` and
 * then refused as expired by the ExpirationPlugin, which lands on the same
 * rejection the retry exists to absorb. See lib/sw-page-retry.ts — that one is a
 * real bug report, from a phone with a working connection.
 */
const pageCache = (base: string) => {
  const cacheName = pageCacheName(base, BUILD_ID);
  // ONE plugin instance shared by both strategies. Workbox keys its expiration
  // bookkeeping by cache name, so two instances over one bucket would be two
  // writers keeping separate IndexedDB timestamps for the same entries.
  const plugins = [
    new ExpirationPlugin({
      maxEntries: 32,
      maxAgeSeconds: PAGE_CACHE_MAX_AGE_S,
    }),
  ];
  // Without a timeout, Workbox's NetworkFirst waits indefinitely for the network
  // before falling back to cache, so a repeat visit on a flaky connection stalls
  // exactly like a cold load instead of feeling instant. That is what this is for
  // — and it is only reached when there is a stored page to fall back TO.
  const timed = new NetworkFirst({ cacheName, networkTimeoutSeconds: 4, plugins });
  // The cold-open path. No ceiling, deliberately: with an empty bucket the only
  // possible answers are "the network" and "the offline screen", and a measured
  // cold start of 26.5s means any ceiling we picked would mostly convert a slow
  // success into a false outage. A genuinely offline phone rejects immediately, so
  // it still gets the offline screen at once.
  const patient = new NetworkFirst({ cacheName, plugins });
  // Handed to the wrapper as fresh objects rather than as the strategies
  // themselves: `handle` accepts `FetchEvent | HandlerCallbackOptions`, and a
  // function that accepts only those two is not a function that accepts any
  // `{ request }` — so passing a strategy directly fails on parameter
  // contravariance. Naming its own parameter type keeps the real signature and
  // adds the one property the wrappers need.
  type Params = Parameters<typeof timed.handle>[0] & { request: Request };
  return withNetworkRetry<Params>(
    preferStored<Params>({
      stored: { handle: (options) => timed.handle(options) },
      unstored: { handle: (options) => patient.handle(options) },
      isStored: (request) => hasStoredPage(cacheName, request, PAGE_CACHE_MAX_AGE_S),
    }),
  );
};

// The two NetworkOnly rules below (the app's API, Supabase). Named so the
// network-error plugin can be added after Serwist has added its fallback plugin
// (lib/sw-network-error.ts explains the order).
const apiNetworkOnly = new NetworkOnly();
const supabaseNetworkOnly = new NetworkOnly();

const serwist = new Serwist({
  // Precache the build's app shell + hashed static assets. `/offline.html`
  // lives in `public/`, so Serwist already includes it here automatically
  // (with a content-hash revision) — don't add it again, or the two entries
  // conflict and the SW throws on install.
  //
  // Note: large, rarely-used files (e.g. the run-chat feature's
  // stream-chat-react bundle and its AI-coach avatar image) are already
  // excluded from this manifest via `maximumFileSizeToCacheInBytes` in
  // `src/app/serwist/[path]/route.ts`, which is the only place @serwist/build
  // exposes manifest-size/content filtering (the manifest below is generated
  // server-side and injected as a plain `{url, revision}` array — by the time
  // it reaches this file, per-entry file size is no longer available, so
  // filtering here isn't possible). See that file for the threshold + why.
  precacheEntries: self.__SW_MANIFEST ?? [],
  // ⚠️ FALSE on purpose, and it is load-bearing. This was `true`, which is what
  // made a deploy reload the app out from under whoever was using it.
  //
  // With `true`, a newly installed worker activates immediately and `clientsClaim`
  // hands it the page you are LOOKING AT — a page still running the previous
  // build's JS. In the same activation, the handler below deletes that build's page
  // buckets and Serwist prunes its precache, so the next chunk that page lazy-loads
  // is gone from the cache AND gone from the server (the deploy replaced it). A
  // failed chunk load reloads the page. That is the "ריפרש שהופך ל-hard refresh"
  // report, and the update banner appearing was the symptom of the takeover rather
  // than a prompt before it.
  //
  // With `false` the new worker waits. `UpdatePrompt` sees it in
  // `registration.waiting` and, at a safe moment (lib/update-timing.ts), sends `SKIP_WAITING` — which only exists as
  // a message listener in Serwist's `else` branch (`if (skipWaiting)
  // self.skipWaiting(); else self.addEventListener("message", …)`), so with `true`
  // that postMessage had nothing listening and every tap fell through to the
  // component's 2 s timeout instead. The handshake was already written correctly;
  // this flag was the reason it never ran.
  //
  // The cost, accepted: somebody who ignores the banner keeps the old build until
  // their tabs close. That is the choice the banner exists to offer them.
  skipWaiting: false,
  // Still true, and it is what makes the tap feel instant: once the waiting worker
  // does activate it claims the open pages straight away, so `controllerchange`
  // fires and UpdatePrompt reloads on the real signal instead of its timeout.
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    // 1) Never intercept OAuth callbacks / PKCE code exchanges — navigationPreload
    //    sends a direct network request AND the SW would make a second fetch via
    //    NetworkOnly, consuming a one-time-use code twice. Return the preload
    //    response directly to guarantee exactly one round-trip to the server.
    //    Must be listed before the /api/* rule or that rule wins first.
    {
      matcher: ({ url, request }) =>
        request.mode === 'navigate' &&
        (/^\/(auth|garmin-callback|serwist)(\/|$)/.test(url.pathname) ||
          url.searchParams.has('code')),
      handler: {
        handle: async ({ event }) => {
          const preload = await (event as FetchEvent).preloadResponse;
          return preload || fetch((event as FetchEvent).request);
        },
      },
    },
    // 2) Never cache the app's own API — guarantees data freshness and avoids
    //    persisting any authenticated response body.
    {
      matcher: ({ url }) => url.pathname.startsWith('/api/'),
      handler: apiNetworkOnly,
    },
    // 3) Never cache Supabase (auth tokens + live data).
    {
      matcher: ({ url }) => url.hostname.endsWith('.supabase.co'),
      handler: supabaseNetworkOnly,
    },
    // 4) Don't mediate map tiles (Leaflet CDN + the basemap provider) — the
    //    Races-page map, the route detail map, and every feed-card thumbnail.
    //    defaultCache would otherwise route these cross-origin requests through
    //    NetworkFirst, which can make opaque no-cors responses flaky on mobile.
    //    Let the browser fetch them directly, exactly as it did pre-PWA.
    {
      matcher: ({ url }) =>
        url.hostname === 'unpkg.com' || url.hostname === BASEMAP_HOSTNAME,
      handler: new NetworkOnly(),
    },
    // 4b) The academy's public pages always come from the network. They are what
    //    a coach sends to a stranger, and they change by the hour while the form is
    //    being tuned; a copy kept by an older worker kept showing the previous form
    //    (off-centre, English name hints) after the fix was live. Offline is worth
    //    nothing here: the form cannot be sent without the network anyway.
    {
      matcher: ({ url: { pathname }, sameOrigin }) =>
        sameOrigin && (pathname === '/academy' || pathname === '/academy-register'),
      handler: new NetworkOnly(),
    },
    // 5) Navigations/documents/RSC payloads. These take the same three
    //    cacheNames defaultCache uses (so we reuse those Cache Storage buckets
    //    rather than orphan them) but add two things it can't express: a network
    //    timeout, and the BUILD ID in the name.
    //
    //    The build id is the fix for "I navigate and briefly get the previous
    //    version". Both the document and the RSC payload are served no-store, but
    //    NetworkFirst stores them regardless, and these runtime buckets outlive a
    //    deploy — so a navigation whose network leg exceeded the timeout was being
    //    answered from the last build. Scoping the name means a new deploy starts
    //    from an empty bucket. See src/lib/sw-caches.ts.
    //
    //    maxAgeSeconds is 30 minutes rather than defaultCache's 24 hours: within a
    //    single build these entries only ever get served when the network failed
    //    or timed out, and a day-old feed presented as current is worse than the
    //    offline page. Reopening the app offline still works inside the window.
    {
      matcher: ({ request, url: { pathname }, sameOrigin }) =>
        request.headers.get('RSC') === '1' &&
        request.headers.get('Next-Router-Prefetch') === '1' &&
        sameOrigin &&
        !pathname.startsWith('/api/'),
      handler: pageCache(PAGES_CACHE_NAME.rscPrefetch),
    },
    {
      matcher: ({ request, url: { pathname }, sameOrigin }) =>
        request.headers.get('RSC') === '1' && sameOrigin && !pathname.startsWith('/api/'),
      handler: pageCache(PAGES_CACHE_NAME.rsc),
    },
    //    `request.mode === 'navigate'`, NOT a Content-Type test. defaultCache
    //    matches documents with `request.headers.get('Content-Type')?.includes('text/html')`
    //    (@serwist/turbopack/src/index.worker.ts:233) and this file copied it
    //    faithfully — but a GET navigation carries no Content-Type at all;
    //    browsers send `Accept: text/html`. So that matcher never fired for a
    //    single page load: full document loads fell through to defaultCache's
    //    catch-all `others` bucket, which is 24h AND has no network timeout.
    {
      matcher: ({ request, url: { pathname }, sameOrigin }) =>
        request.mode === 'navigate' && sameOrigin && !pathname.startsWith('/api/'),
      handler: pageCache(PAGES_CACHE_NAME.html),
    },
    // 6) Everything else -> Next-tuned defaults (handles _next/static,
    //    next-image, fonts, and NetworkFirst navigations). First match wins,
    //    so the NetworkOnly rules above supersede defaultCache's own /api entry,
    //    and the timeout-guarded entries above supersede its nav/RSC/document ones.
    ...defaultCache,
  ],
  fallbacks: {
    entries: [
      {
        // Documents only, and an RSC fetch is NOT one — its `destination` is ''.
        // That looks like a gap (a client-side navigation while offline matches
        // nothing here) and it isn't, so before "fixing" it: Next already handles
        // that case, and handles it better than a matcher could.
        //
        // A rejected RSC fetch lands in fetchServerResponse's catch, which logs
        // "Failed to fetch RSC payload … Falling back to browser navigation" and
        // returns the plain URL — an MPA navigation
        // (next/dist/client/components/router-reducer/fetch-server-response.js:236-242).
        // The browser then issues a real document request, which matches the rule
        // below and gets this page. Widening the matcher to include RSC would send
        // an HTML body to the router, which checks the content-type and treats a
        // non-flight response as an MPA navigation anyway (same file, :143-148):
        // identical outcome, one wasted request, and a dependency on Next's
        // internals to keep being forgiving.
        url: '/offline.html',
        matcher: ({ request }) => request.destination === 'document',
      },
    ],
  },
});

// After construction, so Serwist's fallback plugin (if it took these) runs first.
apiNetworkOnly.plugins.push(networkErrorResponse);
supabaseNetworkOnly.plugins.push(networkErrorResponse);

serwist.addEventListeners();

// Drop the page caches that belong to an older build (and the unversioned ones
// written before those names carried a build id at all). Serwist's own cleanup
// only prunes the precache, so without this the previous deploy's pages would sit
// in Cache Storage until their 30 minutes expired — on a phone that installed
// this worker precisely because a new version shipped.
//
// A separate `activate` listener rather than a change to serwist's: addEventListener
// stacks, and `skipWaiting` + `clientsClaim` mean this runs before the new worker
// starts answering fetches. Best-effort — a failure here leaves a stale bucket,
// which the build-scoped names already make unreadable, so it must not reject and
// abort activation.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(staleCacheKeys(keys, BUILD_ID).map((key) => caches.delete(key)));
      } catch {
        /* Cache Storage unavailable — nothing to clean up that we can reach. */
      }
    })(),
  );
});

// Answer "which build are you?" for UpdatePrompt.
//
// Reported from a 2.40.54 phone that was already ON 2.40.54: the update banner
// came back on every launch. iOS re-installs the SAME worker script on some
// relaunches (storage eviction, or a cold start of an installed PWA), and a
// re-install reaches `installed` with a controller present — which is exactly the
// signal the banner uses for "a new version is ready". Nothing about the app was
// new; only the registration was.
//
// So the page no longer trusts that signal on its own: it asks the worker that was
// controlling it at load AND the newly pending one for this id, and shows the
// banner only when they differ. A worker too old to answer leaves the id unknown,
// and unknown means show — a missed update is worse than one extra banner.
//
// Its own listener rather than a branch inside Serwist's: `addEventListener`
// stacks, and Serwist's message handler (SKIP_WAITING, plus its cache handlers)
// must keep working untouched.
self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const data = event.data as { type?: string } | null;
  if (!data || data.type !== BUILD_ID_MESSAGE) return;
  // Answered down the port the page opened, so the reply reaches the one asker
  // rather than every client. No port = a page older than this handler, and
  // nothing we can usefully say to it.
  event.ports?.[0]?.postMessage({ type: BUILD_ID_MESSAGE, buildId: BUILD_ID });
});

// --- Web Push (Notification Center) ---
// Serwist's addEventListeners() wires install/activate/fetch/message only, so we
// add our own push + notificationclick handlers.
self.addEventListener('push', (event: PushEvent) => {
  let data: {
    title?: string;
    body?: string;
    url?: string;
    tag?: string;
    badge?: number;
    icon?: string;
    image?: string;
    renotify?: boolean;
    actions?: Array<{ action: string; title: string }>;
    athleteId?: string;
    rsvp?: { weekStart: string; day: number };
    kudosActivityId?: string;
    actionToken?: string;
    /** This push's own number (lib/push-deliveries): the receipt names which push showed. */
    nid?: string;
  } = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data?.text() };
  }
  const title = data.title || 'Madregot';
  event.waitUntil(
    (async () => {
      // A push already reported delivered by the push service (no 404/410,
      // so no dead-subscription cleanup ever triggers) can still fail to
      // actually show — e.g. permission got revoked between subscribing and
      // this push arriving. Without this try/catch that failure was an
      // unhandled rejection inside waitUntil: the notification silently
      // never appears, with zero visibility anywhere that it happened.
      try {
        await self.registration.showNotification(title, {
          body: data.body || '',
          // Per-notification photo (e.g. the replying coach's avatar) when the
          // sender has one in scope; otherwise fall back to the app icon so every
          // pre-existing push (no icon field) still renders exactly as before.
          icon: data.icon || '/images/icon-192.png',
          badge: '/images/icon-192.png',
          tag: data.tag,
          // Only re-alert on a tag-replace when the sender explicitly asked for
          // it (e.g. a recurring reminder that should still ping, not just swap
          // the old card's content silently). The spec requires a non-empty tag
          // whenever renotify is true, or showNotification throws — guard it.
          renotify: !!(data.renotify && data.tag),
          // OS-level action buttons (Chrome/Android + desktop; iOS/WebKit has no
          // Notification actions API and just ignores this field). Context each
          // action needs at click time travels alongside in `data`, since the SW
          // has no page/localStorage to read from.
          actions: data.actions,
          data: {
            // Landing fallback for a push that names no url. /feed, not
            // /dashboard: the feed is the app's front door (manifest start_url),
            // and a notification with nothing specific to open should drop you
            // where the app normally opens.
            url: data.url || '/feed',
            athleteId: data.athleteId,
            rsvp: data.rsvp,
            kudosActivityId: data.kudosActivityId,
            // Server-signed authorization for this athlete to press this
            // notification's buttons — the SW's stand-in for the bearer token
            // it can't reach. See src/lib/auth/action-token.ts.
            actionToken: data.actionToken,
          },
          // `image` (expanded banner photo) isn't in TS's NotificationOptions lib
          // typing yet, though it's supported at runtime on platforms that honor
          // it (browsers ignore unknown notification options harmlessly).
          ...(data.image ? { image: data.image } : {}),
        } as NotificationOptions & { image?: string });
        // Tell the open app it arrived (2026-10-19): the first run's test push
        // confirms itself on screen ("it arrived, everything works") instead of
        // asking the member whether they saw something.
        try {
          const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
          for (const w of wins) w.postMessage({ type: 'mc:push-shown', tag: data.tag ?? null });
        } catch { /* nothing open, or the engine has no clients API */ }
        // Delivery receipt. This is the ONLY evidence anywhere in the system
        // that a push actually reached a phone: Apple returns 201 for an
        // endpoint that is still registered but no longer bound to a live
        // service worker, so the send path's success status proves nothing.
        // Measured on a real device: four endpoints, three of them ghosts, took
        // 52 consecutive sends with 201 and displayed none of them.
        //
        // Only reached when showNotification above resolved, so it means "this
        // device displayed it" — not "the push service took it". Deliberately
        // after the await, so a slow/failing receipt can never delay or
        // suppress the notification itself.
        try {
          const sub = await self.registration.pushManager.getSubscription();
          if (sub) {
            await fetch('/api/push/receipt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ endpoint: sub.endpoint, nid: data.nid ?? null }),
            });
          }
        } catch { /* offline, or the receipt route is older than this SW — the notification still showed */ }
      } catch { /* see comment above — never let this break badge updates below */ }
      // App-icon badge count (iOS 16.4+ installed PWA). Guard: not all engines
      // expose it, and clearing needs the count param on iOS.
      if (typeof data.badge === 'number' && 'setAppBadge' in self.navigator) {
        try {
          if (data.badge > 0) await (self.navigator as Navigator).setAppBadge(data.badge);
          else await (self.navigator as Navigator).clearAppBadge();
        } catch { /* badging unsupported / denied — ignore */ }
      }
    })(),
  );
});

// A service worker can't read the Supabase session (it lives in localStorage, in
// the page), so an action button has no bearer token to send. Instead the send
// path signs a token scoped to this athlete and this exact action and ships it in
// the push payload; forwarding it here is what makes the button authorized. An
// older notification that predates this (no token in its data) simply gets no
// header and is rejected — the same dead button it already was.
// The header name is spelled out rather than imported from action-token.ts:
// that module pulls in node:crypto, which must not end up in the service-worker
// bundle. Keep it in sync with ACTION_TOKEN_HEADER there.
function actionHeaders(token: string | undefined): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(token ? { 'x-action-token': token } : {}),
  };
}

// Tell every open tab an action fired so an already-mounted screen (e.g.
// AttendanceRSVP/AttendanceRoster, still showing the pre-action state) can
// refetch instead of silently going stale until a manual reload. `ok: false`
// also covers "the fetch resolved but the server rejected it" (4xx/5xx) —
// fetch() doesn't reject on those, so this is the only place that surfaces it.
async function broadcastAction(type: string, ok: boolean, extra: Record<string, unknown> = {}) {
  const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clientList) client.postMessage({ source: 'madregot-sw', type, ok, ...extra });
}

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  const notifData = (event.notification.data as {
    url?: string;
    athleteId?: string;
    rsvp?: { weekStart: string; day: number };
    kudosActivityId?: string;
    actionToken?: string;
  }) || {};
  const action = event.action;
  event.notification.close();

  // Action-button taps: perform the action directly in the background — no
  // need to open/focus the app at all, same as any native app's notification
  // actions (e.g. Gmail's "archive"). `event.action` is '' when the
  // notification BODY was tapped instead of a button, which falls through to
  // the normal open/focus/navigate behavior below.
  if (action === 'rsvp_yes' || action === 'rsvp_no') {
    if (notifData.athleteId && notifData.rsvp) {
      event.waitUntil(
        fetch('/api/attendance', {
          method: 'POST',
          headers: actionHeaders(notifData.actionToken),
          body: JSON.stringify({
            athleteId: notifData.athleteId,
            weekStart: notifData.rsvp.weekStart,
            day: notifData.rsvp.day,
            attending: action === 'rsvp_yes',
          }),
        })
          .then((r) => broadcastAction('rsvp', r.ok, { weekStart: notifData.rsvp!.weekStart, day: notifData.rsvp!.day }))
          .catch(() => broadcastAction('rsvp', false, { weekStart: notifData.rsvp!.weekStart, day: notifData.rsvp!.day })),
      );
    }
    return;
  }
  if (action === 'kudos') {
    if (notifData.athleteId && notifData.kudosActivityId) {
      event.waitUntil(
        fetch(`/api/activities/${notifData.kudosActivityId}/kudos`, {
          method: 'POST',
          headers: actionHeaders(notifData.actionToken),
          body: JSON.stringify({ athleteId: notifData.athleteId }),
        })
          .then((r) => broadcastAction('kudos', r.ok, { activityId: notifData.kudosActivityId }))
          .catch(() => broadcastAction('kudos', false, { activityId: notifData.kudosActivityId })),
      );
    }
    return;
  }

  const url = notifData.url || '/feed';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          const win = client as WindowClient;
          // Awaited, with a fallback. The rejection used to be dropped on the
          // floor: WebKit refuses navigate() for a client it considers out of
          // scope, and the app then simply came to the foreground on whatever
          // screen it was already on — which for an installed PWA is the
          // manifest start_url, i.e. the feed. That reads exactly like "I tapped
          // the notification and it just opened the feed", with nothing in the
          // payload to blame. openWindow is the documented way in.
          return win
            .navigate(url)
            .then(() => win.focus())
            .catch(() => self.clients.openWindow(url));
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
