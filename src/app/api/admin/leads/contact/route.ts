import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { mayReadInquiries } from '@/lib/admin/inquiries-access';
import { INQUIRIES_CARD_FEATURE } from '@/lib/admin/inquiries-card';
import { findInquiry, NotRead } from '@/lib/admin/leads-server';
import { isFeatureEnabled } from '@/lib/features/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_STORE = { headers: { 'Cache-Control': 'private, no-store' } };

/**
 * GET /api/admin/leads/contact?ref= → { phone: string | null } — the number of ONE person of 'פניות', on a tap.
 *
 * Only for somebody on the personal list (`inquiries_access`), and only of a person their own list shows: the list is
 * built again and the ref is looked for in it, so the rules are the list's own. Never while viewing as somebody. Somebody
 * under 21: only for whoever was given their number before (an approver who is an admin). The number is never logged.
 * 404 while `native_inquiries_card` is off.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (caller.viewingAsBy) return NextResponse.json({ error: 'forbidden', code: 'view_as' }, { status: 403 });
    const db = createServerClient();
    const access = await mayReadInquiries(db, caller);
    if (access.level === 'none') return NextResponse.json({ error: 'forbidden', code: 'not_on_list' }, { status: 403 });
    if (!(await isFeatureEnabled(INQUIRIES_CARD_FEATURE, caller.athleteId, db))) {
      return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    }
    const ref = new URL(request.url).searchParams.get('ref');
    if (!ref) return NextResponse.json({ error: 'ref is required' }, { status: 400 });

    const lead = await findInquiry(db, access, ref);
    if (!lead) return NextResponse.json({ error: 'not found', code: 'no_such_inquiry' }, { status: 404 });
    return NextResponse.json({ phone: lead.phone }, NO_STORE);
  } catch (err) {
    console.error('Failed to read an inquiry\'s contact:', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json({ error: 'Failed to read the contact' }, { status: err instanceof NotRead ? 503 : 500 });
  }
}
