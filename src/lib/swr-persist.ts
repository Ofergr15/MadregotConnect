'use client';

import type { Cache, State } from 'swr';
import { APP_VERSION } from '@/lib/version';
import { getViewedPerson } from '@/lib/view-as-person';

// ═════════════════════════════════════════════════════════════════════════════
// A persistent SWR cache — the fix for "a refresh feels like a hard refresh".
//
// SWR's defaults (lib/api.ts) already give the app cache-first data with
// background revalidation, and inside a session that works: hopping feed →
// dashboard → feed paints instantly. But the cache was memory-only, so every
// full document load — a reload, reopening the installed PWA, iOS discarding the
// web view while you were in another app — started from ZERO. Which is why the
// same screen that appears instantly on a tab switch shows a spinner and then
// pops in three waves when you pull to refresh: not slow requests, an empty
// cache. The `(app)` shell makes it worse by holding a full-screen spinner until
// /api/auth/me answers, so nothing at all is on screen for a whole round trip.
//
// With this, a reload paints the last answer immediately and SWR replaces it as
// the network catches up.
//
// ── What this puts on the device ─────────────────────────────────────────────
// Personal club data, in localStorage: whatever GET the app has made through
// useApi — this member's runs and paces, the feed they can see, teammate names.
// It is the same data the screen was already showing and nothing that wasn't
// already readable by this session, but it now RESTS on the device between
// sessions, so:
//   • It is scoped to one identity and discarded when that changes (see
//     `identityFingerprint`) — signing in as somebody else on a shared phone must
//     never paint the previous person's numbers.
//   • signOutEverywhere() wipes it, via clearIdentityKeys().
//   • It carries APP_VERSION and is discarded on a deploy, so a changed response
//     shape can't be restored into a screen that no longer understands it — all
//     but CROSS_RELEASE_KEYS, below, which the feed page renders behind a
//     QuietBoundary.
// Do NOT reach for this to store anything the API doesn't already hand this
// session — it is a cache, not a store.
// ═════════════════════════════════════════════════════════════════════════════

const STORAGE_KEY = 'mc_swr_cache_v1';

/** Serialized size caps. localStorage is ~5 MB for the whole origin, and it is
 *  shared with the Supabase session, the identity keys and the onboarding flags —
 *  none of which may be squeezed out by a cached feed. A single oversized entry
 *  (a long feed page with per-km splits) is skipped rather than allowed to consume
 *  the budget alone. */
const MAX_ENTRY_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;

/** Coalesce the writes: SWR touches the cache several times per request (start
 *  revalidating → data → stop), and a page load is dozens of those. */
const FLUSH_DEBOUNCE_MS = 1500;

/**
 * Responses that must never rest on the device (CLAUDE.md 2026-09-07: "if you add a
 * route whose response should never touch disk, it needs an explicit skip"). Pain
 * reports are named health data with a body location, and the club shares phones.
 */
const NEVER_PERSIST = [
  // Every runner's line of a day, for pictures that are sent: always as the server cuts it now.
  /\/api\/pack-stories/,
  // The leads screen: applicants' names, contact details and staff notes, read on a
  // shared iPad. Staff-only on the server; must never rest on the device.
  /\/api\/admin\/leads/,
  // Messages to groups that were not sent yet, and who decided about them: the owner's alone.
  /\/api\/admin\/send-approvals/,
  // Who uses the app, by name: the super user's alone.
  /\/api\/admin\/usage/,
  // The U21 contact requests: names and phones of minors, for admins alone.
  /\/api\/u21\/contact/,
  // The file library: names of club files, for admins alone.
  /\/api\/admin\/files/,
  // What sponsors give: an admin's list, and one member's own part of it.
  /\/api\/admin\/sponsors/, /\/api\/sponsors\/benefits/,
  // Staff lists with a phone number in them: people on their way in, a coach's day, the club's people.
  /\/api\/academy\/(coach-today|candidates|registrations|migration)/, /\/api\/admin\/(people|entry-queue)/,
  // The club's lists and the requests to join, with e-mail addresses for staff. A runner's own `/api/athletes/<id>/...` stays.
  /\/api\/admin\/(registrations|roles|users)/, /\/api\/athletes(\?|$)/,
  // Somebody else's conversation, read by staff: for whoever covers it closes with the cover, and nothing of it stays.
  /\/api\/academy\/threads\/messages\?(.*&)?athleteId=/,
  // Health declarations: a member's own, the managers' and the coaches' list.
  /\/health-declaration/,
  /\/api\/pain-reports/, /\/api\/workout-feedback/, /\/api\/feedback-prompts/, /\/api\/packs\/[^/]+\/pain-answers/];

/**
 * `/api/academy/me` of somebody else: a coach gets the trainee's phone in it (and the tests, the pain, the notes). The viewer's own stays,
 * it is their home. An account known by its email alone has no own one.
 */
