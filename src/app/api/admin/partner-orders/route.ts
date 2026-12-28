import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { summarize, toCsv, type PartnerOrderRow } from '@/lib/partner-orders/summary';
import { mayViewPartnerOrders } from '@/lib/club-numbers/access';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/admin/partner-orders — "מדרגות במספרים › שותפויות", money: the super user or the
// primary admin only, the same line as /api/admin/finance (ROLE-AUDIT S12). The club_managers list
// opens the rest of "מדרגות במספרים", not partner order amounts; an extra-role admin neither.
// `?format=csv` downloads every order. Commission is never selected (Ofer: internal and sensitive).
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!mayViewPartnerOrders(caller)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const supabase = createServerClient();
  const { data, error } = await supabase.from('partner_orders').select('partner, via, order_number, amount, ordered_at').order('ordered_at', { ascending: false });
  if (error) { console.error('[partner-orders] read failed:', errorCode(error)); return NextResponse.json({ error: 'Failed to load' }, { status: 500 }); }
  const rows = (data ?? []) as PartnerOrderRow[];
  if (new URL(request.url).searchParams.get('format') === 'csv') {
    return new NextResponse(toCsv(rows), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="madregot-partner-orders.csv"' } });
  }
  return NextResponse.json(summarize(rows));
}
