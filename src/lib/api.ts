'use client';

import { recordScreenKey } from '@/lib/screen-keys';
import { useEffect, useState } from 'react';
import useSWR, { preload, SWRConfiguration } from 'swr';
import { bearerHeaders, invalidateBearerToken } from '@/lib/auth/bearer-headers';
import { trySilentReauth } from '@/lib/auth/silent-reauth';
import { getSupabase } from '@/lib/supabase/client';
import { withTimeout } from '@/lib/with-timeout';
import { reportClientFetchError } from '@/lib/sentry/report-client-fetch';
import { identityFingerprint, samePerson } from '@/lib/swr-persist';

// The app's OLD auth convention was an `x-user-email` header, read from the
// coach/athlete email in localStorage. It was forgeable — just a string the
// client picks — and it's gone from both sides now: no route reads it (see
// resolveVerifiedCaller in src/lib/auth/self-or-staff.ts) and nothing here sends
// it. Everything below carries the verified Supabase session instead.

/**
 * Headers for a hand-written fetch: the verified bearer token, same as the SWR
 * fetcher. Pass `true` when there's a JSON body.
 *
 * Pass `false` (the default) for GET/DELETE and for FormData — fetch has to set
 * the multipart boundary itself.
 */
export async function apiHeaders(includeJson = false): Promise<Record<string, string>> {
  return bearerHeaders(includeJson);
}

/**
 * Recovers from a 401 on a request that DID carry a token.
 *
 * ⚠️ The failure this exists for. `bearerHeaders()` re-mints a session only when
 * there is no session at all — but a token can be present, well-formed, correctly
 * signed and unexpired and STILL be dead, because Supabase revoked the session it
 * names. (Until 2026-09-05 the app did that to itself on every login: see
 * lib/auth/synthetic-session.ts.) In that state `getSession()` keeps handing the
 * corpse out, `autoRefreshToken` can't refresh it either, and every gated route
 * 401s — so the whole app rendered a "try again" button whose only possible
 * outcome was the same 401. Clearing site data was the only escape.
 *
 * So: re-mint once. If the browser can't prove it ever logged in, clear the dead
 * session so the app falls through to its login screen — a wrong screen the user
 * can act on beats a right screen that can't load.
 *
 * `scope: 'local'` is deliberate: the default 'global' asks Supabase to revoke
 * server-side sessions, which for an already-orphaned token means a pointless
 * failing round trip, and on a shared account would sign out the user's other
 * devices — the exact harm this whole change is undoing.
 */
async function recoverFrom401(): Promise<string | null> {
  // bearerHeaders caches the token for most of its lifetime, and the token that
  // just 401'd is exactly the one it would hand out again — drop it first, so the
  // recovery below is what the next request reads rather than the corpse.
  invalidateBearerToken();
  const token = await trySilentReauth();
  if (token) return token;
  try {
    await getSupabase().auth.signOut({ scope: 'local' });
  } catch {
    // Nothing to do about it, and throwing here would replace a 401 the caller
    // knows how to render with an exception it doesn't.
  }
  return null;
}

// Doing this here means every useApi() GET in the app authenticates properly
// without touching each caller.
// Identical GETs that are already in flight share one request. On a feed open
// /api/auth/me and /api/athletes/me each went out twice in the same millisecond
// (lab trace 2026-10-13): several screens ask for the same answer at once.
const inFlight = new Map<string, Promise<unknown>>();

export function apiFetcher<T = unknown>(url: string): Promise<T> {
  // Learn which screen asks for what, so it can be fetched before it opens (ScreenPrefetch).
  recordScreenKey(url);
  return prefetchApi<T>(url);
}

/**
 * SWR's `preload` for an app GET, safe to fire and forget (Sentry WEB-E / WEB-J, /feed).
 *
 * `preload` hands back the request's promise and nothing else holds a handler on it
 * until a useSWR for the same key mounts. The callers dropped it, so every failed
 * warm-up (a 500, a timeout, a dropped connection, no session yet) reached the page as
 * an unhandled rejection and Sentry filed it, often with whatever odd value the
 * rejection carried. The catch below is attached to a branch: the promise SWR keeps
 * still rejects, so a screen that later reads the key sees the failure as before.
 */
export function preloadApi(url: string): void {
  try {
    const req = preload(url, apiFetcher) as Promise<unknown> | undefined;
    if (req && typeof req.catch === 'function') req.catch(() => undefined);
  } catch {
    // A warm-up is never the reason a screen fails.
  }
}

/**
 * A rejection that isn't an Error (a string, a plain object, an Event) as a real Error
 * that says which request it was, so a report reads "GET /api/x failed: ..." rather
 * than a bare value. Errors pass through untouched (their name drives the timeout
 * handling below).
 */