export function isSomeoneElsesTrainee(key: string): boolean {
  if (!/^\/api\/academy\/me(\?|$)/.test(key)) return false;
  let own = '';
  try { own = localStorage.getItem('athlete_id') || ''; } catch { /* nobody known: not theirs */ }
  return !own || new URLSearchParams(key.split('?')[1] ?? '').get('athleteId') !== own;
}

export function neverPersisted(key: string): boolean {
  return NEVER_PERSIST.some((re) => re.test(key)) || isSomeoneElsesTrainee(key);
}

/**
 * The answers behind the cards ABOVE the feed (NextSessionCard, FeedHighlightCard,
 * QualitySessionRow, PushDeadBanner),
 * kept across a deploy. The saved feed page survives one (lib/feed/feed-cache), so
 * the first open after a release paints yesterday's runs at once; with these
 * dropped, those two cards rendered nothing and then arrived a second later,
 * pushing the whole list down 360 px in front of the reader (lab, 2026-10-16). A
 * shape a new card can't read is caught by the QuietBoundary around each card,
 * which hides it until the fresh answer lands.
 */
export const CROSS_RELEASE_KEYS = [
  // The shell's gate (app/(app)/layout.tsx) waits for this one when it isn't cached:
  // ~1.4 s of spinner on the first open after every deploy. Within a release it is
  // already trusted from the cache and re-checked behind the screen; a flat object
  // of optional flags, so an older answer can't break a reader.
  '/api/auth/me',
  '/api/dashboard/weekly',
  '/api/my-watch',
  '/api/reminder-config',
  '/api/feed/highlight',
];
interface Persisted {
  v: string;
  id: string;
  e: [string, unknown][];
}

/**
 * Who this cache belongs to. Both keys, because the app has two login paths and
 * an account can arrive by either — an admin has `coach_email`, a runner who
 * signed in through Strava has only `athlete_id`.
 *
 * An empty string means "nobody is signed in", and nothing is persisted for that
 * state: there is no one to scope it to, and a public visitor's landing page has
 * nothing worth restoring.
 */
export function identityFingerprint(): string {
  try {
    const id = localStorage.getItem('athlete_id') || '';
    const email = localStorage.getItem('coach_email') || '';
    // Viewing the academy as somebody else (lib/view-as-person.ts) is a different
    // cache: what was fetched as them must never come back as the super user's own.
    const as = getViewedPerson()?.id;
    return id || email ? `${id}|${email}${as ? `|as:${as}` : ''}` : '';
  } catch {
    return ''; // private mode — memory-only cache, which is the right answer there
  }
}

/**
 * Whether `current` is still `owner`, at most with a key filled in. Not plain
 * equality: the feed page fills in `coach_email` for staff after the page opened,
 * which only completes the fingerprint. Losing a key is NOT the same person: it used
 * to be accepted, and `a1|c` → `|c` → `a2|c`, one step at a time, saved athlete a1's
 * answers as a2's (#291).
 */
function sameOrFuller(owner: string, current: string): boolean {
  const [idA = '', emailA = '', asA] = owner.split('|');
  const [idB = '', emailB = '', asB] = current.split('|');
  if (asA !== asB) return false;
  if ((idA && idA !== idB) || (emailA && emailA !== emailB)) return false;
  return !!(idB || emailB);
}

/**
 * D-09: whether answers read for `owner` may still be shown to `current` — the same
 * person, at most with a key filled in (sameOrFuller). '' on either side is nobody, so
 * an answer read signed out is never kept for a sign-in, nor the other way round.
 */
export function samePerson(owner: string, current: string): boolean {
  if (!owner || !current) return owner === current;
  return owner === current || sameOrFuller(owner, current);
}

/** Every live provider's "the person signed out" hook (see clearPersistedSWRCache). */
const liveProviders = new Set<() => void>();

/** Whether this page restored answers saved by an older release (see load). */
let restoredOlderRelease = false;
/** Set once those were dropped: this page still holds them in memory, and the reload
 *  that follows fires `pagehide`, which would save them again as this release's. */
let droppedOlderRelease = false;

/**
 * Called by the app's error boundary: if what crashed may have been an older release's
 * answer, drop the saved cache and say so (once per tab and release, so a real bug
 * cannot loop). Per release, not per tab only (Sentry MADREGOT-WEB-J/E): the installed
 * app keeps one tab open across many deploys, and after the first drop every later
 * deploy's older answer reached the crash screen instead of a fresh redraw.
 */
export function dropOlderReleaseCache(): boolean {
  if (typeof window === 'undefined' || !restoredOlderRelease) return false;
  try {
    if (sessionStorage.getItem('mc_swr_dropped') === APP_VERSION) return false;
    sessionStorage.setItem('mc_swr_dropped', APP_VERSION);
  } catch { return false; }
  restoredOlderRelease = false;
  droppedOlderRelease = true;
  removeStored();
  return true;
}

