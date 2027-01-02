import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';

type Db = ReturnType<typeof createServerClient>;

/**
 * Which build of the iPhone app each person opened last. A phone is registered only when its notifications are on
 * (`athlete_devices`), so that alone leaves out everybody who said no. The app also says its build in the user agent of every
 * request, so the opening call (GET /api/auth/me) keeps it: one `client_events` row, `kind` = 'app_open', the build and the
 * person of the verified session. No device, system, place or screen. Swept with the table, after 90 days.
 */
export const APP_OPEN_KIND = 'app_open';
const AGAIN_AFTER_MS = 86_400_000;
const LOOK_BACK_MS = 30 * 86_400_000;

/** The app says its build in the user agent it sends anyway ("Madregot/123 CFNetwork/…"); a browser says none of ours. */
export const appBuildOf = (ua: string | null | undefined): string | null => /^Madregot\w*\/(\d[\d.]{0,15})(?:\s|$)/.exec(ua ?? '')?.[1] ?? null;

/** What a phone registers with is "2.41.506(55)"; older rows may hold "2.41.506+55", or "2.41.506" with no build. Only digits and dots come out. */
const VERSION = /^(\d+(?:\.\d+){0,3})(?:\+(\d{1,6}(?:\.\d{1,6})?)| ?\((\d{1,6}(?:\.\d{1,6})?)\))?$/;
export const shortBuild = (raw: string | null | undefined): string | null => {
  const m = VERSION.exec(raw?.trim() ?? '');
  return m ? m[2] || m[3] || m[1]! : null;
};

/** After the answer, never the opening's problem. One row per build and person, and again after a day. */
export async function recordAppOpen(db: Db, athleteId: string, userAgent: string | null, now = new Date()): Promise<void> {
  // The app itself: a widget or the watch may still run the build before.
  const build = /^Madregot\//.test(userAgent ?? '') ? appBuildOf(userAgent) : null;
  if (!build) return;
  try {
    const { data, error } = await db.from('client_events').select('app_version, created_at')
      .eq('kind', APP_OPEN_KIND).eq('athlete_id', athleteId).order('created_at', { ascending: false }).limit(1);
    if (error) throw error;
    const last = (data as Array<{ app_version: string | null; created_at: string }> | null)?.[0];
    if (last?.app_version === build && now.getTime() - Date.parse(last.created_at) < AGAIN_AFTER_MS) return;
    const { error: lost } = await db.from('client_events').insert([{ kind: APP_OPEN_KIND, athlete_id: athleteId, app_version: build }]);
    if (lost) throw lost;
  } catch (err) {
    console.warn('[app-open] build not kept:', errorCode(err));
  }
}

/** The build of each person's last opening; for somebody with none kept, what their newest phone registered with. Throws when not read. */
export async function appBuilds(db: Db, now = new Date()): Promise<Map<string, string>> {
  const [opens, phones] = await Promise.all([
    fetchAllRows<{ athlete_id: string | null; app_version: string | null }>((from, to) => db.from('client_events')
      .select('athlete_id, app_version').eq('kind', APP_OPEN_KIND).gte('created_at', new Date(now.getTime() - LOOK_BACK_MS).toISOString())
      .order('created_at', { ascending: false }).order('id').range(from, to)),
    fetchAllRows<{ athlete_id: string; app_version: string | null; last_seen_at: string | null }>((from, to) => db.from('athlete_devices')
      .select('athlete_id, app_version, last_seen_at').is('revoked_at', null).order('id').range(from, to)),
  ]);
  const out = new Map<string, string>();
  for (const o of opens) {   // newest first
    const build = shortBuild(o.app_version);
    if (o.athlete_id && build && !out.has(o.athlete_id)) out.set(o.athlete_id, build);
  }
  const newest = new Map<string, { app_version: string | null; last_seen_at: string | null }>();
  for (const p of phones) if ((p.last_seen_at ?? '') >= (newest.get(p.athlete_id)?.last_seen_at ?? '')) newest.set(p.athlete_id, p);
  for (const [id, p] of newest) {
    const build = shortBuild(p.app_version);
    if (build && !out.has(id)) out.set(id, build);
  }
  return out;
}
