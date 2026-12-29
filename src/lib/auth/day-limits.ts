import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_VERSION } from '@/lib/version';
import { keyed, networkOf, STEP_DAY_SEND, STEP_DAY_TRY } from '@/lib/join-flow/limits';

/**
 * Sign-in codes over a day, per address: how many are mailed and how many tries they get. Counted per address
 * AND per network, so the day's numbers are reached for an address without its owner being shut out of it:
 * - one network gets at most `perNetwork` a day at one address;
 * - once the address has had `perAddress` a day from all networks together, a network within its `perNetwork` still
 *   gets `afterwards` an hour (enough for the owner to ask for a code and type it).
 * - over all networks and routes together, an address gets at most `ceiling` a day (a rolling 24 hours), however many
 *   networks ask (rows timed just before others but saved just after the others' reads can add a few); a browser that has
 *   signed in to the address before (its server-signed device cookie names it) is not held by this one, so a crowd of
 *   other networks cannot keep the owner out of an address they have used before.
 * Requests the limit lets through count; a request it refuses leaves no row, except one refused only by the
 * ceiling for a caller that passes `why`, which is kept as let through (see withinDay). A request let through is marked as such
 * once decided and is never decided again, so what the address has since doesn't change what it counted. Requests are
 * taken in the order they were made (time, then id): of many at once from one network, as many go on as the limits
 * allow (rows timed just before others but saved just after the others' reads can add a few). The quarter-hour limits of
 * each route still come first. Counted in onboarding_events with keyed hashes (no address or network is stored).
 * The rows are deleted after two days (LIMIT_STEPS, lib/join-flow/erase). Mails are counted per route (`route`), so
 * what one route counts per network and per address says nothing in another; tries are one count for every route,
 * since they all check the same codes. The ceiling is one count over every route: a route that must answer every
 * address alike asks `why` and keeps its usual answer when only the ceiling said no.
 */
export const DAY_LIMITS = {
  send: { perNetwork: 10, perAddress: 20, afterwards: 2, ceiling: 30 },
  try: { perNetwork: 60, perAddress: 60, afterwards: 5, ceiling: 150 },
} as const;
export type DayKind = keyof typeof DAY_LIMITS;
type Limits = { perNetwork: number; perAddress: number; afterwards: number; ceiling?: number };
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
/** More rows than one network can have at one address in a day, those of requests still being decided included. */
const MAX_PAIR_ROWS = 1000;
/** A row not marked after this long belongs to a request that ended without its mark: it is counted for its network. */
const SETTLED_MS = 60_000;
/** The mark of a row let through (a text value, as `meta->>ok` reads it). */
const LET_THROUGH = '1';

export interface DayRow { id: string; created_at: string; ok?: boolean }

