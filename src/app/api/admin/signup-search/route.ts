import { NextResponse } from 'next/server';
import { NotRead } from '@/lib/admin/leads-server';
import { findSignups, SIGNUP_SEARCH_LIMIT, SIGNUP_SEARCH_MIN, type SignupHit } from '@/lib/admin/signup-search';
import { readSignupPeople, signupSearchScope } from '@/lib/admin/signup-search-server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;
const QUERY_MAX = 80;

/**
 * POST /api/admin/signup-search { q } — find somebody who signed up, by name (Hebrew or English), mail or phone. Writes nothing:
 * a POST because what is typed may be a phone or a mail address, and an address line is kept in request logs.
 *
 * Every track and every state, one row per person, newest first. Who finds whom: signupSearchScope. `scope` says which
 * tracks were searched, so an empty answer is not read as "nobody". A failed read is a 503, never an empty list.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const scope = signupSearchScope(caller);
    if (!scope.club && !scope.academy) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403, headers: NO_STORE });

    const body = (await request.json().catch(() => null)) as { q?: unknown } | null;
    const q = (typeof body?.q === 'string' ? body.q : '').trim().slice(0, QUERY_MAX);
    if (q.length < SIGNUP_SEARCH_MIN) return NextResponse.json({ error: 'q is too short', code: 'too_short' }, { status: 400, headers: NO_STORE });

    const found = findSignups(await readSignupPeople(createServerClient(), scope), q);
    const hits: SignupHit[] = found.slice(0, SIGNUP_SEARCH_LIMIT).map((p) => ({
      ref: p.ref, refs: p.refs, name: p.name, track: p.track, tracks: p.tracks, state: p.state, step: p.step,
      since: p.since, email: p.email, phone: p.phone, athleteId: p.athleteId,
    }));
    return NextResponse.json({ hits, total: found.length, scope }, { headers: NO_STORE });
  } catch (error) {
    console.error('[admin/signup-search] not read:', errorCode(error));
    return NextResponse.json({ error: 'The search failed', code: 'not_read' }, { status: error instanceof NotRead ? 503 : 500, headers: NO_STORE });
  }
}
