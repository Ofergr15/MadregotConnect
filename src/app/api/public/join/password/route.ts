import { PasswordKnown, saveWaiting } from '@/lib/auth/member-password';
import { accountFirstOn } from '@/lib/auth/one-account';
import { PasswordBusy, passwordProblem } from '@/lib/auth/password-hash';
import { resolveFeature } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { waitingAccountAt } from '@/lib/join-flow/account';
import { answer, joinRoute, refuse } from '@/lib/join-flow/http';
import { readProof } from '@/lib/join-flow/tokens';

export const dynamic = 'force-dynamic';

/** The code just typed counts for this long; after it, a fresh one. */
const CODE_COUNTS_MS = 10 * 60_000;

const handle = joinRoute('public/join/password', async (db, body) => {
  const [first, { rows, failed }] = await Promise.all([accountFirstOn(db), readEnablementRows(['signin_password'], db)]);
  if (!first || failed || !rows?.some((r) => r.enabled)) return refuse('off', 404);
  const proof = readProof(body.proof);
  if (!proof || Date.now() - proof.provenAt > CODE_COUNTS_MS) return refuse('proof', 401);
  const problem = passwordProblem(body.password);
  if (problem) return refuse(problem, 400);
  const account = await waitingAccountAt(db, proof.email);
  if (!account) return refuse('not_available', 403);
  try {
    const done = await saveWaiting(db, account.id, body.password as string, (member) => resolveFeature('signin_password', rows, member).enabled);
    return done === 'saved' ? answer({ ok: true }) : done === 'too-many' ? refuse('too-many', 429) : refuse('not_available', 403);
  } catch (err) {
    if (err instanceof PasswordKnown) return refuse('known_password', 400);
    if (err instanceof PasswordBusy) return refuse('busy', 503);
    throw err;
  }
});

/**
 * POST /api/public/join/password { proof, password } — PUBLIC, flags join_account_first and signin_password. Somebody who waits for the
 * approval chooses a password, up to ten minutes after they typed the mailed code, and after they sent the form. { ok: true }.
 * 401 proof (a fresh code first); 403 not_available (no form yet, under 21, or not known); 400 too_short | too_long | known_password.
 */
export async function POST(request: Request) {
  return handle(request);
}
