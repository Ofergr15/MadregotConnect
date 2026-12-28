import { errorCode } from '@/lib/errors/swallowed';
import { createHmac } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyFormAccountClosed } from '@/lib/email';
import { APP_VERSION } from '@/lib/version';

/**
 * A removed or disconnected member sent the public form. The screen must not tell them "you
 * already have an account"; what is true (closed, and how to write to staff) goes to their inbox.
 *
 * Two a day for one address, over all server processes: each mail is a row in onboarding_events
 * (migration 139) under a keyed hash of the address, never the address. Written first and counted
 * with itself, so two at once cannot both slip past. Not written or not counted = no mail.
 */
const STEP = 'form_known_mail';
export const KNOWN_MAILS_PER_DAY = 2;
const DAY_MS = 86_400_000;

async function mayMail(db: SupabaseClient, email: string): Promise<boolean> {
  const key = process.env.ENCRYPTION_KEY;
  if (!key || key.length < 32) return false;
  const to = createHmac('sha256', `${key}:form-known-mail-v1`).update(email).digest('base64url');
  const sent = () => db.from('onboarding_events').select('id', { count: 'exact', head: true })
    .eq('step', STEP).eq('meta->>to', to).gte('created_at', new Date(Date.now() - DAY_MS).toISOString());
  const before = await sent();
  if (before.error || typeof before.count !== 'number' || before.count >= KNOWN_MAILS_PER_DAY) return false;
  const { error } = await db.from('onboarding_events').insert({ step: STEP, app_version: APP_VERSION, meta: { to } });
  if (error) return false;
  const now = await sent();
  return !now.error && typeof now.count === 'number' && now.count >= 1 && now.count <= KNOWN_MAILS_PER_DAY;
}

export const isClosedAccount = (status: unknown) => status === 'removed' || status === 'disconnected';

/** True only when the mail was accepted for sending. Never throws. `email` is already normalised. */
export async function mailClosedAccount(db: SupabaseClient, email: string, person: { id: string; name?: string | null }): Promise<boolean> {
  try {
    if (!(await mayMail(db, email))) return false;
    const mail = await notifyFormAccountClosed({ email, name: person.name, athleteId: person.id });
    if (!mail.ok) console.error('[signup] closed-account mail not sent', mail.code);
    return mail.ok;
  } catch (err) {
    console.error('[signup] closed-account mail failed:', errorCode(err));
    return false;
  }
}
