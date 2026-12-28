import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_VERSION } from '@/lib/version';
import { keyed, networkOf, STEP_DAY_SEND, STEP_DAY_TRY } from '@/lib/join-flow/limits';

/**
 * Sign-in codes over a day, per address: how many are mailed and how many tries they get. Counted per address
 * AND per network, so the day's numbers are reached for an address without its owner being shut out of it:
 * - one network gets at most `perNetwork` a day at one address;
 * - once the address has had `perAddress` a day from all networks together, a network gets at most `afterwards`
 *   that day (enough for the owner to ask for a code and type it), and none once it has used that many.
 * The quarter-hour limits of each route still come first. Counted in onboarding_events with keyed hashes (no
 * address or network is stored), one row written before it is counted, so many at once cannot all pass. The rows
 * are deleted after two days (LIMIT_STEPS, lib/join-flow/erase). Each route has its own count (`route`), so what
 * one route counts says nothing in another.
 */
export const DAY_LIMITS = {
  send: { perNetwork: 10, perAddress: 20, afterwards: 2 },
  try: { perNetwork: 60, perAddress: 60, afterwards: 5 },
} as const;
export type DayKind = keyof typeof DAY_LIMITS;
const DAY_MS = 24 * 60 * 60_000;

async function count(db: SupabaseClient, step: string, field: 'to' | 'pair', value: string): Promise<number> {
  const { count: n, error } = await db.from('onboarding_events').select('id', { count: 'exact', head: true }).eq('step', step)
    .eq(`meta->>${field}`, value).gte('created_at', new Date(Date.now() - DAY_MS).toISOString());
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
  try {
    const to = keyed(`code-day-to-v1:${route}`, email);
    const pair = keyed(`code-day-pair-v1:${route}`, `${email}|${networkOf(ip)}`);
    const fits = (address: number, network: number, extra: number) =>
      network + extra <= lim.perNetwork && (address + extra <= lim.perAddress || network + extra <= lim.afterwards);
    const read = () => Promise.all([count(db, step, 'to', to), count(db, step, 'pair', pair)]);
    const [a, n] = await read();
    if (!fits(a, n, 1)) return false;
    const { error } = await db.from('onboarding_events').insert({ step, app_version: APP_VERSION, meta: { to, pair, route } });
    if (error) throw error;
    // Counted again with this row: of many at once, only those that still fit go on.
    const [a2, n2] = await read();
    return n2 >= 1 && fits(a2, n2, 0);
  } catch (err) {
    console.error('[sign-in code] the day was not counted', (err as { code?: string } | null)?.code ?? 'failed');
    return true;
  }
}
