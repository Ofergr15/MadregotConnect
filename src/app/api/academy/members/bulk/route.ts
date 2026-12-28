import { NextResponse } from 'next/server';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { parseBulk, staffMove } from '@/lib/academy/manage';
import { runBulk } from '@/lib/academy/manage-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST /api/academy/members/bulk — one write for one trainee or many.
 *
 *   { athleteIds, action: 'coach',   coachIds[] | coachId | null, notify? }  replace the coaches, or unpair
 *   { athleteIds, action: 'addCoach', coachIds[] | coachId, notify? }  add coaches, keep the rest
 *   { athleteIds, action: 'removeCoach', coachId }               drop one coach, keep the rest
 *   { athleteIds, action: 'band',    bandId | null }            set the goal band
 *   { athleteIds, action: 'remove' }                            out of the academy, still in the club
 *   { athleteIds, action: 'add',     coachIds? | coachId?, bandId?, notify? } approved club members, straight in
 *   { athleteIds, action: 'restore', coachId?, notify? }        bring back, with the last coach by default
 *
 * Switch `send_approval_gate` on, and several trainees are told: `messageWaits` on the row = saved, and their message waits for an approval;
 * `messageLost` = it could not be put up for one, so it is not sent. `partOfMany: true` = one of several requests of one press.
 *
 * Academy manager only, except the single move in or out (staffMove): that is every staff member's. Every id is checked on its own — 'coach', 'band' and
 * 'remove' need a current academy member, 'add' and 'restore' an approved club
 * member who is not one — and the answer is per id. A coach change writes the
 * same history as PUT /api/academy/coach (writeCoachPair); a removal the same
 * as PUT /api/athletes (applyAcademyMembership).
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await requireAcademyManager(request);
    if (denied && !caller.isStaff) return denied;
    const body = await request.json().catch(() => ({}));
    const parsed = parseBulk(body);
    if (denied) {
      const one = typeof parsed === 'string' ? null : staffMove(parsed);
      return one ? await runBulk(one, caller) : denied;
    }
    if (typeof parsed === 'string') return NextResponse.json({ error: parsed }, { status: 400 });
    return await runBulk(parsed, caller, { partOfMany: body?.partOfMany === true });
  } catch (error) {
    console.error('Academy bulk error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}
