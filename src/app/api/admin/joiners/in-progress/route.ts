import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { joinersErr, joinersGate, loadInProgress } from '@/lib/onboarding/in-progress-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/admin/joiners/in-progress → { total, lists: [{ world, total, steps: [{ step, count, stuck, people }] }], at }
//
// Owner 13.12 F2 (joiners_in_progress, off → 404): the people behind every count on the joiners screen, with
// their stage, the reminder that stage has and whether today's went out. Approvers / super user only.
// Adults and youth are separate lists (U21 closed world); a failed youth read → 503 `youth_unknown`.
// Contract: docs/native-contracts/joiners-in-progress.md.
export async function GET(request: Request) {
  const g = await joinersGate(request, false);
  if (g.denied) return g.denied;
  try {
    const now = new Date();
    const board = await loadInProgress(g.db, now);
    if (!board) return joinersErr(503, 'youth_unknown');
    return NextResponse.json({ ...board, at: now.toISOString() });
  } catch (error) {
    console.error('[joiners/in-progress] GET failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the joiners'), { status: 500 });
  }
}
