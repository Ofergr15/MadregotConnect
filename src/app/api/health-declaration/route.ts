import { apiError, internalErrorBody } from '@/lib/api-error';
import { declarationLocale } from '@/lib/health-declaration/content';
import { errorCode, memberGate, NO_STORE, notSetUp, readOwn, sign, signInput } from '@/lib/health-declaration/service';
import { isMissingTable } from '@/lib/supabase/schema-drift';

export const dynamic = 'force-dynamic';

/**
 * The club's health declaration, the caller's own (lib/health-declaration, migration 466).
 * GET ?locale=he|en → the text, the questions and the caller's status.
 * POST { version, hash, locale, name, agreed, answers } → signs it; 409 when the text changed since it was read.
 * 404 while the switch is off or the text is not written.
 */

const failed = (error: unknown): Response => {
  if (isMissingTable(error)) return notSetUp();
  console.error('[health-declaration] failed:', errorCode(error));
  return Response.json(internalErrorBody('The health declaration could not be read or saved'), { status: 500 });
};

export async function GET(request: Request) {
  try {
    const g = await memberGate(request);
    if (g.denied) return g.denied;
    const locale = declarationLocale(new URL(request.url).searchParams.get('locale'));
    return Response.json(await readOwn(g.db, g.athleteId, g.declaration, locale), { headers: NO_STORE });
  } catch (error) {
    return failed(error);
  }
}

export async function POST(request: Request) {
  try {
    const g = await memberGate(request);
    if (g.denied) return g.denied;
    const input = signInput(await request.json().catch(() => null), g.declaration);
    if (input === 'text_changed') return apiError(409, 'The text changed since it was read', 'conflict');
    if (input === 'bad_request') return apiError(400, 'An answer, the name or the tick is missing', 'bad_request');
    await sign(g.db, g.athleteId, g.declaration.version, input);
    return Response.json(await readOwn(g.db, g.athleteId, g.declaration, input.locale), { headers: NO_STORE });
  } catch (error) {
    return failed(error);
  }
}
