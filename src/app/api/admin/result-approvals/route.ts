import { after, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { getClubRecords } from '@/lib/prs/club-records-store';
import { listApprovals } from '@/lib/result-approval/admin';
import { approvalGate, noStore, unavailable } from '@/lib/result-approval/gate';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/admin/result-approvals?status=waiting|decided&cursor=&baseline=1 — results that would enter a top 10 of the club and wait
 * for an admin, or what was decided. Role admin only; a coach gets 403. Behind `club_result_approval` (off = 404).
 */
export async function GET(request: Request) {
  const gate = await approvalGate(request);
  if (gate.out) return gate.out;
  const q = new URL(request.url).searchParams;
  const status = q.get('status') ?? 'waiting';
  if (status !== 'waiting' && status !== 'decided') return apiError(400, 'bad status');
  try {
    const body = await listApprovals(gate.db, { status, baseline: q.get('baseline') === '1', cursor: q.get('cursor'), me: gate.me });
    // The club table is where results are found: an old one is computed again after this answer, not in front of it.
    after(async () => { await getClubRecords(gate.db).catch((err) => console.error('[result-approval] club table not refreshed:', errorCode(err))); });
    return NextResponse.json(body, noStore);
  } catch (err) {
    return unavailable('GET /api/admin/result-approvals', err);
  }
}
