import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { stravaIdFromAuthEmail } from '@/lib/auth/athlete-identity';
import { switchedOn } from '@/lib/auth/sign-in-record';
import { msg } from '@/lib/notifications/catalog';
import { EMAIL_ADDED } from '@/lib/onboarding/phone-link-step';
import { notifyAthlete } from '@/lib/push';
import { APP_VERSION } from '@/lib/version';

/**
 * What goes with an address a member added (`member_set_email`, lib/account/set-email): a row that says who and when, a
 * notice to the member's own account, and seven days in which their Strava account stays on the row.
 */
export const STRAVA_STAYS_MS = 7 * 24 * 3_600_000;

/** One row of `onboarding_events`: the member, the time, the kind of device. No address. Throws when it was not written. */
export async function noteEmailAdded(db: SupabaseClient, athleteId: string, device: string | null): Promise<string> {
  const id = randomUUID();
  const { error } = await db.from('onboarding_events').insert({ id, step: EMAIL_ADDED, athlete_id: athleteId, device, app_version: APP_VERSION, meta: {} });
  if (error) throw error;
  return id;
}
/** The address was not saved after all. A row that stays by mistake changes nothing: the made-up address is still there. */
export async function forgetEmailAdded(db: SupabaseClient, id: string): Promise<void> {
  try { await db.from('onboarding_events').delete().eq('id', id); } catch { /* as above */ }
}

export const maskedEmail = (email: string) => {
  const at = email.lastIndexOf('@');
  return `${email.slice(0, 1)}\u2022\u2022\u2022${email.slice(at)}`;
};

/** The row in their notifications and the push. No category: nothing they switched off stops it. Never throws. */
export async function tellEmailAdded(athleteId: string, email: string): Promise<void> {
  try {
    const sent = await notifyAthlete({
      athleteId, actorAthleteId: athleteId, kind: 'email_added', url: '/dashboard/profile', tag: 'email-added',
      copy: (locale) => ({ title: msg(locale, 'emailAdded.title'), body: msg(locale, 'emailAdded.body', { email: maskedEmail(email) }) }),
    });
    if (sent.lost) console.error('[me/email] the notice reached nobody', { athleteId });
  } catch (err) {
    console.error('[me/email] the notice was not sent', { athleteId, code: (err as { code?: string } | null)?.code ?? 'failed' });
  }
}

type Refusal = { body: { error: string; code: string }; status: number };
/** `no` = what the route answers. `email` = the row's address, read first; only while the switch is on. */
export interface StravaAsked { no: Refusal | null; email?: string | null }
const no = (code: string, status: number): Refusal => ({ body: { error: code, code }, status });

/**
 * Must the Strava account stay on this row for now? Asked before it is taken off or replaced. Yes for seven days after an
 * address was added here. Switch off, or not read: no, and nothing else is read. On, and not known: "try again".
 * The write that follows is made with `whileSame`: an address saved in between has its row written before it, so it is found
 * either here or there.
 */
export async function askStravaStays(db: SupabaseClient, athleteId: string): Promise<StravaAsked> {
  try {
    const { on } = await switchedOn('member_set_email', db, async () => athleteId);
    if (!on) return { no: null };
    const { data: row, error: unread } = await db.from('athletes').select('email').eq('id', athleteId).maybeSingle();
    if (unread) throw unread;
    const email = (row as { email: string | null } | null)?.email ?? null;
    if (stravaIdFromAuthEmail(email ?? '')) return { no: null, email };
    const { data, error } = await db.from('onboarding_events').select('id').eq('athlete_id', athleteId).eq('step', EMAIL_ADDED)
      .gte('created_at', new Date(Date.now() - STRAVA_STAYS_MS).toISOString()).limit(1);
    if (error) throw error;
    return { no: data?.length ? no('strava_stays_for_now', 409) : null, email };
  } catch { return { no: no('unavailable', 503) }; }
}

/** The update, only while the row still has the address that was read. Switch off: the update as it is. */
export function whileSame<Q>(update: Q, asked: StravaAsked): Q {
  if (asked.email === undefined) return update;
  const q = update as unknown as { eq(c: string, v: string): Q; is(c: string, v: null): Q };
  return asked.email === null ? q.is('email', null) : q.eq('email', asked.email);
}

/** Runs the update that takes Strava off. `no` = the address changed meanwhile, and nothing was written. */
export async function takeOffStrava(db: SupabaseClient, athleteId: string, update: PromiseLike<{ error: { code?: string; message?: string } | null }>, asked: StravaAsked): Promise<{ error: { code?: string; message?: string } | null; no: Refusal | null }> {
  if (asked.email === undefined) return { error: (await update).error, no: null };
  const q = whileSame(update, asked) as unknown as { select(c: string): PromiseLike<{ data: unknown[] | null; error: { code?: string; message?: string } | null }> };
  const { data, error } = await q.select('id');
  if (error || data?.length) return { error, no: null };
  return { error: null, no: (await askStravaStays(db, athleteId)).no ?? no('unavailable', 503) };
}
