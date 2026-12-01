import { createServerClient } from '@/lib/supabase/server';

// ═════════════════════════════════════════════════════════════════════════════
// The native app's "update available" gate, editable WITHOUT a redeploy (r17, owner 01.12).
//
// app_settings key `native_min_version`, value = JSON text:
//   { "min": "2.42.0", "soft": "2.43.0", "updateUrl": "https://testflight.apple.com/join/…" }
//   min        below it the app shows the blocking "יש גרסה חדשה" screen
//   soft       below it (but not below min) a dismissible "יש גרסה חדשה" banner
//   updateUrl  the button's link — https on Apple's own hosts only
// Every field is optional. GET /api/config reads it and the row wins over the env
// (NATIVE_MIN_APP_VERSION, and NATIVE_UPDATE_URL once #454 lands); no row = the env as before.
//
// Fails OPEN: no row, junk JSON, a junk version or a DB error all mean "no row" — a typo
// here must never lock every phone out (the app also refuses to block on junk).
// Only these three validated strings ever leave this module; nothing else in app_settings is read.
// ═════════════════════════════════════════════════════════════════════════════

export const NATIVE_MIN_VERSION_KEY = 'native_min_version';

export interface NativeVersionGate {
  minAppVersion?: string;
  softAppVersion?: string;
  updateUrl?: string;
}

/** "2.41.300" style only: 1–4 dot-separated groups of 1–4 digits. */
const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const UPDATE_HOSTS = ['apps.apple.com', 'testflight.apple.com', 'itunes.apple.com'];
const MAX_VALUE_CHARS = 1_024;

export function safeVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return VERSION.test(v) ? v : null;
}

/** https on Apple's App Store / TestFlight hosts, no credentials, no port. Anything else → null. */
export function safeAppleUpdateUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  if (!v || v.length > 512) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!UPDATE_HOSTS.includes(u.hostname.toLowerCase())) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** The stored text → the validated gate; null when nothing usable is in it. */
export function parseNativeMinVersion(value: string | null | undefined): NativeVersionGate | null {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_VALUE_CHARS) return null;
  let j: unknown;
  try {
    j = JSON.parse(value);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  const min = safeVersion(o.min);
  const soft = safeVersion(o.soft);
  const updateUrl = safeAppleUpdateUrl(o.updateUrl);
  const out: NativeVersionGate = {
    ...(min ? { minAppVersion: min } : {}),
    ...(soft ? { softAppVersion: soft } : {}),
    ...(updateUrl ? { updateUrl } : {}),
  };
  return Object.keys(out).length ? out : null;
}

/** The value written by PUT /api/admin/native-min-version (validated the same way it is read). */
export function serializeNativeMinVersion(input: { min?: unknown; soft?: unknown; updateUrl?: unknown }):
  | { ok: true; value: string; gate: NativeVersionGate }
  | { ok: false; error: 'bad-min' | 'bad-soft' | 'bad-url' } {
  const pick = (raw: unknown, check: (v: unknown) => string | null, error: 'bad-min' | 'bad-soft' | 'bad-url') => {
    if (raw === undefined || raw === null || raw === '') return { ok: true as const, v: null };
    const v = check(raw);
    return v ? { ok: true as const, v } : { ok: false as const, error };
  };
  const min = pick(input.min, safeVersion, 'bad-min');
  if (!min.ok) return min;
  const soft = pick(input.soft, safeVersion, 'bad-soft');
  if (!soft.ok) return soft;
  const url = pick(input.updateUrl, safeAppleUpdateUrl, 'bad-url');
  if (!url.ok) return url;
  const stored = { ...(min.v ? { min: min.v } : {}), ...(soft.v ? { soft: soft.v } : {}), ...(url.v ? { updateUrl: url.v } : {}) };
  const value = JSON.stringify(stored);
  return { ok: true, value, gate: parseNativeMinVersion(value) ?? {} };
}

type Db = ReturnType<typeof createServerClient>;

/** One read of the one key. Any failure → null (the env fallback applies). */
export async function readNativeMinVersion(db?: Db): Promise<NativeVersionGate | null> {
  try {
    const client = db ?? createServerClient();
    const { data, error } = await client.from('app_settings').select('value').eq('key', NATIVE_MIN_VERSION_KEY).maybeSingle();
    if (error) return null;
    return parseNativeMinVersion((data as { value?: string } | null)?.value ?? null);
  } catch {
    return null;
  }
}
