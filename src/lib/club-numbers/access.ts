import type { createServerClient } from '@/lib/supabase/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { storedJson } from '@/lib/access/stored-json';
import { israelToday } from '@/lib/utils';
import { readClubEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';

type Db = ReturnType<typeof createServerClient>;

/**
 * Who sees "מדרגות במספרים": the admin (or the super user), and the members the admin made
 * "מנהלי מדרגות" — a list in app_settings, not a role, so it opens this screen and its tab
 * and nothing else a staff role would (Ofer 2026-10-20).
 */
export const MANAGERS_KEY = 'club_managers';

export const isClubAdmin = (c: { isSuperUser: boolean; role?: string | null; roles?: string[] }) =>
  c.isSuperUser || (c.roles ?? [c.role]).includes('admin');

/**
 * Who sees "שותפויות" (partner order amounts): the super user or the primary admin only, the
 * same line as /api/admin/finance (ROLE-AUDIT S12). Narrower than `isClubAdmin` on purpose: an
 * extra-role admin and a club manager see the rest of the screen, not these amounts. The route
 * (/api/admin/partner-orders) and the tab (`access.partners`) both ask this, so they can't drift.
 */
export const mayViewPartnerOrders = (c: { isSuperUser: boolean; role?: string | null }) =>
  c.isSuperUser || c.role === 'admin';

let managers: { at: number; ids: string[] } | null = null;
export async function clubManagers(supabase: Db): Promise<string[]> {
  if (managers && Date.now() - managers.at < 60_000) return managers.ids;
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', MANAGERS_KEY).maybeSingle();
  // Nobody is let in on a guess, but the next request asks again instead of reading "no managers" for a minute.
  if (error && !isSchemaMissing(error)) { noteSwallowed('club-numbers.managers', error); return []; }
  let ids: string[] = [];
  try { const v = JSON.parse((data as { value?: string } | null)?.value || '[]'); ids = Array.isArray(v) ? v.filter((s) => typeof s === 'string') : []; } catch { ids = []; }
  managers = { at: Date.now(), ids };
  return ids;
}
/** The list to show for editing, or to change and write back: never the cache, and it throws when it was not read. */
export const clubManagersToChange = async (supabase: Db): Promise<string[]> =>
  ((await storedJson(supabase, MANAGERS_KEY, (v): v is unknown[] => Array.isArray(v))) ?? []).filter((s): s is string => typeof s === 'string');
export async function setClubManagers(supabase: Db, ids: string[]): Promise<void> {
  const clean = [...new Set(ids)].slice(0, 100);
  const { error } = await supabase.from('app_settings').upsert({ key: MANAGERS_KEY, value: JSON.stringify(clean), updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw error;
  managers = { at: Date.now(), ids: clean };
}
export async function mayViewNumbers(supabase: Db, c: { isSuperUser: boolean; role?: string | null; roles?: string[]; athleteId: string | null }): Promise<boolean> {
  if (isClubAdmin(c)) return true;
  return !!c.athleteId && (await clubManagers(supabase)).includes(c.athleteId);
}

/**
 * `club_numbers_age_groups`, one answer for the whole club. 'unread' is answered with groups, so that the list of ages is
 * never sent on a guess after the owner switched it off; nothing is counted or kept for it.
 */
export async function ageGroupsSwitch(supabase: Db): Promise<'on' | 'off' | 'unread'> {
  try {
    const { rows, failed } = await readClubEnablementRows(['club_numbers_age_groups'], supabase);
    return failed ? 'unread' : resolveClubScope('club_numbers_age_groups', rows ?? []) ? 'on' : 'off';
  } catch { return 'unread'; }
}

// ── the numbers, kept ready ─────────────────────────────────────────────────────────
// Working the numbers out reads the club's whole year of runs (~3 s). The screen must open
// at once, so the last result is kept in app_settings and served as it is; when it is more
// than a few minutes old the request answers with it anyway and recomputes after replying
// (and the cron tick keeps it warm). Each server instance also holds it in memory.
export const SNAPSHOT_KEY = 'club_numbers_snapshot';
export const FRESH_MS = 5 * 60_000;
// `?window=` series are kept the same way, one snapshot per window (`…_snapshot:12m`).
const mem = new Map<string, { at: number; body: unknown }>();
// With `club_runs_once` on they are other numbers: kept apart, so that a flip never answers with the other rule's.
export const snapshotKey = (window?: string | null, runsOnce = false) => `${SNAPSHOT_KEY}${window ? `:${window}` : ''}${runsOnce ? ':once' : ''}`;

export async function readSnapshot(supabase: Db, key = SNAPSHOT_KEY): Promise<{ at: number; body: unknown } | null> {
  const hit = mem.get(key); if (hit) return hit;
  const { data } = await supabase.from('app_settings').select('value').eq('key', key).maybeSingle();
  try {
    const v = JSON.parse((data as { value?: string } | null)?.value || 'null');
    if (v && typeof v.at === 'number' && v.body) { mem.set(key, v); return v; }
  } catch { /* none yet */ }
  return null;
}
/**
 * A copy made in an earlier Israel month is not today's answer: "year to date" would still be last
 * year's months on 1.1, and every window would lack the new month. The copy's own last day decides
 * (`to` of a window, `today` of the rest), else the moment it was kept.
 */
export function snapshotIsCurrent(snap: { at: number; body: unknown }, now = new Date()): boolean {
  const b = snap.body as { to?: unknown; today?: unknown } | null;
  const day = [b?.to, b?.today].find((d): d is string => typeof d === 'string') ?? israelToday(new Date(snap.at));
  return day.slice(0, 7) === israelToday(now).slice(0, 7);
}
export async function writeSnapshot(supabase: Db, body: unknown, key = SNAPSHOT_KEY): Promise<void> {
  const v = { at: Date.now(), body }; mem.set(key, v);
  await supabase.from('app_settings').upsert({ key, value: JSON.stringify(v), updated_at: new Date().toISOString() }, { onConflict: 'key' });
}
