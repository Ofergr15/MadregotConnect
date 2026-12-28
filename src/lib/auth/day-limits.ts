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
/** More rows than one network can have at one address in a day, those of requests still being decided included. */
const MAX_PAIR_ROWS = 1000;

export interface DayRow { id: string; created_at: string }

const byTime = (a: DayRow, b: DayRow) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * One network's rows of the day at one address, in the order they were made, each let through or not by the same rule:
 * at most `perNetwork` a day; once the address has `perAddress` (`others`: the other networks' rows made before the
 * request's own, plus this network's let through), at most `afterwards` in the hour before the row. A row's answer
 * depends only on the rows before it, so requests that read the same rows reach the same answers. Returns the ids let
 * through, up to and including `upTo`.
 */
export function letThrough(rows: DayRow[], lim: Limits, others: number, upTo?: string): Set<string> {
  const passed: number[] = [];
  const out = new Set<string>();
  let start = 0; // the first let-through row still inside the hour of the row being decided
  for (const r of [...rows].sort(byTime)) {
    const at = Date.parse(r.created_at);
    while (start < passed.length && passed[start] <= at - HOUR_MS) start++;
    const recent = passed.length - start;
    const full = others + passed.length + 1 > lim.perAddress;
    if (passed.length + 1 <= lim.perNetwork && (!full || recent + 1 <= lim.afterwards)) {
      passed.push(at);
      out.add(r.id);
    }
    if (r.id === upTo) break;
  }
  return out;
}

const since = () => new Date(Date.now() - DAY_MS).toISOString();

/** This network's rows of the day at this address: a few dozen at most, read in the order they were made. (Read by
 * step and time; an index on the keyed fields would need a migration.) */
async function pairRows(db: SupabaseClient, step: string, pair: string): Promise<DayRow[]> {
  const { data, error } = await db.from('onboarding_events').select('id, created_at').eq('step', step)
    .eq('meta->>pair', pair).gte('created_at', since())
    .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(MAX_PAIR_ROWS);
  if (error || !data) throw error ?? new Error('not read');
  return (data as Array<{ id: string; created_at: string }>).map((r) => ({ id: String(r.id), created_at: r.created_at }));
}

/** How many of the address's rows of the day were made before `before`: counted, no row is read. */
async function addressBefore(db: SupabaseClient, step: string, to: string, before: string): Promise<number> {
  const { count: n, error } = await db.from('onboarding_events').select('id', { count: 'exact', head: true }).eq('step', step)
    .eq('meta->>to', to).gte('created_at', since()).lt('created_at', before);
  if (error || typeof n !== 'number') throw error ?? new Error('not counted');
  return n;
}

/**
 * May one more code be mailed (`send`), or one more be typed (`try`), for this address from this network today?
 * Not countable (no key, a failed read or write) = yes, logged: the quarter-hour limits still hold.
 * Called after the route's quarter-hour limits, so a request they refuse uses nothing of the day.
 */
export async function withinDay(db: SupabaseClient, kind: DayKind, route: string, email: string, ip: string): Promise<boolean> {
  const step = kind === 'send' ? STEP_DAY_SEND : STEP_DAY_TRY;
  const lim = DAY_LIMITS[kind];
  const scope = kind === 'try' ? 'code' : route;
  let mine: string | null = null;
  try {
    const to = keyed(`code-day-to-v1:${scope}`, email);
    const pair = keyed(`code-day-pair-v1:${scope}`, `${email}|${networkOf(ip)}`);
    const { data, error } = await db.from('onboarding_events').insert({ step, app_version: APP_VERSION, meta: { to, pair, route: scope } }).select('id, created_at').single();
    if (error) throw error;
    const row = data as { id: string; created_at: string } | null;
    mine = row?.id ? String(row.id) : null;
    if (!mine || !row?.created_at) throw new Error('no row');
    const [rows, before] = await Promise.all([pairRows(db, step, pair), addressBefore(db, step, to, row.created_at)]);
    // Read with this row in it. Not among them: more rows of this network than it may have, so it does not go on.
    const ownAt = rows.findIndex((r) => r.id === mine);
    if (ownAt >= 0) {
      // The other networks' rows made before this one: the address's count less this network's. A row made at the
      // very same moment as this one is counted by neither, so the address's total can be passed by such a tie only.
      const others = Math.max(0, before - rows.filter((r) => r.created_at < row.created_at).length);
      if (letThrough(rows, lim, others, mine).has(mine)) return true;
    }
    await release(db, mine);
    return false;
  } catch (err) {
    console.error('[sign-in code] the day was not counted', (err as { code?: string } | null)?.code ?? 'failed');
    if (mine) await release(db, mine);
    return true;
  }
}

/** A refused request's row goes, so only what the limits let through is counted. Tried twice. */
async function release(db: SupabaseClient, id: string | null): Promise<void> {
  if (!id) return;
  for (let i = 0; i < 2; i++) {
    const { error } = await db.from('onboarding_events').delete().eq('id', id);
    if (!error) return;
    if (i === 1) console.error('[sign-in code] a refused count was not taken back', error.code);
  }
}
