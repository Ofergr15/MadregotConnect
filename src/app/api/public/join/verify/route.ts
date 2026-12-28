import { NextResponse } from 'next/server';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { accountFirstOn } from '@/lib/auth/one-account';
import { mintMemberSession } from '@/lib/auth/member-session';
import { openAccount } from '@/lib/join-flow/account';
import { matchCode, putCodeBack, takeCode } from '@/lib/join-flow/codes';
import { answer, joinRoute, refuse } from '@/lib/join-flow/http';
import { standingOf, waitingBody } from '@/lib/join-flow/person';
import { signProof } from '@/lib/join-flow/tokens';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';
import { normaliseEmail } from '@/lib/signup';

export const dynamic = 'force-dynamic';

const handle = joinRoute('public/join/verify', async (db, body, request) => {
  const email = normaliseEmail(typeof body.email === 'string' ? body.email : '');
  const checked = email ? await matchCode(db, email, body.code) : null;
  if (!email || checked?.answer !== 'right') return refuse('bad-code', 401);
  const standing = await standingOf(db, email);
  const spent = await takeCode(db, email, checked.id);
  if (!spent) return refuse('bad-code', 401);

  // Until the answer is made the code can still go back; once there is a session it is used for good.
  let made = false;
  try {
    if (standing.is === 'member') {
      const minted = await mintMemberSession(db as never, { ...standing.member, email }, { way: 'join_code', headers: request.headers });
      if (!minted.ok) throw new Error('session not made');
      made = true;
      await recordOnbEvent({ step: 'code_verified', athleteId: standing.member.id, device: deviceFromUa(request.headers.get('user-agent')) });
      const response = answer({ ...minted.body, state: 'member' }) as NextResponse;
      const device = signDeviceToken(email);
      if (device) response.cookies.set(DEVICE_COOKIE, device, DEVICE_COOKIE_OPTIONS);
      return response;
    }
    if (standing.is === 'closed') return answer({ ok: true, state: 'closed' });
    // `join_account_first`: an account that waits, and its session, before the form. After a "no" there is none from here.
    const account = (standing.is === 'waiting' || standing.is === 'new') && await accountFirstOn(db) ? await openAccount(db, email, request.headers) : null;
    if (account) made = true;
    if (standing.is === 'waiting') return answer({ ...waitingBody(standing.row, email, Date.now()), ...account });
    return answer({ ok: true, state: standing.is, proof: signProof(email), ...account });
  } catch (err) {
    if (!made) await putCodeBack(db, spent);
    throw err;
  }
});

/**
 * POST /api/public/join/verify { email, code } — PUBLIC, flag native_join_flow.
 * One error for every wrong code. After the right one, what is true about the address: `member` gets the
 * session that today's email code gives, by the same rule and the same function; nobody else gets one. With join_account_first,
 * `new` and `waiting` also carry { athleteId, email, session }: an account that waits (lib/join-flow/account), open to no club content.
 */
export async function POST(request: Request) {
  return handle(request);
}
