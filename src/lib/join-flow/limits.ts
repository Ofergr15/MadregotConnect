import { createHmac, randomUUID } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errorCode } from '@/lib/errors/swallowed';
import { APP_VERSION } from '@/lib/version';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A number from the server's settings, or the careful default. Nonsense = the default. */
const setting = (name: string, byDefault: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : byDefault;
};

/**
 * Every number of the code mail, in one place. The three for unknown addresses can be changed in the
 * server's settings without a new version; the defaults are proposals until Ofer decides.
 * An "address on a network" is counted before the address alone, so somebody else's taps do not
 * lock a member out; `unknown*` is only for addresses the club does not know.
 */
export const CODE_LIMITS = {
  addressOnNetworkQuarter: 3,
  addressOnNetworkDay: 10,
  /** Over all networks. A short window on purpose: a stranger's flood at a member's address ends for the member soon after it ends.
   *  Small on purpose too: with five tries a code (lib/join-flow/codes) it is what bounds guessing a member's code. */
  addressQuarter: 6,
  networkHour: 40,
  get unknownAddressDay() { return setting('JOIN_CODES_NEW_ADDRESS_DAY', 3); },
  get unknownHour() { return setting('JOIN_CODES_NEW_HOUR', 30); },
  get unknownDay() { return setting('JOIN_CODES_NEW_DAY', 100); },
};

export const STEP_ASKED = 'join_code_asked';
export const STEP_UNKNOWN = 'join_code_unknown';
export const STEP_HALF = 'join_code_half';
export const STEP_U21_CONTACT = 'u21_contact_asked';
/** Rows that only count. The nightly job deletes them after two days (lib/retention/policy). */
export const LIMIT_STEPS = [STEP_ASKED, STEP_UNKNOWN, STEP_HALF, STEP_U21_CONTACT] as const;

/** A keyed hash: the counting rows never hold an address or a network. Throws without a key. */
export function keyed(label: string, value: string): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key || key.length < 32) throw new Error('no key');
  return createHmac('sha256', `${key}:${label}`).update(value).digest('base64url');
}

/** An IPv6 home or phone has a whole /64: counted as one. */
export function networkOf(ip: string): string {
  if (!ip.includes(':')) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}

type Rule = { step: string; field?: string; value?: string; ms: number; max: number };

async function counts(db: SupabaseClient, rules: Rule[]): Promise<number[]> {
  return Promise.all(rules.map(async (r) => {
    let q = db.from('onboarding_events').select('id', { count: 'exact', head: true }).eq('step', r.step);
    if (r.field) q = q.eq(`meta->>${r.field}`, r.value as string);
    const { count, error } = await q.gte('created_at', new Date(Date.now() - r.ms).toISOString());
    if (error || typeof count !== 'number') throw error ?? new Error('not counted');
    return count;
  }));
}

/** Written first and counted with itself, so many at once cannot all pass. Throws when it cannot count. */
async function take(db: SupabaseClient, step: string, meta: Record<string, string>, rules: Rule[], id?: string): Promise<boolean> {
  if ((await counts(db, rules)).some((n, i) => n >= rules[i].max)) return false;
  const { error } = await db.from('onboarding_events').insert({ ...(id ? { id } : {}), step, app_version: APP_VERSION, meta });
  if (error) throw error;
  return (await counts(db, rules)).every((n, i) => n >= 1 && n <= rules[i].max);
}

/** May this phone ask for a code to this address? Knows nothing about who the address is. */
export async function mayAsk(db: SupabaseClient, email: string, ip: string): Promise<boolean> {
  const to = keyed('join-to-v1', email);
  const net = keyed('join-net-v1', networkOf(ip));
  const pair = keyed('join-pair-v1', `${email}|${networkOf(ip)}`);
  const rule = (field: string, value: string, ms: number, max: number): Rule => ({ step: STEP_ASKED, field, value, ms, max });
  return take(db, STEP_ASKED, { to, net, pair }, [
    rule('pair', pair, HOUR_MS / 4, CODE_LIMITS.addressOnNetworkQuarter),
    rule('pair', pair, DAY_MS, CODE_LIMITS.addressOnNetworkDay),
    rule('to', to, HOUR_MS / 4, CODE_LIMITS.addressQuarter),
    rule('net', net, HOUR_MS, CODE_LIMITS.networkHour),
  ]);
}

/** May one more code go to an address the club does not know? Not countable = no. */
export async function mayMailUnknown(db: SupabaseClient, email: string): Promise<boolean> {
  try {
    const to = keyed('join-to-v1', email);
    return await take(db, STEP_UNKNOWN, { to }, [
      { step: STEP_UNKNOWN, field: 'to', value: to, ms: DAY_MS, max: CODE_LIMITS.unknownAddressDay },
      { step: STEP_UNKNOWN, ms: HOUR_MS, max: CODE_LIMITS.unknownHour },
      { step: STEP_UNKNOWN, ms: DAY_MS, max: CODE_LIMITS.unknownDay },
    ]);
  } catch {
    return false;
  }
}

/** True once a day, when half of the hour's or the day's total for unknown addresses is used. */
export async function reachedHalf(db: SupabaseClient): Promise<boolean> {
  try {
    const [hour, day, told] = await counts(db, [
      { step: STEP_UNKNOWN, ms: HOUR_MS, max: 0 }, { step: STEP_UNKNOWN, ms: DAY_MS, max: 0 }, { step: STEP_HALF, ms: DAY_MS, max: 0 },
    ]);
    if (told > 0 || (hour * 2 < CODE_LIMITS.unknownHour && day * 2 < CODE_LIMITS.unknownDay)) return false;
    return await take(db, STEP_HALF, {}, [{ step: STEP_HALF, ms: DAY_MS, max: 1 }]);
  } catch {
    return false;
  }
}

/** Sends of the U21 contact form in an hour. Proposals until the owner decides. Many phones of one mobile network can share an address. */
export const U21_CONTACT_LIMITS = { numberOnNetworkHour: 5, networkHour: 40 } as const;

/**
 * May these details be left (lib/u21/contact-submit)? Counted for a network with a number, and for a network; never for a number alone,
 * which would let a stranger block it. Throws when it cannot count: then nobody passes. `giveBack` takes this send out of the count again
 * (it was not kept); a refused one is out already, so trying on does not make the wait longer.
 */
export async function mayLeaveU21Contact(db: SupabaseClient, phone: string, ip: string): Promise<{ ok: boolean; giveBack: () => Promise<void> }> {
  const net = keyed('u21-net-v1', networkOf(ip));
  const pair = keyed('u21-pair-v1', `${phone}|${networkOf(ip)}`);
  const id = randomUUID();
  const giveBack = async () => {
    const { error } = await db.from('onboarding_events').delete().eq('id', id).eq('step', STEP_U21_CONTACT).then((r) => r, (e: unknown) => ({ error: e }));
    if (error) console.error('[u21/contact] a send stayed in the count:', errorCode(error));
  };
  const rule = (field: string, value: string, max: number): Rule => ({ step: STEP_U21_CONTACT, field, value, ms: HOUR_MS, max });
  try {
    const ok = await take(db, STEP_U21_CONTACT, { net, pair }, [
      rule('pair', pair, U21_CONTACT_LIMITS.numberOnNetworkHour), rule('net', net, U21_CONTACT_LIMITS.networkHour),
    ], id);
    if (!ok) await giveBack();
    return { ok, giveBack };
  } catch (error) {
    await giveBack();   // it may have been written
    throw error;
  }
}
