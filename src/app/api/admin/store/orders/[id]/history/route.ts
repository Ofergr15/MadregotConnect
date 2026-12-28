import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { toHistory } from '@/lib/store/order-history';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/admin/store/orders/[id]/history → { history: [{ from, to, by: { id, name }, at }] }, newest first.
// Admin + super user only, like the order itself. 503 until migration 231 is applied.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  // MANAGER ONLY (owner 15.12), the same gate as /api/admin/finance and /api/academy/payments:
  // who ordered what and for how much is payment data, so a coach — staff — gets 403 here.
  if (!(caller.isSuperUser || caller.role === 'admin')) {
    return NextResponse.json({ error: 'Manager access required', code: 'forbidden' }, { status: 403 });
  }
  try {
    const { id } = await params;
    const { data, error } = await createServerClient()
      .from('store_order_status_events')
      .select('from_status, to_status, changed_by, changed_by_name, changed_at')
      .eq('order_id', id)
      .order('changed_at', { ascending: false })
      .limit(200);
    if (error && isMissingTable(error)) return NextResponse.json({ error: 'history not migrated yet (231)', migrated: false }, { status: 503 });
    if (error) throw error;
    return NextResponse.json({ history: toHistory(data ?? []) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Failed to read order history:', errorCode(error));
    return NextResponse.json({ error: 'Failed to read order history' }, { status: 500 });
  }
}
