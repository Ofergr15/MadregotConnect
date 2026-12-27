import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { approvalDetail } from '@/lib/result-approval/admin';
import { approvalGate, noStore, unavailable } from '@/lib/result-approval/gate';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** GET /api/admin/result-approvals/[id] — one waiting or decided result with its evidence (splits, heart rate, second recordings) and its log. Role admin only. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await approvalGate(request);
  if (gate.out) return gate.out;
  const { id } = await params;
  if (!UUID.test(id)) return apiError(404, 'Not found');
  try {
    const detail = await approvalDetail(gate.db, id, gate.me);
    return detail ? NextResponse.json(detail, noStore) : apiError(404, 'Not found');
  } catch (err) {
    return unavailable('GET /api/admin/result-approvals/[id]', err);
  }
}
