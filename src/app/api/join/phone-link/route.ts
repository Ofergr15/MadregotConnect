import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { notifyPhoneLink } from '@/lib/email';
import { deviceFromUa } from '@/lib/onboarding/events';
import { approvedAppLink } from '@/lib/onboarding/app-link';
import { claimPhoneLink, phoneLinkMailed, releasePhoneLink } from '@/lib/onboarding/phone-link-claim';

export const dynamic = 'force-dynamic';

// POST /api/join/phone-link { token } — mail the member their own join link, to
// open on the phone ("Continue on the phone", components/install/ContinueOnPhone).
//
// Public like the rest of /join: the invite token is the credential. It only ever
// mails the address already on that invite row, never one the caller supplies, so
// it can't be used to send mail to a stranger. That address can be edited on the join screen until
// the first sign-in, so: one mail per invite per 2 minutes and 5 an hour (lib/onboarding/phone-link-claim). Open after
// the first sign-in too (lib/auth/invite-token): the in-app "on your phone" strip uses it, and
// the holder learns nothing but a masked address.
//
// `throttled` = asked a moment ago and nothing was mailed now; the screens say that, not "sent".

export async function POST(request: Request) {
  const { token } = (await request.json().catch(() => ({}))) as { token?: string };
  if (!token || typeof token !== 'string' || token.length < 16) return NextResponse.json({ error: 'bad-token' }, { status: 400 });
  const db = createServerClient();
  const { data: a } = await db.from('athletes').select('id, name, email, status').eq('invite_token', token).maybeSingle();
  const athlete = a as { id: string; name: string | null; email: string | null; status?: string | null } | null;
  // A removed member's link is a dead link: nothing is mailed.
  if (!athlete?.email || athlete.status === 'removed') return NextResponse.json({ error: 'unknown' }, { status: 404 });
  const claim = await claimPhoneLink(db, athlete.id, deviceFromUa(request.headers.get('user-agent')));
  if (!claim.ok) {
    if (claim.why === 'just-asked') return NextResponse.json({ ok: true, throttled: true });
    if (claim.why === 'too-many') return NextResponse.json({ error: 'too-many' }, { status: 429 });
    return NextResponse.json({ error: 'not-ready' }, { status: 503 });
  }
  const r = await notifyPhoneLink({ email: athlete.email, token, name: athlete.name, athleteId: athlete.id, appLink: await approvedAppLink(db as never, athlete.id) });
  if (!r.ok) {
    // 'failed' = no answer from the mail service: it may have gone, so it still counts.
    if (r.status !== 'failed') await releasePhoneLink(db, claim.id);
    return NextResponse.json({ error: 'send-failed' }, { status: 502 });
  }
  await phoneLinkMailed(db, claim.id);
  const at = athlete.email.indexOf('@');
  return NextResponse.json({ ok: true, to: `${athlete.email.slice(0, 1)}•••${athlete.email.slice(at)}` });
}
