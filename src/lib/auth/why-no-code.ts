import { randomBytes } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyNotJoined, notifyStillWaiting } from '@/lib/email';
import { errorCode } from '@/lib/errors/swallowed';
import { mayMailUnknown } from '@/lib/join-flow/limits';
import { standingOf, type Standing } from '@/lib/join-flow/person';
import { SEND_WINDOW_MS, hashCode } from './email-code';

/**
 * Somebody who cannot sign in yet asked for a sign-in code. No code goes out, so a mail says why: the request still waits, or
 * there is no request at this address and here is the sign-up (Ofer, 2027-01-01). Never on the screen, which says the same for
 * every address. Anybody can type somebody else's address, so a strange one has the small totals of lib/join-flow/limits.
 */
export const WAITING_MAILS_PER_DAY = 3;
const DAY_MS = 86_400_000;

/** They wait for an answer. Declined, closed and a member do not. */
async function nameOfWaiting(db: SupabaseClient, email: string, standing: Standing): Promise<{ name: string | null; athleteId: string | null } | null> {
  const request = standing.is === 'waiting' ? standing.row : standing.is === 'new' ? standing.unproven : null;
  if (request) return { name: request.full_name, athleteId: null };
  if (standing.is !== 'waiting') return null;
  const { data, error } = await db.from('athletes').select('id, name, is_academy').eq('email', email).maybeSingle();
  if (error) throw error;
  if (!data) return { name: null, athleteId: null };
  if (data.is_academy) {
    // The academy has no "declined": its card is put in the archive.
    const cards = await db.from('academy_candidates').select('archived_at').eq('athlete_id', data.id).limit(20);
    if (cards.error) throw cards.error;
    const rows = (cards.data ?? []) as Array<{ archived_at: string | null }>;
    if (rows.length && rows.every((c) => c.archived_at)) return null;
  }
  return { name: data.name, athleteId: data.id };
}

/** Whoever waits: one mail in a quarter of an hour and three a day. Never throws; logs no address. */
export async function mailWhyNoCode(db: SupabaseClient, email: string): Promise<void> {
  try {
    const standing = await standingOf(db, email);
    if (standing.is === 'new' && !standing.unproven && !standing.hasRow) {
      if (!(await mayMailUnknown(db, email))) return;
      const told = await notifyNotJoined({ email });
      if (!told.ok) console.error('[email-code] not-joined mail not sent', told.code);
      return;
    }
    const person = await nameOfWaiting(db, email, standing);
    if (!person) return;
    const { data, error } = await db.from('login_codes').select('created_at').eq('email', email)
      .gte('created_at', new Date(Date.now() - DAY_MS).toISOString()).order('created_at', { ascending: false }).limit(WAITING_MAILS_PER_DAY);
    if (error) throw error;
    const sent = (data ?? []) as Array<{ created_at: string }>;
    if (sent.length >= WAITING_MAILS_PER_DAY || (sent[0] && Date.now() - Date.parse(sent[0].created_at) < SEND_WINDOW_MS)) return;
    // A row nobody can use as a code, only to count this mail. Not counted = not mailed.
    const hash = hashCode(email, `waiting:${randomBytes(24).toString('hex')}`);
    if (!hash) return;
    const { error: notCounted } = await db.from('login_codes').insert({ email, code_hash: hash, expires_at: new Date(Date.now() - 1000).toISOString() });
    if (notCounted) throw notCounted;
    const mail = await notifyStillWaiting({ email, ...person });
    if (!mail.ok) console.error('[email-code] still-waiting mail not sent', mail.code);
  } catch (err) {
    console.error('[email-code] why-no-code mail failed:', errorCode(err));
  }
}