function removeStored(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing we can do, and nothing that should break a sign-out */
  }
}

/**
 * Remove the persisted cache. Called from clearIdentityKeys() on sign-out, so it also
 * empties the in-memory cache of a page that has had somebody signed in: the next
 * person to sign in on that page must not be painted the last one's answers, and the
 * page never saves again (#291).
 */
export function clearPersistedSWRCache(): void {
  removeStored();
  liveProviders.forEach((retire) => retire());
}

/**
 * What SWR keeps per key is `{ data, error, isLoading, isValidating, _k }`.
 * Only `data` is worth restoring — and the rest is actively wrong to restore: a
 * persisted `error` would render a failure screen for a request that never ran,
 * and a persisted `isValidating: true` describes an in-flight fetch that died
 * with the page.
 */
function dataOf(value: State<unknown> | undefined): unknown {
  if (!value || typeof value !== 'object') return undefined;
  return value.data;
}

type CacheMap = Map<string, State<unknown>>;

function load(map: CacheMap, identity: string): void {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Persisted;
    // A different person, or a different deploy — either makes the whole blob
    // unusable, so drop it now rather than leaving it to be overwritten later.
    if (parsed?.id !== identity || !Array.isArray(parsed.e)) {
      removeStored();
      return;
    }
    // Another deploy: only the cards above the feed are carried over.
    // Every key across a release now, not only the feed's (Ofer 2026-10-20: "half a
    // second a screen, tops"): there are several releases a day, and dropping the rest
    // made almost every open start empty. A screen that cannot read an older answer
    // throws, and the app's error boundary drops this cache once and redraws it fresh
    // (dropOlderReleaseCache) — the cost of a shape change is one redraw, not a crash.
    const sameRelease = parsed.v === APP_VERSION;
    restoredOlderRelease = !sameRelease;
    for (const [key, data] of parsed.e) {
      if (typeof key === 'string' && !neverPersisted(key)) map.set(key, { data });
    }
  } catch {
    removeStored();
  }
}

function save(map: CacheMap, identity: string, unowned: Set<unknown>): void {
  const entries: [string, unknown][] = [];
  let total = 0;
  // Newest first, so a full budget keeps the screens the member opened LAST. The
  // map is kept in last-written order (see the proxy's `set`); walking it oldest
  // first and stopping at the cap meant whatever the session touched first (the
  // shell, the feed) filled the 1 MB and every screen opened afterwards — settings,
  // academy, club updates — was never saved, so each cold open of them painted
  // skeletons until the network answered.
  for (const [key, value] of Array.from(map).reverse()) {
    // `$`-prefixed keys are SWR's own internals (useSWRInfinite's composite keys,
    // request/length bookkeeping). Nothing in this app creates them, and none of
    // them means anything to a fresh page.
    if (typeof key !== 'string' || key.startsWith('$')) continue;
    if (neverPersisted(key)) continue;
    // Written while nobody was signed in: there is no one it can be saved as.
    if (unowned.has(key)) continue;
    const data = dataOf(value);
    if (data === undefined) continue;
    let serialized: string;
    try {
      serialized = JSON.stringify(data);
    } catch {
      continue; // not round-trippable (a Blob, a cycle) — it can be refetched
    }
    if (!serialized) continue;
    // UTF-16 units, which is what browsers actually charge localStorage in.
    const size = serialized.length;
    if (size > MAX_ENTRY_BYTES) continue;
    // Skip, not stop: a smaller, older answer may still fit.
    if (total + size > MAX_TOTAL_BYTES) continue;
    total += size;
    entries.push([key, data]);
  }
  // Back to oldest first, so `load` rebuilds the same recency order.
  entries.reverse();
  const blob: Persisted = { v: APP_VERSION, id: identity, e: entries };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(blob));
  } catch {
    // Quota. Drop what's there rather than leaving a half-written or stale blob
    // behind — the app's own identity keys matter more than a warm cache.
    removeStored();
  }
}

/**
 * The `provider` for SWRConfig. Returns a Map that reads itself from localStorage
 * on creation and writes itself back on a debounce.
 *
 * `pagehide` as well as the debounce, and `visibilitychange` as well as that:
 * on iOS a PWA that gets backgrounded and then discarded may never run
 * `beforeunload` at all, and "the cache is only warm if you closed the app
 * politely" is not a feature anyone would notice working.
 */
