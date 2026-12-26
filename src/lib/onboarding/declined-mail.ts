import type { SupabaseClient } from '@supabase/supabase-js';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { escapeLike } from '@/lib/db/like';
import { notifyRegistrationDeclined } from '@/lib/email';
import { CLUB_SCOPE_ID, resolveClubScope } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE, readClubEnablementRows } from '@/lib/features/server';
import { REPLACED_BY } from '@/lib/join-flow/joiner';
import { MAIL_REASONS, UNDO_WINDOW_MS, wordsStopMail } from '@/lib/signup-decisions';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { APP_VERSION } from '@/lib/version';

/**
 * One mail after a "no" (question 94; switch `signup_rejection_mail`, off). Sent by cron/tick and not
 * by the decision itself: staff can take a "no" back for UNDO_WINDOW_MS, and a mail cannot be taken back.
 *
 * Only a "no" of the last hours, given after the switch went on. Not for a duplicate or spam: there
 * the mail would not be true or not be wanted. The code staff chose decides; their words are read only
 * when there is no code or it is 'other'. A "no" without either is an ordinary one and is told. A database that cannot keep a reason (before migration 240)
 * cannot tell them apart, so nothing goes out. One row in onboarding_events per
 * request says it was sent; the first row wins, so two runs at once send one mail. No row = no mail.
 */
const STEP = 'declined_mailed';
const LATEST_MS = 6 * 3_600_000;
/** An undo pressed in its last second may still be on its way. */
const SLACK_MS = 60_000;
/** Tries, not mails that went out: a mail service that is down must not hold up the tick everybody shares. */
const TRIES_A_RUN = 50;

interface Declined { id: string; email: string | null; notify_email: string | null; full_name: string | null; rejected_by: string | null; rejected_at: string; athlete_id: string | null; decision_reason: string | null; decision_note: string | null }

function addressOf(r: Declined): string | null {
  const to = (r.notify_email || (isSyntheticAuthEmail(r.email) ? '' : r.email) || '').trim().toLowerCase();
  return to && !/@invalid$|\.local$/.test(to) ? to : null;
}

/**
 * They wait again, or are in: then a "no" is no longer the answer. Asked for the request's own address AND
 * the one the mail goes to (a Strava sign-in has a made-up one and leaves a real one). An account counts
 * when it was let in, or when it waits and is not the declined request's own. Not readable = not sent.
 * `ilike` only finds candidates; the lowercased address decides. PostgREST reads `*` as "anything": such
 * an address gets no mail.
 */
async function overtaken(db: SupabaseClient, r: Declined, to: string): Promise<boolean> {
  const own = (r.email ?? '').trim().toLowerCase();
  const addresses = [...new Set([own, to])];
  if (addresses.some((x) => !x || x.includes('*'))) return true;
  const is = (value: string | null, address: string) => (value ?? '').trim().toLowerCase() === address;
  const found = await Promise.all(addresses.map(async (address) => {
    const like = escapeLike(address);
    const waiting = (column: 'email' | 'notify_email') => db.from('signup_requests').select('email, notify_email').ilike(column, like).eq('status', 'pending').limit(20);
    const [asked, left, people] = await Promise.all([
      waiting('email'), waiting('notify_email'),
      db.from('athletes').select('id, email, approved, status').ilike('email', like).limit(20),
    ]);
    if (asked.error || left.error || people.error) return true;
    return [...(asked.data ?? []), ...(left.data ?? [])].some((x) => is(x.email, address) || is(x.notify_email, address))
      || (people.data ?? []).some((x) => is(x.email, address) && (x.approved === true || (x.status !== 'removed' && x.id !== r.athlete_id)));
  }));
  return found.includes(true);
}

/** When the switch went on (feature_enablements.set_at): nobody is told about a "no" from before it. Null = could not look. */
async function onSince(db: SupabaseClient): Promise<number | null> {
  const { data, error } = await db.from(ENABLEMENTS_TABLE).select('set_at')
    .eq('feature', 'signup_rejection_mail').eq('scope_type', 'club').eq('scope_id', CLUB_SCOPE_ID).limit(1);
  const at = Date.parse((data?.[0] as { set_at?: string | null } | undefined)?.set_at ?? '');
  return error || Number.isNaN(at) ? null : at;
}