export function asRequestError(err: unknown, url: string): Error {
  if (err instanceof Error) return err;
  let what: string;
  try { what = typeof err === 'string' ? err : JSON.stringify(err) ?? String(err); } catch { what = String(err); }
  return new Error(`GET ${url.split('?')[0]} failed: ${what || 'no reason given'}`.slice(0, 300), { cause: err });
}

/** apiFetcher without the learning — for fetching ANOTHER screen's data ahead of time. */
export function prefetchApi<T = unknown>(url: string): Promise<T> {
  // Shared only within one identity (2026-12-19): keyed by the URL alone, a request
  // the previous person started just before an account switch was handed to the
  // next person's identical GET, and its answer landed in their cache.
  const key = `${identityFingerprint()}\n${url}`;
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;
  const p = fetchJson<T>(url).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

// No GET waits forever (2026-11-17, /dashboard/academy stuck on its skeleton):
// getSession() inside bearerHeaders sits behind auth-js's lock, and a fetch with no
// signal never settles on a dead connection. Either one held SWR's isLoading true
// for good, so the screen could not even show an error. Now they reject, SWR
// reports `error`, and the screen can offer "נסה שוב".
export const AUTH_TIMEOUT_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 20_000;

// A screen opened from a push (2026-12-15, the entry queue) can send its first
// GET before auth-js has restored the session from storage: no token, a 401, and
// a failure card that heals itself a few seconds later. So the first request that
// finds no token waits — once per page load, bounded — for the session to settle.
export const SESSION_RESTORE_WAIT_MS = 3_000;
let sessionWait: Promise<void> | null = null;

/** Resolves when auth-js reports a session (or says there is none), or after `ms`. */
export function waitForSessionRestore(ms = SESSION_RESTORE_WAIT_MS): Promise<void> {
  if (sessionWait) return sessionWait;
  sessionWait = new Promise<void>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    const done = () => {
      clearTimeout(timer);
      try { unsubscribe?.(); } catch { /* nothing to undo */ }
      resolve();
    };
    const timer = setTimeout(done, ms);
    try {
      const { data } = getSupabase().auth.onAuthStateChange((event, session) => {
        if (session?.access_token || event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') done();
      });
      unsubscribe = () => data.subscription.unsubscribe();
    } catch {
      done();
    }
  });
  return sessionWait;
}

/** Tests only. */
export function resetSessionRestoreWait(): void {
  sessionWait = null;
}

