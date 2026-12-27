import { NextResponse } from 'next/server';
import { authError, requireSession } from '@/lib/auth-session';
import { looksLikeAthleteId } from '@/lib/auth/view-as';
import { bearerOf, phoneStepArmed } from '@/lib/auth/phone-step';
import { answerRequest, askForApproval, endPhone, listPhones, phoneStatus, type Answer, type PhoneCaller } from '@/lib/auth/phone-requests';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const HEADERS = { 'Cache-Control': 'private, no-store' };
const send = (a: Answer) => NextResponse.json(a.body, { status: a.status, headers: HEADERS });

async function run(request: Request, work: (c: PhoneCaller, db: ReturnType<typeof createServerClient>) => Promise<Answer>): Promise<Response> {
  if (!phoneStepArmed()) return NextResponse.json({ error: 'not_found', code: 'not_found' }, { status: 404, headers: HEADERS });
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  // Seen as another member, this would mix two people: the phone is the admin's own.
  if (auth.user.viewingAsBy) return send({ status: 403, body: { error: 'forbidden', code: 'forbidden' } });
  try {
    return send(await work({ user: auth.user, token: bearerOf(request), userAgent: request.headers.get('user-agent') }, createServerClient()));
  } catch (err) {
    console.error('[auth/phone] failed', { code: (err as { code?: string })?.code ?? (err as Error)?.name });
    return send({ status: 503, body: { error: 'unavailable', code: 'unavailable' } });
  }
}

/** The approval of a new phone: its state, and for an approved phone who waits. `?phones=1` lists the approved ones. */
export async function GET(request: Request) {
  return run(request, async (c, db) => {
    const q = new URL(request.url).searchParams;
    const athleteId = q.get('athleteId');
    if (athleteId && !looksLikeAthleteId(athleteId)) return { status: 400, body: { error: 'bad_request', code: 'bad_request' } };
    return q.get('phones') === '1' ? listPhones(db, c, athleteId) : phoneStatus(db, c);
  });
}

/** `{ action: 'ask' }`, `{ action: 'approve', id, number }`, `{ action: 'decline', id }` or `{ action: 'end', id }`. */
export async function POST(request: Request) {
  return run(request, async (c, db) => {
    const body = (await request.json().catch(() => null)) as { action?: unknown; id?: unknown; number?: unknown } | null;
    if (body?.action === 'ask') return askForApproval(db, c);
    const id = typeof body?.id === 'string' && looksLikeAthleteId(body.id) ? body.id : null;
    const number = typeof body?.number === 'string' && /^\d{2}$/.test(body.number) ? Number(body.number) : body?.number;
    if (id && body?.action === 'approve' && Number.isInteger(number)) return answerRequest(db, c, id, number as number);
    if (id && body?.action === 'decline') return answerRequest(db, c, id, null);
    if (id && body?.action === 'end') return endPhone(db, c, id);
    return { status: 400, body: { error: 'bad_request', code: 'bad_request' } };
  });
}