export function persistedCacheProvider(): Cache<unknown> {
  const map: CacheMap = new Map();
  if (typeof window === 'undefined') return map;

  const identity = identityFingerprint();
  // Restoring only ever happens for a browser that is already signed in. When it
  // isn't, drop whatever a previous session left, so the next person to sign in on
  // this device starts clean even if the last one never signed out.
  if (identity) load(map, identity);
  else removeStored();

  // The writer is attached either way, NOT only when there was an identity to
  // restore: signing in is a soft navigation, so this provider is constructed
  // once, before there is anybody to scope a cache to, and stays for the whole
  // session. Bailing out here meant the session right after a login was the one
  // that never got a warm cache. `flush` re-reads the identity and does nothing
  // while there still isn't one.
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Whose answers are in `map`: the first person this page saw signed in, taken at
  // the first read, write or flush that sees them. It only ever moves to a FULLER
  // fingerprint of the same person (sameOrFuller); any other change empties the map
  // and retires the page.
  let owner = identity;
  // Somebody has been signed in on this page at some point. After that, an answer
  // that lands while nobody is signed in may be the last person's request finishing
  // late, so the next sign-in starts from an empty map rather than adopting it.
  let hadOwner = !!identity;
  // The identity changed under this page (a sign-out, a second sign-in, "view as",
  // which switches and then navigates so `pagehide` lands here). This page never
  // saves again; the next page starts clean. It still TRACKS who its memory belongs
  // to: a retired page that stopped looking let a third sign-in (B → C) read B's
  // answers straight out of memory (cross-user leak, 2026-12-19).
  let retired = false;
  // Keys last written while nobody was signed in (#291): never saved as anybody's.
  const unowned = new Set<unknown>();
  const empty = () => {
    map.clear();
    unowned.clear();
  };
  const retire = (next: string) => {
    retired = true;
    owner = next;
    empty();
    removeStored();
  };
  liveProviders.add(() => {
    // A sign-out on this page: whatever is in memory belongs to somebody who has
    // just left, retired page or not. With nobody signed in (clearLocalIdentity()
    // making room for a first login) the memory is emptied but the page keeps
    // saving, so the session right after that login still gets a warm cache.
    if (owner) retire('');
    else empty();
  });
  /**
   * Re-read who is signed in, and make sure the memory holds nothing of anybody
   * else before it is read or written. Returns who may SAVE: '' = save nothing.
   *
   * Run on reads as well as writes (2026-12-19). Checking only on a write meant an
   * account switch on a live page (a sign-in that sets the identity keys over the
   * previous person's without a sign-out in between, a soft navigation) served the
   * first person's answers from memory to every screen the second one opened, until
   * that screen's own fetch happened to write.
   */
  const track = (): string => {
    const current = identityFingerprint();
    if (current === owner) return retired ? '' : current;
    if (!owner) {
      // '' → somebody. A first sign-in on a page that never had anybody keeps what
      // it fetched signed out (unowned, so it is still never saved as theirs).
      if (hadOwner) empty();
      owner = current;
      if (current) hadOwner = true;
      return retired ? '' : current;
    }
    if (current && sameOrFuller(owner, current)) {
      owner = current;
      return retired ? '' : current;
    }
    retire(current);
    return '';
  };
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    const current = track();
    if (!current || droppedOlderRelease) {
      removeStored();
      return;
    }
    save(map, current, unowned);
  };
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(flush, FLUSH_DEBOUNCE_MS);
  };

  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });

  // A Proxy rather than a Map subclass: SWR's cache interface is duck-typed
  // (`get`/`set`/`delete`/`keys`), and subclassing Map means every internal call
  // goes through the override — including the reads, which is pure overhead on
  // the hot path. This intercepts only the two that dirty it.
  return new Proxy(map, {
    // `target` as the receiver throughout, never the proxy: Map's methods and its
    // `size` getter are all built-ins that check their `this` for internal slots,
    // and a proxy doesn't have them — reading `.size` through the proxy would
    // throw "called on incompatible receiver".
    get(target, prop) {
      if (prop === 'set' || prop === 'delete') {
        const fn = Reflect.get(target, prop, target) as (...a: unknown[]) => unknown;
        return (...args: unknown[]) => {
          // Who this write belongs to, checked before it lands: a changed identity
          // empties the map first, so the new answer is never mixed with the old.
          const who = track();
          const key = args[0];
          if (prop === 'set' && !who) unowned.add(key);
          else unowned.delete(key);
          // A write moves the key to the end: Map order is then recency order,
          // which is what `save` trims by when the budget is full.
          if (prop === 'set') target.delete(key as string);
          const result = fn.apply(target, args);
          schedule();
          return result;
        };
      }
      // Reads are checked too: SWR paints a screen from `get` before it fetches, so
      // this is where a previous person's answer would reach the screen.
      if (prop === 'get' || prop === 'has' || prop === 'keys' || prop === 'entries' || prop === 'values' || prop === 'forEach') {
        const fn = Reflect.get(target, prop, target) as (...a: unknown[]) => unknown;
        return (...args: unknown[]) => {
          track();
          return fn.apply(target, args);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
