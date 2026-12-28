import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_VERSION } from '@/lib/version';
import { keyed, networkOf, STEP_DAY_SEND, STEP_DAY_TRY } from '@/lib/join-flow/limits';

/**
 * Sign-in codes over a day, per address: how many are mailed and how many tries they get. Counted per address
 * AND per network, so the day's numbers are reached for an address without its owner being shut out of it:
 * - one network gets at most `perNetwork` a day at one address;
 * - once the address has had `perAddress` a day from all networks together, a network within its `perNetwork` still
 *   gets `afterwards` an hour (enough for the owner to ask for a code and type it).
 * Requests the limit lets through count; a request it refuses leaves no row. Requests are taken in the order they
 * were made (time, then id): of many at once, exactly as many go on as the limits allow. The quarter-hour limits of
 * each route still come first. Counted in onboarding_events with keyed hashes (no address or network is stored).
 * The rows are deleted after two days (LIMIT_STEPS, lib/join-flow/erase). Mails are counted per route (`route`), so
 * what one route counts says nothing in another; tries are one count for every route, since they all check the
 * same codes.
 */
export const DAY_LIMITS = {
  send: { perNetwork: 10, perAddress: 20, afterwards: 2 },
  try: { perNetwork: 60, perAddress: 60, afterwards: 5 },
} as const;
export type DayKind = keyof typeof DAY_LIMITS;
type Limits = { perNetwork: number; perAddress: number; afterwards: number };
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
/** More rows than one address can have let through in a day: a request further down is not let through. */
const MAX_ROWS = 1000;

export interface DayRow { id: string; created_at: string; pair: string }

/**
 * The address's rows of the day, in the order they were made, each let through or not by the same rule: one network
 * at most `perNetwork`; past `perAddress` for the address, at most `afterwards` for the network in the hour before
 * the row. A row's answer depends only on the rows before it, so every request that reads the same rows before its
 * own gives the same answers. Returns the ids let through.
 */
export function letThrough(rows: DayRow[], lim: Limits): Set<string> {
  const ordered = [...rows].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const passed: DayRow[] = [];
  const out = new Set<string>();
  for (const r of ordered) {
    const at = Date.parse(r.created_at);
    const network = passed.filter((p) => p.pair === r.pair);
    const recent = network.filter((p) => Date.parse(p.created_at) > at - HOUR_MS).length;
    if (network.length + 1 > lim.perNetwork) continue;
    if (passed.length + 1 > lim.perAddress && recent + 1 > lim.afterwards) continue;
    passed.push(r);
    out.add(r.id);
  }
  return out;
}

async function count(db: SupabaseClient, step: string, field: 'to' | 'pair', value: string, windowMs = DAY_MS): Promise<number> {
  const { count: n, error } = await db.from('onboarding_events').select('id', { count: 'exact', head: true }).eq('step', step)
    .eq(`meta->>${field}`, value).gte('created_at', new Date(Date.now() - windowMs).toISOString());
  if (error || typeof n !== 'number') throw error ?? new Error('not counted');
  return n;
}

async function dayRows(db: SupabaseClient, step: string, to: string): Promise<DayRow[]> {
  const { data, error } = await db.from('onboarding_events').select('id, created_at, meta').eq('step', step)
    .eq('meta->>to', to).gte('created_at', new Date(Date.now() - DAY_MS).toISOString())
    .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(MAX_ROWS);
  if (error || !data) throw error ?? new Error('not read');
  return (data as Array<{ id: string; created_at: string; meta: { pair?: string } | null }>)
    .map((r) => ({ id: String(r.id), created_at: r.created_at, pair: r.meta?.pair ?? '' }));
}

/**
 * May one more code be mailed (`send`), or one more be typed (`try`), for this address from this network today?
 * Not countable (no key, a failed read or write) = yes, logged: the quarter-hour limits still hold.
 */
export async function withinDay(db: SupabaseClient, kind: DayKind, route: string, email: string, ip: string): Promise<boolean> {
  const step = kind === 'send' ? STEP_DAY_SEND : STEP_DAY_TRY;
  const lim = DAY_LIMITS[kind];
  const scope = kind === 'try' ? 'code' : route;
  let mine: string | null = null;
  try {
    const to = keyed(`code-day-to-v1:${scope}`, email);
    const pair = keyed(`code-day-pair-v1:${scope}`, `${email}|${networkOf(ip)}`);
    // A network that already had its day is refused without a row.
    if ((await count(db, step, 'pair', pair)) + 1 > lim.perNetwork) return false;
    const { data, error } = await db.from('onboarding_events').insert({ step, app_version: APP_VERSION, meta: { to, pair, route: scope } }).select('id').single();
    if (error) throw error;
    mine = (data as { id: string } | null)?.id ?? null;
    if (!mine) throw new Error('no row');
    // Read with this row in it: it goes on when the rows before it leave it a place.
    if (letThrough(await dayRows(db, step, to), lim).has(mine)) return true;
    await release(db, mine);
    return false;
  } catch (err) {
    console.error('[sign-in code] the day was not counted', (err as { code?: string } | null)?.code ?? 'failed');
    if (mine) await release(db, mine);
    return true;
  }
}

async function release(db: SupabaseClient, id: string | null): Promise<void> {
  if (!id) return;
  const { error } = await db.from('onboarding_events').delete().eq('id', id);
  if (error) console.error('[sign-in code] a refused count was not taken back', error.code);
}