async function claim(db: SupabaseClient, requestId: string): Promise<string | null> {
  const { data: mine, error } = await db.from('onboarding_events')
    .insert({ step: STEP, signup_request_id: requestId, app_version: APP_VERSION, meta: {} }).select('id').maybeSingle();
  if (error || !mine) return null;
  const { data: rows, error: readError } = await db.from('onboarding_events').select('id')
    .eq('step', STEP).eq('signup_request_id', requestId).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1);
  if (!readError && rows?.[0]?.id === mine.id) return mine.id as string;
  await db.from('onboarding_events').delete().eq('id', mine.id);
  return null;
}

/** The note on the row, and the words written with THIS "no" (join_request_audit, 350), not with one that was taken back. Not readable = as if they said so. */
async function saidSpamOrDuplicate(db: SupabaseClient, r: Declined): Promise<boolean> {
  if (wordsStopMail(r.decision_note)) return true;
  const { data, error } = await db.from('join_request_audit').select('reason').eq('request_id', r.id).eq('action', 'reject')
    .gte('created_at', new Date(Date.parse(r.rejected_at) - SLACK_MS).toISOString()).order('created_at', { ascending: false }).limit(1);
  if (error) return !isMissingTable(error);
  return wordsStopMail((data?.[0] as { reason: string | null } | undefined)?.reason);
}

/** How many were sent. */
export async function runDeclinedMails(db: SupabaseClient, now: Date): Promise<number> {
  const { rows: flags } = await readClubEnablementRows(['signup_rejection_mail'], db);
  if (!flags || !resolveClubScope('signup_rejection_mail', flags)) return 0;
  const since = await onSince(db);
  if (since === null) { console.error('[declined-mail] when the switch went on could not be read, nothing sent'); return 0; }
  const res = await db.from('signup_requests').select('id, email, notify_email, full_name, rejected_by, rejected_at, athlete_id, decision_reason, decision_note').eq('status', 'rejected')
    .lte('rejected_at', new Date(now.getTime() - UNDO_WINDOW_MS - SLACK_MS).toISOString())
    .gte('rejected_at', new Date(Math.max(since, now.getTime() - LATEST_MS)).toISOString())
    // In the query, and far more rows than mails a run: a heap of declined spam must not hold up a real "no" until it is too old.
    .or(`decision_reason.is.null,decision_reason.in.(${MAIL_REASONS.join(',')})`)
    .order('rejected_at', { ascending: true }).limit(1000);
  if (res.error && isMissingColumn(res.error)) { console.error('[declined-mail] no column for the reason (migration 240), nothing sent'); return 0; }
  if (res.error) throw res.error;

  // Told already: left out here so they cost nothing; `claim` is what makes it once.
  const { data: told } = await db.from('onboarding_events').select('signup_request_id').eq('step', STEP).gte('created_at', new Date(now.getTime() - LATEST_MS).toISOString()).limit(1000);
  const done = new Set((told ?? []).map((x) => x.signup_request_id as string));

  let sent = 0;
  let tries = 0;
  for (const r of (res.data ?? []) as Declined[]) {
    if (tries >= TRIES_A_RUN) break;
    const to = addressOf(r);
    if (!to || done.has(r.id) || ['account-deleted', REPLACED_BY].includes(r.rejected_by ?? '')) continue;
    if ((!r.decision_reason || r.decision_reason === 'other') && await saidSpamOrDuplicate(db, r)) continue;
    if (await overtaken(db, r, to)) continue;
    const row = await claim(db, r.id);
    if (!row) continue;
    tries++;
    const mail = await notifyRegistrationDeclined({ email: to, name: r.full_name, signupRequestId: r.id }).catch(() => null);
    if (mail?.ok) { sent++; continue; }
    // Not accepted: the next run may try again, until LATEST_MS.
    if (mail?.status !== 'skipped') await db.from('onboarding_events').delete().eq('id', row);
    console.error('[declined-mail] not sent', mail?.status ?? 'threw');
  }
  return sent;
}
