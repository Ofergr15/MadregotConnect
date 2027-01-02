import { NextResponse } from 'next/server';
import { requireApprover } from '@/lib/auth/require-approver';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { academyPlaces, requestToAcademy } from '@/lib/academy/from-request';
import { openPacksOn } from '@/lib/academy/open-packs';
import { createServerClient } from '@/lib/supabase/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * A request for the club, let straight into the academy. For whoever may approve a request AND manages the academy
 * (an approver who is the academy manager, an admin or the super user); anybody else: 403.
 *
 *   GET  → { coaches: [{ id, name }], packs: [{ id, n, name }], mayOpen } (`mayOpen`: this caller may open a pack, `academy_open_packs`)
 *   POST { id, coachIds: [..], bandId?, shownEmail? }  → { ok, athleteId, coachName, packName, emailed }
 *
 * Contract: docs/native-contracts/request-to-academy.md.
 */
async function gate(request: Request) {
  const { denied: notApprover } = await requireApprover(request);
  if (notApprover) return { denied: notApprover } as const;
  const { denied, caller } = await requireAcademyManager(request);
  return denied ? ({ denied } as const) : ({ denied: null, caller } as const);
}

export async function GET(request: Request) {
  try {
    const g = await gate(request);
    return g.denied ?? NextResponse.json({ ...(await academyPlaces()), mayOpen: await openPacksOn(createServerClient(), g.caller.athleteId).catch(() => false) });
  } catch (err) {
    console.error('to-academy: places not read:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load', code: 'internal' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const g = await gate(request);
    if (g.denied) return g.denied;
    return await requestToAcademy(await request.json().catch(() => ({})), g.caller);
  } catch (err) {
    console.error('to-academy failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
  }
}
