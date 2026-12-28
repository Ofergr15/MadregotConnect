import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_VERSION } from '@/lib/version';
import { keyed, networkOf, STEP_DAY_SEND, STEP_DAY_TRY } from '@/lib/join-flow/limits';

/**
 * Sign-in codes over a day, per address: how many are mailed and how many tries they get. Counted per address
 * AND per network, so the day's numbers are reached for an address without its owner being shut out of it:
 * - one network gets at most `perNetwork` a day at one address;
 * - once the address has had `perAddress` a day from all networks together, a network gets at most `afterwards`
 *   in the last hour (enough for the owner to ask for a code and type it), whatever it used earlier that day.
 * Only what went through counts: a request that is refused leaves no row. The quarter-hour limits of each route
 * still come first. Counted in onboarding_events with keyed hashes (no address or network is stored), one row
 * written before it is counted, so many at once cannot all pass. The rows are deleted after two days (LIMIT_STEPS,
 * lib/join-flow/erase). Mails are counted per route (`route`), so what one route counts says nothing in another;
 * tries are one count for every route, since they all check the same codes.
 */
export const DAY_LIMITS = {
  send: { perNetwork: 10, perAddress: 20, afterwards: 2 },
  try: { perNetwork: 60, perAddress: 60, afterwards: 5 },
} as const;
export type DayKind = keyof typeof DAY_LIMITS;
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

async function count(db: SupabaseClient, step: string, field: 'to' | 'pair', value: string, windowMs = DAY_MS): Promise<number> {
  const { count: n, error } = await db.from('onboarding_events').select('id', { count: 'exact', head: true }).eq('step', step)
    .eq(`meta->>${field}`, value).gte('created_at', new Date(Date.now() - windowMs).toISOString());
  if (error || typeof n !== 'number') throw error ?? new Error('not counted');
  return n;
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
    // address today, this network today, this network in the last hour
    const fits = (address: number, network: number, recent: number, extra: number) =>
      network + extra <= lim.perNetwork && (address + extra <= lim.perAddress || recent + extra <= lim.afterwards);
    const read = () => Promise.all([count(db, step, 'to', to), count(db, step, 'pair', pair), count(db, step, 'pair', pair, HOUR_MS)]);
    const [a, n, r] = await read();
    if (!fits(a, n, r, 1)) return false;
    const { data, error } = await db.from('onboarding_events').insert({ step, app_version: APP_VERSION, meta: { to, pair, route: scope } }).select('id').single();
    if (error) throw error;
    mine = (data as { id: string } | null)?.id ?? null;
    // Counted again with this row: of many at once, only those that still fit go on. A request that does not go on
    // takes its row back, so it counts for nobody; the ones that went on are all still counted.
    const [a2, n2, r2] = await read();
    if (n2 >= 1 && fits(a2, n2, r2, 0)) return true;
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
