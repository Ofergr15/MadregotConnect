import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { joinersErr, joinersGate, remindJoiner } from '@/lib/onboarding/in-progress-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// POST /api/admin/joiners/remind { key } → { ok, reminder, world, reachable?, emailed }
//
// Owner 13.12 F2 (joiners_in_progress, off → 404): the stage's existing reminder to ONE person on the way in —
// `entry_nudge` (the entry queue's push, email when there is no device) or `join_link` (the approval mail
// again). `key` is the person's key from GET /api/admin/joiners/in-progress; the stage, the reminder and the
// once-a-day limit are all read on the server. Errors: 400 `key_required`, 404 `not_in_progress`,
// 409 `nothing_to_send` (waiting for approval), 429 `rate_limited` (already reminded today, Israel day),
// 503 `youth_unknown`. Approvers / super user only; refused while viewing-as.
export async function POST(request: Request) {
  const g = await joinersGate(request, true);
  if (g.denied) return g.denied;
  const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  if (!key || key.length > 200) return joinersErr(400, 'key_required');
  try {
    const r = await remindJoiner(g.db, g.caller, key);
    if (!r.ok) return joinersErr(r.status, r.code);
    return NextResponse.json(r);
  } catch (error) {
    console.error('[joiners/remind] POST failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to send the reminder'), { status: 500 });
  }
}
