'use client';

import { recordScreenKey } from '@/lib/screen-keys';
import useSWR, { SWRConfiguration } from 'swr';
import { bearerHeaders, invalidateBearerToken } from '@/lib/auth/bearer-headers';
import { trySilentReauth } from '@/lib/auth/silent-reauth';
import { getSupabase } from '@/lib/supabase/client';
import { withTimeout } from '@/lib/with-timeout';
import { errorCodeOfResponse } from '@/lib/api-error';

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

/** apiFetcher without the learning — for fetching ANOTHER screen's data ahead of time. */
export function prefetchApi<T = unknown>(url: string): Promise<T> {
  const running = inFlight.get(url);
  if (running) return running as Promise<T>;
  const p = fetchJson<T>(url).finally(() => inFlight.delete(url));
  inFlight.set(url, p);
  return p;
}

// No GET waits forever (2026-11-17, /dashboard/academy stuck on its skeleton):
// getSession() inside bearerHeaders sits behind auth-js's lock, and a fetch with no
// signal never settles on a dead connection. Either one held SWR's isLoading true
// for good, so the screen could not even show an error. Now they reject, SWR
// reports `error`, and the screen can offer "נסה שוב".
export const AUTH_TIMEOUT_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 20_000;

async function fetchJson<T>(url: string): Promise<T> {
  const headers = await withTimeout(bearerHeaders(false), AUTH_TIMEOUT_MS, 'auth');
  let res = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  // Only when we actually sent a credential. A 401 with no Authorization header
  // is just an unauthenticated caller, and bearerHeaders has already tried to
  // fix that; retrying would only repeat its work.
  if (res.status === 401 && headers.Authorization) {
    const fresh = await withTimeout(recoverFrom401(), AUTH_TIMEOUT_MS, 'reauth');
    // Exactly one retry. The recovery either produced a live token or cleared the
    // dead one, and neither outcome gets better by going round again.
    if (fresh) res = await fetch(url, { headers: { ...headers, Authorization: `Bearer ${fresh}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  }

  if (!res.ok) {
    // `code` is the stable thing a screen may switch on (docs/api-errors.md): the body's
    // own code, or the generic one for the status when the route sends none.
    const err = new Error(`Request failed: ${res.status}`) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = await errorCodeOfResponse(res);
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
export function useApi<T = unknown>(key: string | null, config?: SWRConfiguration) {
  const swr = useSWR<T>(key, apiFetcher, config);
  return {
    data: swr.data,
    error: swr.error,
    isLoading: swr.isLoading,
    isStale: swr.isValidating && swr.data !== undefined,
    mutate: swr.mutate,
  };
}
