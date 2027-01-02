'use client';

import { getSupabase } from '@/lib/supabase/client';
import { clearIdentityKeys } from '@/lib/auth/identity-keys';
import { blockSilentReauth } from '@/lib/auth/silent-reauth';
import { heldToken, invalidateBearerToken } from '@/lib/auth/bearer-headers';
import { clearPendingVerifier } from '@/lib/auth/login-handoff';
import { forgetReturnTo } from '@/lib/auth/return-to';

/**
 * Sign out for real, everywhere this browser keeps a claim to an identity.
 *
 * There are four of them and every sign-out button only ever cleared one:
 *
 *  1. the Supabase session in localStorage — what `auth.signOut()` handles;
 *  2. the identity keys (athlete_id, coach_email, admin_session, "view as", …);
 *  3. the signed httpOnly `mc_device` cookie, good for a YEAR, which the landing
 *     page trades for a brand-new session the moment you arrive there — this is
 *     why signing out looked like a refresh that left you logged in;
 *  4. a pending login verifier, which the same page will happily claim.
 *
 * Wrong in different ways in five places before this, so it lives here once.
 *
 * Never throws: nothing about a failed sign-out should trap somebody on the
 * screen they are trying to leave. Each step is independent, and the local ones
 * still run when the network call fails — the caller navigates regardless.
 */
export async function signOutEverywhere(): Promise<void> {
  // First, and awaited: while this cookie exists the landing page can put them
  // straight back in, so it has to be gone before we navigate there.
  try {
    // With the token, so that the server knows which phone is leaving (lib/auth/phone-sign-out).
    const token = heldToken();
    await fetch('/api/auth/sign-out', { method: 'POST', ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) });
  } catch {
    // Offline. The local wipe below still logs them out of this browser, and the
    // cookie alone cannot mint a session without the Supabase call that needs
    // the network anyway.
  }
  try {
    // This browser only: without a scope Supabase ends every session of the account, the phone app's too.
    await getSupabase().auth.signOut({ scope: 'local' });
  } catch {
    // A revoke that did not reach Supabase must not keep them here — the local
    // identity is what the shell reads, and that is cleared next.
  }
  // Belt and braces for a soft navigation, where the module keeps its state: the
  // latch stops any in-flight recovery from re-minting a session on the way out.
  blockSilentReauth();
  // The in-memory access token is emptied by auth-js's SIGNED_OUT event, which a
  // signOut() that failed on the network never fires: drop it here so nothing on
  // this page can send the last person's token again.
  invalidateBearerToken();
  clearPendingVerifier();
  forgetReturnTo();
  clearIdentityKeys();
}
