import type { SupabaseClient } from '@supabase/supabase-js';
import { tellSignInChanged } from '@/lib/account/sign-in-changed';
import { addressMark, makeCodeFor } from '@/lib/auth/member-password';
import { notifyLoginCode } from '@/lib/email';
import { matchCode, takeCode } from '@/lib/join-flow/codes';
import { plainAddress } from '@/lib/join-flow/person';

/**
 * Connecting one more way in asks for more than an open session: a fresh code from the member's own mailbox (`join_account_first`).
 * The code has a key of its own, so it opens no sign-in and chooses no password. The key names
 * the address too: once that changes, a code mailed to the old one fits nothing.
 */
const key = (athleteId: string, email: string) => `connect-apple:${athleteId}:${addressMark(email)}`;

async function addressOf(db: SupabaseClient, athleteId: string): Promise<{ email: string; name: string | null } | null> {
  const { data, error } = await db.from('athletes').select('name, email').eq('id', athleteId).maybeSingle();
  if (error) throw error;
  const row = data as { name: string | null; email: string | null } | null;
  const email = (row?.email ?? '').trim().toLowerCase();
  return plainAddress(email) ? { email, name: row?.name ?? null } : null;
}

/** The code goes out after the answer (`later`). */
export async function sendConnectCode(db: SupabaseClient, athleteId: string, later: (work: () => Promise<void>) => void): Promise<'sent' | 'no-address' | 'too-many'> {
  const at = await addressOf(db, athleteId);
  if (!at) return 'no-address';
  const code = await makeCodeFor(db, key(athleteId, at.email));
  if (code === 'too-many') return 'too-many';
  later(async () => {
    const mail = await notifyLoginCode({ email: at.email, code, name: at.name, athleteId, toConfirm: 'connect' });
    if (!mail.ok && mail.status !== 'skipped') console.error('[auth/connect] mail not accepted', mail.code);
  });
  return 'sent';
}

/** Used once, right or not made after all: the person asks for another one. */
export async function useConnectCode(db: SupabaseClient, athleteId: string, typed: unknown): Promise<boolean> {
  const at = await addressOf(db, athleteId);
  if (!at) return false;
  const own = key(athleteId, at.email);
  const checked = await matchCode(db, own, typed);
  return checked.answer === 'right' && !!await takeCode(db, own, checked.id);
}

export async function tellConnected(db: SupabaseClient, athleteId: string): Promise<void> {
  try {
    const at = await addressOf(db, athleteId);
    if (at) await tellSignInChanged({ athleteId, email: at.email, name: at.name }, 'apple');
  } catch (err) { console.error('[auth/connect] the notice was not sent', { athleteId, code: (err as { code?: string } | null)?.code ?? 'failed' }); }
}
