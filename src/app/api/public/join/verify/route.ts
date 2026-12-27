import { NextResponse } from 'next/server';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { mintMemberSession } from '@/lib/auth/member-session';
import { checkCode, spendCodes } from '@/lib/join-flow/codes';
import { answer, joinRoute, refuse } from '@/lib/join-flow/http';
import { standingOf, waitingBody } from '@/lib/join-flow/person';
import { signProof } from '@/lib/join-flow/tokens';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';
import { normaliseEmail } from '@/lib/signup';

export const dynamic = 'force-dynamic';

const handle = joinRoute('public/join/verify', async (db, body, request) => {
  const email = normaliseEmail(typeof body.email === 'string' ? body.email : '');
  if (!email || (await checkCode(db, email, body.code)) !== 'right') return refuse('bad-code', 401);
  const standing = await standingOf(db, email);
  await spendCodes(db, email);

  if (standing.is === 'member') {
    const minted = await mintMemberSession(db as never, { ...standing.member, email }, { way: 'join_code', headers: request.headers });
    if (!minted.ok) throw new Error('session not made');
    await recordOnbEvent({ step: 'code_verified', athleteId: standing.member.id, device: deviceFromUa(request.headers.get('user-agent')) });
    const response = answer({ ...minted.body, state: 'member' }) as NextResponse;
    const device = signDeviceToken(email);
    if (device) response.cookies.set(DEVICE_COOKIE, device, DEVICE_COOKIE_OPTIONS);
    return response;
  }
  if (standing.is === 'closed') return answer({ ok: true, state: 'closed' });
  if (standing.is === 'waiting') return answer(waitingBody(standing.row, email, Date.now()));
  return answer({ ok: true, state: standing.is, proof: signProof(email) });
});

/**
 * POST /api/public/join/verify { email, code } — PUBLIC, flag native_join_flow.
 * One error for every wrong code. After the right one, what is true about the address: `member` gets the
 * session that today's email code gives, by the same rule and the same function; nobody else gets one.
 */
export async function POST(request: Request) {
  return handle(request);
}
