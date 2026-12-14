/**
 * Public Supabase coordinates for GET /api/config. Reads NEXT_PUBLIC_* only and never the
 * service-role env var; refuses any key whose JWT role is not `anon` (or an `sb_secret_` key).
 */
export type PublicConfig = { supabaseUrl: string; supabaseAnonKey: string; minAppVersion?: string; updateUrl?: string };

/** Where the native "update available" screen sends the member: App Store or TestFlight, https only. */
const UPDATE_HOSTS = ['apps.apple.com', 'testflight.apple.com', 'itunes.apple.com'];
export function safeUpdateUrl(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !UPDATE_HOSTS.includes(u.hostname.toLowerCase())) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** "2.41.300" style only, so a typo can't lock every phone out (the app also refuses to block on junk). */
const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;

function jwtRole(key: string): string | null {
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof json?.role === 'string' ? json.role : null;
  } catch {
    return null;
  }
}

export function isPublicKey(key: string): boolean {
  if (!key) return false;
  if (key.startsWith('sb_secret_')) return false;
  if (key.startsWith('sb_publishable_')) return true;
  return jwtRole(key) === 'anon';
}

export function buildPublicConfig(env: Record<string, string | undefined>): PublicConfig | null {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseAnonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!supabaseUrl || !supabaseAnonKey || !isPublicKey(supabaseAnonKey)) return null;
  const rawMin = env.NATIVE_MIN_APP_VERSION?.trim();
  const minAppVersion = rawMin && VERSION.test(rawMin) ? rawMin : null;
  // n0112: the button on the native "update available" screen. Absent = the app uses its built-in link.
  const updateUrl = safeUpdateUrl(env.NATIVE_UPDATE_URL);
  return { supabaseUrl, supabaseAnonKey, ...(minAppVersion ? { minAppVersion } : {}), ...(updateUrl ? { updateUrl } : {}) };
}