async function fetchJson<T>(url: string): Promise<T> {
  let res: Response;
  let headers: Record<string, string>;
  let waited = false;
  try {
    headers = await withTimeout(bearerHeaders(false), AUTH_TIMEOUT_MS, 'auth');
    if (!headers.Authorization) {
      await waitForSessionRestore();
      waited = true;
      headers = await withTimeout(bearerHeaders(false), AUTH_TIMEOUT_MS, 'auth');
    }
    res = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

    if (res.status === 401 && headers.Authorization) {
      const fresh = await withTimeout(recoverFrom401(), AUTH_TIMEOUT_MS, 'reauth');
      // Exactly one retry. The recovery either produced a live token or cleared the
      // dead one, and neither outcome gets better by going round again.
      if (fresh) res = await fetch(url, { headers: { ...headers, Authorization: `Bearer ${fresh}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } else if (res.status === 401) {
      // Sent with no credential: the session may simply not have been restored yet.
      // Wait for it (if this request hasn't already) and try once more with
      // whatever it produced — only if that is now a token.
      if (!waited) await waitForSessionRestore();
      const retry = await withTimeout(bearerHeaders(false), AUTH_TIMEOUT_MS, 'auth');
      if (retry.Authorization) {
        headers = retry;
        res = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      }
    }
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') reportClientFetchError(url, 'timeout');
    throw asRequestError(err, url);
  }

  // Every non-2xx is reported, except a 401 that never carried a credential —
  // that is a signed-out caller, not a fault.
  if (!res.ok && !(res.status === 401 && !headers.Authorization)) reportClientFetchError(url, res.status);

  if (!res.ok) {
    const err = new Error(`Request failed: ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// The native-feel defaults: show cached data instantly, keep it on the screen
// while revalidating in the background, refresh when the app regains focus or
// reconnects, and dedupe bursts. Individual hooks can override.
export const SWR_DEFAULTS: SWRConfiguration = {
  fetcher: apiFetcher,
  revalidateOnFocus: true,
  revalidateOnReconnect: true,
  keepPreviousData: true,
  // 30 s, was 4 s (2026-10-20 speed pass): every screen mounts the shell's ~15 reads
  // (header, badges, setup, what's new …), and with a 4 s window each tap to another
  // screen sent all of them again — 30 requests a screen, measured. Within 30 s the
  // cached answer is the answer; an action that changes data calls mutate(), which is
  // not deduplicated.
  dedupingInterval: 30_000,
  // Coming back to the app re-checks at most once a minute (default 5 s): a glance at
  // another app no longer sets off a burst of a dozen requests.
  focusThrottleInterval: 60_000,
  errorRetryCount: 2,
};

// Thin typed wrapper so screens replace their useEffect+fetch+useState triads
// with one line. `key` null → skip (e.g. before athleteId is known). Returns the
// familiar { data, error, isLoading, mutate }, plus `isStale` (showing cached
// data while a refresh is in flight) for skeleton/opacity decisions in Phase 2.
/** How long a patient screen shows its skeleton before a failure may replace it. */
export const FIRST_LOAD_GRACE_MS = 6_000;

export interface UseApiOptions {
  /**
   * Opt-in (2026-12-15, the entry queue opened from a push): don't show a first-load
   * failure while SWR is still retrying, nor inside the first `FIRST_LOAD_GRACE_MS`
   * (or the number given). A cold route or a session still restoring fails once and
   * then answers; the coach should see the skeleton, not "we couldn't load". Retries
   * use a short 1 s / 2 s backoff instead of SWR's ~5 s one.
   */
  patientFirstLoad?: boolean | number;
}

/** Pure: should a first-load error still be hidden behind the skeleton? */
export function holdFirstLoadError(s: { hasData: boolean; hasError: boolean; retriesExhausted: boolean; graceOver: boolean }): boolean {
  return s.hasError && !s.hasData && !(s.retriesExhausted && s.graceOver);
}

export function useApi<T = unknown>(key: string | null, config?: SWRConfiguration, options?: UseApiOptions) {
  const graceMs = options?.patientFirstLoad
    ? (typeof options.patientFirstLoad === 'number' ? options.patientFirstLoad : FIRST_LOAD_GRACE_MS)
    : 0;
  const [exhausted, setExhausted] = useState(false);
  const [graceOver, setGraceOver] = useState(graceMs === 0);
  useEffect(() => {
    if (!graceMs) return;
    setGraceOver(false);
    setExhausted(false);
    const t = setTimeout(() => setGraceOver(true), graceMs);
    return () => clearTimeout(t);
  }, [key, graceMs]);

  const maxRetries = config?.errorRetryCount ?? SWR_DEFAULTS.errorRetryCount ?? 2;
  const swrConfig: SWRConfiguration | undefined = graceMs
    ? {
        ...config,
        onSuccess: (...args) => { setExhausted(false); config?.onSuccess?.(...args); },
        onErrorRetry: (_err, _key, _cfg, revalidate, { retryCount }) => {
          if (retryCount > maxRetries) { setExhausted(true); return; }
          setTimeout(() => void revalidate({ retryCount }), Math.min(1000 * 2 ** (retryCount - 1), 4000));
        },
      }
    : config;
  // D-09: `keepPreviousData` keeps a mounted screen's last answer on screen while its
  // key re-reads. When the person changes under a mounted screen (an account switch
  // without a reload, "view as"), the provider's cache is emptied (lib/swr-persist), but
  // SWR's own kept copy is the previous person's. So until an answer lands for the person
  // signed in now, this hook keeps nothing: the screen shows its loading state, not them.
  // Same person (or the same one with a key filled in): exactly as before.
  const who = identityFingerprint();
  const [readFor, setReadFor] = useState(who);
  const keepsForWho = samePerson(readFor, who);
  const swr = useSWR<T>(key, apiFetcher, keepsForWho ? swrConfig : { ...swrConfig, keepPreviousData: false });
  useEffect(() => {
    // An answer on screen while the hook keeps nothing came from the cache, which holds
    // only the current person's: from here on it may be kept again.
    if (swr.data !== undefined && !samePerson(readFor, who)) setReadFor(who);
  }, [swr.data, readFor, who]);
  const hold = graceMs > 0 && holdFirstLoadError({
    hasData: swr.data !== undefined,
    hasError: !!swr.error,
    retriesExhausted: exhausted,
    graceOver,
  });
  return {
    data: swr.data,
    error: hold ? undefined : swr.error,
    isLoading: swr.isLoading || hold,
    isStale: swr.isValidating && swr.data !== undefined,
    /** A read is on its way, also the first one and one after a failure. */
    isValidating: swr.isValidating,
    mutate: swr.mutate,
  };
}