const byTime = (a: DayRow, b: DayRow) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * One network's rows of the day at one address, in the order they were made, up to and including `upTo`. A row already
 * let through (`ok`), or one older than SETTLED_MS before `upTo` that is still there, counts as let through and is not
 * decided again. Every other row is let through or not by the same rule: every row before it holds a place of the day's
 * `perNetwork` (let through or still being decided), so the network never gets more than `perNetwork` a day; once the
 * address has `perAddress` (`others`: the other networks' rows let through before the request's own, plus this
 * network's), at most `afterwards` let through in the hour before the row. A row's answer depends only on the rows before it, so requests that read
 * the same rows reach the same answers. Returns the ids let through or counted as such.
 */
export function letThrough(rows: DayRow[], lim: Limits, others: number, upTo?: string): Set<string> {
  const sorted = [...rows].sort(byTime);
  const ownAt = upTo ? Date.parse(sorted.find((r) => r.id === upTo)?.created_at ?? '') : NaN;
  const passed: number[] = [];
  const out = new Set<string>();
  let start = 0; // the first let-through row still inside the hour of the row being decided
  for (const [held, r] of sorted.entries()) {
    const at = Date.parse(r.created_at);
    const settled = r.id !== upTo && (r.ok || (Number.isFinite(ownAt) && at < ownAt - SETTLED_MS));
    while (start < passed.length && passed[start] <= at - HOUR_MS) start++;
    const recent = passed.length - start;
    const full = others + passed.length + 1 > lim.perAddress;
    if (settled || (held + 1 <= lim.perNetwork && (!full || recent + 1 <= lim.afterwards))) {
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
  const { data, error } = await db.from('onboarding_events').select('id, created_at, meta').eq('step', step)
    .eq('meta->>pair', pair).gte('created_at', since())
    .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(MAX_PAIR_ROWS);
  if (error || !data) throw error ?? new Error('not read');
  return (data as Array<{ id: string; created_at: string; meta?: { ok?: unknown } | null }>)
    .map((r) => ({ id: String(r.id), created_at: r.created_at, ok: r.meta?.ok === LET_THROUGH }));
}

/** How many of the address's rows of the day let through were made before `before`: counted, no row is read. Rows of
 * requests still being decided are not counted, nor are rows let through but not yet marked: the address's total can be
 * passed by those few only. */
async function addressBefore(db: SupabaseClient, step: string, to: string, before: string): Promise<number> {
  const { count: n, error } = await db.from('onboarding_events').select('id', { count: 'exact', head: true }).eq('step', step)
    .eq('meta->>to', to).eq('meta->>ok', LET_THROUGH).gte('created_at', since()).lt('created_at', before);
  if (error || typeof n !== 'number') throw error ?? new Error('not counted');
  return n;
}

/** How many of the address's rows of the day were made before `before`, whatever became of them: those still being
 * decided hold a place too, so many requests at once cannot all pass the ceiling. A refused row is deleted, so it stops
 * holding one. */
async function addressAllBefore(db: SupabaseClient, step: string, addr: string, before: string): Promise<number> {
  const { count: n, error } = await db.from('onboarding_events').select('id', { count: 'exact', head: true }).eq('step', step)
    .eq('meta->>addr', addr).gte('created_at', since()).lt('created_at', before);
  if (error || typeof n !== 'number') throw error ?? new Error('not counted');
  return n;
}

/**
 * May one more code be mailed (`send`), or one more be typed (`try`), for this address from this network today?
 * Not countable (no key, a failed read or write): `whenUncounted` decides (the sign-in routes bound the address's
 * quarter hour over every device then), else yes. Logged either way. `why.ceiling` is set when only the ceiling said no.
 * Called after the route's quarter-hour limits, so a request they refuse uses nothing of the day.
 */
export async function withinDay(db: SupabaseClient, kind: DayKind, route: string, email: string, ip: string,
  opts: { signedInBefore?: boolean; whenUncounted?: () => Promise<boolean>; why?: { ceiling: boolean } } = {}): Promise<boolean> {
  const step = kind === 'send' ? STEP_DAY_SEND : STEP_DAY_TRY;
  const lim = DAY_LIMITS[kind];
  const scope = kind === 'try' ? 'code' : route;
  let mine: string | null = null;
  try {
    const to = keyed(`code-day-to-v1:${scope}`, email);
    const pair = keyed(`code-day-pair-v1:${scope}`, `${email}|${networkOf(ip)}`);
    // The ceiling is one count for the address over every route, mails and tries each.
    const addr = keyed('code-day-addr-v1', email);
    const meta = { to, pair, route: scope, addr };
    const { data, error } = await db.from('onboarding_events').insert({ step, app_version: APP_VERSION, meta }).select('id, created_at').single();
    if (error) throw error;
    const row = data as { id: string; created_at: string } | null;
    mine = row?.id ? String(row.id) : null;
    if (!mine || !row?.created_at) throw new Error('no row');
    const [rows, before, all] = await Promise.all([pairRows(db, step, pair), addressBefore(db, step, to, row.created_at),
      opts.signedInBefore ? Promise.resolve(0) : addressAllBefore(db, step, addr, row.created_at)]);
    // Read with this row in it. Not among them: more rows of this network than it may have, so it does not go on.
    const ownAt = rows.findIndex((r) => r.id === mine);
    if (ownAt >= 0) {
      // The other networks' rows let through before this one: the address's count less this network's marked ones. A
      // row made at the very same moment as this one is counted by neither, so such a tie can pass the total only.
      const others = Math.max(0, before - rows.filter((r) => r.ok && r.created_at < row.created_at).length);
      const underCeiling = opts.signedInBefore || all + 1 <= lim.ceiling;
      const byRows = letThrough(rows, lim, others, mine).has(mine);
      // Only the ceiling says no, to a caller that asks why: the request is still counted as let through, so that
      // route's own counts move as they do for any address (that route answers every address alike); it gets no mail.
      const ceilingOnly = byRows && !underCeiling && !!opts.why;
      if (ceilingOnly) opts.why!.ceiling = true;
      if (byRows && (underCeiling || ceilingOnly)) {
        // Marked once decided, so it is never decided again. Not marked (a failed write): it still counts for its own
        // network once SETTLED_MS have passed, and not for the address.
        const { error: markError } = await db.from('onboarding_events').update({ meta: { ...meta, ok: LET_THROUGH } }).eq('id', mine);
        if (markError) console.error('[sign-in code] a count was not marked', markError.code);
        return !ceilingOnly;
      }
    }
    await release(db, mine);
    return false;
  } catch (err) {
    console.error('[sign-in code] the day was not counted', (err as { code?: string } | null)?.code ?? 'failed');
    if (mine) await release(db, mine);
    // The caller's own bound when the day cannot be counted, so nothing goes unbounded. It failing too: on, as before.
    return opts.whenUncounted ? opts.whenUncounted().catch(() => true) : true;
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
