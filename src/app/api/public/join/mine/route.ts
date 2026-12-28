import { authError, requireSession } from '@/lib/auth-session';
import { accountFirstOn } from '@/lib/auth/one-account';
import { bearerOf } from '@/lib/auth/phone-step';
import { provenBySession, waitingAccountAt } from '@/lib/join-flow/account';
import { answer, joinRoute, refuse } from '@/lib/join-flow/http';
import { standingOf, waitingBody } from '@/lib/join-flow/person';
import { CODE_FRESH_MS, signProof } from '@/lib/join-flow/tokens';

export const dynamic = 'force-dynamic';

const handle = joinRoute('public/join/mine', async (db, _body, request) => {
  if (!await accountFirstOn(db)) return refuse('off', 404);
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const { athleteId, email, viewingAsBy } = auth.user;
  if (viewingAsBy) return refuse('view_as_read_only', 403);
  if (auth.user.membership === 'active') return answer({ ok: true, state: 'member' });
  const account = await waitingAccountAt(db, email);
  if (!athleteId || account?.id !== athleteId) return refuse('proof', 401);
  // Only a session that began here with the mailed code proves the address.
  const provenAt = await provenBySession(db, bearerOf(request), athleteId);
  if (provenAt === null) return refuse('proof', 401);
  const at = await standingOf(db, email);
  if (at.is === 'waiting') return answer(waitingBody(at.row, email, provenAt));
  if (at.is === 'member' || at.is === 'closed') return answer({ ok: true, state: at.is });
  // A new request after a "no" needs an address that was proven lately, as in public/join/status.
  const fresh = at.is === 'new' || Date.now() - provenAt < CODE_FRESH_MS;
  return answer({ ok: true, state: at.is, ...(fresh ? { proof: signProof(email, provenAt) } : {}) });
});

/**
 * POST /api/public/join/mine — a signed-in account that waits, flag join_account_first. What is next for them, on any phone:
 *   { state: 'new', proof }      no form yet: the form, sent with this proof to public/join/request
 *   { state: 'waiting', key, sentAt, details }   as public/join/verify
 *   { state: 'declined', proof? }  { state: 'member' }  { state: 'closed' }
 * 401 proof: the address was not proven by this sign-in, so a code first. Off: 404 "off".
 */
export async function POST(request: Request) {
  return handle(request);
}
