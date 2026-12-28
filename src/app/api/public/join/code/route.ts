import { after } from 'next/server';
import { clientIp } from '@/lib/academy/intake';
import { CODE_TTL_MS } from '@/lib/auth/email-code';
import { withinDay } from '@/lib/auth/day-limits';
import { deviceKey, signedInHereBefore } from '@/lib/auth/code-binding';
import { mailCode } from '@/lib/join-flow/codes';
import { answer, joinRoute, refuse } from '@/lib/join-flow/http';
import { mayAsk } from '@/lib/join-flow/limits';
import { plainAddress } from '@/lib/join-flow/person';
import { normaliseEmail } from '@/lib/signup';

export const dynamic = 'force-dynamic';

const handle = joinRoute('public/join/code', async (db, body, request) => {
  const email = normaliseEmail(typeof body.email === 'string' ? body.email : '');
  if (!plainAddress(email)) return refuse('invalid-email', 400);
  if (!(await mayAsk(db, email, clientIp(request.headers)))) return refuse('too-many', 429);
  // The day's mails, per address and network (lib/auth/day-limits), counted before anything is known of the address.
  // The ceiling over every route counts what the sign-in route mailed, which only a member's address has: when only it
  // says no, the answer stays the one every address gets, and nothing is mailed.
  const why = { ceiling: false };
  if (!(await withinDay(db, 'send', 'join', email, clientIp(request.headers), { signedInBefore: signedInHereBefore(request, email), why }))) {
    if (!why.ceiling) return answer({ error: 'too-many', code: 'day_limit' }, 429);
  }
  // The code belongs to the device that asked (`device`, lib/auth/code-binding).
  const device = deviceKey(body.device);
  if (!why.ceiling) after(() => mailCode(db, email, device));
  return answer({ ok: true, expiresInSeconds: CODE_TTL_MS / 1000, resendAfterSeconds: 30 });
});

/**
 * POST /api/public/join/code { email, device } (device optional) — PUBLIC, flag native_join_flow. A code to any address.
 * The same answer for every address: who it is is looked up only after the answer (lib/join-flow/codes).
 */
export async function POST(request: Request) {
  return handle(request);
}
