import { NextResponse } from 'next/server';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { mintMemberSession } from '@/lib/auth/member-session';
import { clientIp } from '@/lib/academy/intake';
import { withinDay } from '@/lib/auth/day-limits';
import { deviceKey, signedInHereBefore } from '@/lib/auth/code-binding';
import { matchCode, mayTryCode, putCodeBack, takeCode, triesBoundedWhenUncounted } from '@/lib/join-flow/codes';
import { answer, joinRoute, refuse } from '@/lib/join-flow/http';
import { standingOf, waitingBody } from '@/lib/join-flow/person';
import { signProof } from '@/lib/join-flow/tokens';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';
import { normaliseEmail } from '@/lib/signup';
import { normaliseCode } from '@/lib/auth/email-code';

export const dynamic = 'force-dynamic';

const handle = joinRoute('public/join/verify', async (db, body, request) => {
  const email = normaliseEmail(typeof body.email === 'string' ? body.email : '');
  // A code that isn't six digits is a wrong code and uses nothing. Then the quarter-hour limits (a try they refuse is
  // answered as before and uses nothing of the day), then the day's tries, per address and network
  // (lib/auth/day-limits), for any address alike. Every refusal is the one answer this route gives a wrong code.
  // Only the codes of the device that asks (`device`, lib/auth/code-binding) are looked at, counted and charged.
  const device = deviceKey(body.device);
  if (!email || normaliseCode(body.code).length !== 6) return refuse('bad-code', 401);
  if ((await mayTryCode(db, email, device)) !== 'yes') return refuse('bad-code', 401);
  // The day's tries are asked only of a try that took one of this device's own tries (matchCode).
  const day = () => withinDay(db, 'try', 'join', email, clientIp(request.headers),
    { signedInBefore: signedInHereBefore(request, email), whenUncounted: () => triesBoundedWhenUncounted(db, email).catch(() => false) });
  const checked = email ? await matchCode(db, email, body.code, device, day) : null;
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
    if (standing.is === 'waiting') return answer(waitingBody(standing.row, email, Date.now()));
    return answer({ ok: true, state: standing.is, proof: signProof(email) });
  } catch (err) {
    if (!made) await putCodeBack(db, spent);
    throw err;
  }
});

/**
 * POST /api/public/join/verify { email, code, device } (device optional) — PUBLIC, flag native_join_flow.
 * One error for every wrong code. After the right one, what is true about the address: `member` gets the
 * session that today's email code gives, by the same rule and the same function; nobody else gets one.
 */
export async function POST(request: Request) {
  return handle(request);
}
