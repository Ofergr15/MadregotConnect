import type { SupabaseClient } from '@supabase/supabase-js';
import { noteSwallowed } from '@/lib/errors/swallowed';

/**
 * A pause on NEW Garmin sign-ins from the website, shared by every server instance (one `app_settings` row, no migration).
 *
 * The website signs in to Garmin from our server's address. When Garmin answers 429 it does so after the password and the e-mailed
 * code, and the next members get the same answer: the refusals recorded 19.12 to 31.12 come in groups, minutes apart. The brake in
 * ./auth-guard is one minute and per instance, so on an evening when many connect each of them would spend a password and a code on it,
 * and every such try leaves from the address the club-wide sync uses too. While this holds, a new sign-in is answered at once with the time
 * to come back, and Garmin is not asked. Somebody who already has a code in hand may always finish: only new sign-ins wait.
 *
 * It fails OPEN: a row that is missing, unreadable or nonsense means no pause. The app's own connect never reads it.
 */
export const SITE_HOLD_KEY = 'garmin_site_hold';
export const HOLD_MIN_MS = 5 * 60_000;
export const HOLD_MAX_MS = 15 * 60_000;
/** A refusal this soon after the last pause ended is the same limit: the pause gets longer. */
const SAME_LIMIT_MS = 30 * 60_000;

interface Hold { until: number; ms: number }

/** The stored pause, or null for anything that is not one. One that ends later than we ever set is not believed. */
export function parseHold(value: unknown, now = Date.now()): Hold | null {
  if (typeof value !== 'string') return null;
  try {
    const v = JSON.parse(value) as { until?: unknown; ms?: unknown } | null;
    if (typeof v?.until !== 'number' || typeof v.ms !== 'number' || !Number.isFinite(v.until) || !Number.isFinite(v.ms)) return null;
    return v.until - now > HOLD_MAX_MS + 60_000 ? null : { until: v.until, ms: v.ms };
  } catch {
    return null;
  }
}

/** 5 minutes, then 10, then 15 while Garmin goes on refusing. A pause that still holds is left as it is: tries already on their way don't push it. */
export function nextHold(before: Hold | null, now = Date.now()): Hold {
  if (before && before.until > now) return before;
  const same = before != null && now - before.until < SAME_LIMIT_MS;
  const ms = same ? Math.min(HOLD_MAX_MS, before.ms + HOLD_MIN_MS) : HOLD_MIN_MS;
  // On a whole minute, because the member reads it as hh:mm.
  return { until: Math.ceil((now + ms) / 60_000) * 60_000, ms };
}

async function readHold(db: SupabaseClient, now: number): Promise<Hold | null> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', SITE_HOLD_KEY).maybeSingle();
  if (error) throw error;
  return parseHold((data as { value?: unknown } | null)?.value, now);
}

/** When a new sign-in may be tried (ms), or null when it may be tried now. */
export async function siteHoldUntil(db: SupabaseClient, now = Date.now()): Promise<number | null> {
  try {
    const hold = await readHold(db, now);
    return hold && hold.until > now ? hold.until : null;
  } catch (e) {
    noteSwallowed('garmin.site-hold.read', e);
    return null;
  }
}

/** Garmin itself answered 429. Never throws: the member's answer goes on. */
export async function startSiteHold(db: SupabaseClient, now = Date.now()): Promise<void> {
  try {
    const next = nextHold(await readHold(db, now).catch(() => null), now);
    const { error } = await db.from('app_settings').upsert({ key: SITE_HOLD_KEY, value: JSON.stringify(next), updated_at: new Date(now).toISOString() }, { onConflict: 'key' });
    if (error) throw error;
  } catch (e) {
    noteSwallowed('garmin.site-hold.write', e);
  }
}

/** Somebody got through: nobody waits any more. */
export async function endSiteHold(db: SupabaseClient): Promise<void> {
  try {
    const { error } = await db.from('app_settings').delete().eq('key', SITE_HOLD_KEY);
    if (error) throw error;
  } catch (e) {
    noteSwallowed('garmin.site-hold.end', e);
  }
}
