import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { resendJoinLink } from '@/lib/admin/join-link-resend';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/registrations/resend — send an already-approved applicant their
 * join link again.
 *
 * The gap this closes: approval mails the link exactly once, and if that send
 * fails (or lands in spam, or the address had a typo) the person is approved,
 * waiting, and unreachable from every screen in the app. The link was only
 * recoverable from the database. This is the same mail, to the same address, for a
 * request that is ALREADY approved — it grants nothing that the approval didn't.
 *
 * Same gate as approve: a verified session AND canApprove. It is a mutation
 * (it can re-mint the token) and it emails a credential, so it is not open to
 * members. Note it deliberately cannot approve anything — a non-approved request
 * is a 400, not a shortcut.
 */
export async function POST(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);
    if (!auth.user.canApprove) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const { id } = (await request.json().catch(() => ({}))) as { id?: string };
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const r = await resendJoinLink(createServerClient(), id, !!auth.user.isSuperUser);
    if (!r.found) return NextResponse.json({ error: 'Registration not found' }, { status: 404 });
    if (!r.approved && r.refused) return NextResponse.json(r.refused, { status: 403 });
    if (!r.approved) return NextResponse.json({ error: 'not-approved' }, { status: 400 });

    // ok:true either way, and the link ALWAYS rides back. A refusal here is not the
    // caller's mistake and there is nothing for them to retry — but the URL is the
    // useful half of the answer, and copying it out is the one thing that always
    // works. Failing this request would take the link away with it.
    return NextResponse.json({
      ok: true,
      emailed: r.emailed,
      emailReason: r.emailReason,
      joinUrl: r.joinUrl,
    });
  } catch (err) {
    console.error('Failed to resend an approval link:', errorCode(err));
    return NextResponse.json({ error: 'Failed to resend' }, { status: 500 });
  }
}
