import { apiError } from '@/lib/api-error';
import { declarationLocale } from '@/lib/health-declaration/content';
import { failed, memberGate, NO_STORE, readOwn, sign, signInput } from '@/lib/health-declaration/service';

export const dynamic = 'force-dynamic';

/**
 * The club's health declaration, the caller's own (lib/health-declaration).
 * GET ?locale=he|en → the text, the questions, the caller's status (missing | valid | in_review | expired) and what they signed.
 * POST { requestId, version, hash, locale, name, agreed, answers, approval?: 'bring', signature (PNG, base64) } → signs it, also again (a renewal, or something changed);
 * `hash` is `hashYes` of the read when anything is answered "yes". A "yes" never stops the signing;
 * 409 when the text changed since it was read, 429 after five in a day.
 * 404 while the switch is off or there is no approved text; 404 with reason `not_available` under 18.
 * No birth date: GET answers only { status: 'birth_date_missing' }, POST 409 with that reason. It is completed on the profile first.
 */
export async function GET(request: Request) {
  try {
    const g = await memberGate(request);
    if (g.denied) return g.denied;
    const locale = declarationLocale(new URL(request.url).searchParams.get('locale'));
    return Response.json(await readOwn(g.db, g.athleteId, g.declaration, locale), { headers: NO_STORE });
  } catch (error) {
    return failed('health-declaration', error);
  }
}

export async function POST(request: Request) {
  try {
    const g = await memberGate(request);
    if (g.denied) return g.denied;
    const body = (await request.json().catch(() => null)) as { signature?: unknown } | null;
    const input = signInput(body, g.declaration);
    if (input === 'text_changed') return apiError(409, 'The text changed since it was read', 'conflict');
    if (input === 'bad_request') return apiError(400, 'An answer, the name or the tick is missing', 'bad_request');
    const kept = await sign(g.db, g.athleteId, g.declaration, input, body?.signature);
    if (kept === 'no_signature') return apiError(400, 'The drawn signature is missing', 'bad_request', { reason: 'no_signature' });
    if (kept === 'too_many') return apiError(429, 'Signed too many times today', 'rate_limited');
    return Response.json(await readOwn(g.db, g.athleteId, g.declaration, input.locale), { headers: NO_STORE });
  } catch (error) {
    return failed('health-declaration', error);
  }
}
