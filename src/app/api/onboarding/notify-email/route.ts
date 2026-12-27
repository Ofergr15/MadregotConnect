import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { announceSignupRequest } from '@/lib/signup-queue';
import { notifyRegistrationReceived } from '@/lib/email';
import { EMAIL_CHANGES_PER_HOUR, TOO_MANY_CHANGES_HE, recentEmailChanges } from '@/lib/onboarding/notify-email-limit';
import { recordPackChange } from '@/lib/groups/pack-history';
import { israelToday } from '@/lib/utils';
import { COACH_ID } from '@/lib/constants';

export const dynamic = 'force-dynamic';

// The address a Strava sign-in is told on — "how will we tell you you're in?".
//
// Strava gives us no email, so the only address on file is the synthetic
// strava_<id>@strava.madregot.local, and an iPhone Safari tab cannot receive a
// push. Everyone like that who waited days for approval was lost (analysis
// 2026-10-10: 1 of 7 left an address while it was optional). Since 2026-10-19 the
// waiting screen REQUIRES it: GET says whether it is still missing, POST saves it.
//
// The address goes on their PENDING signup request (migration 140), never onto the
// athlete row — a real address there would stop requireSession matching their
// Strava login (see the synthetic-email note in lib/auth). Read by both approval
// routes to send the "you're in" mail.
//
// An approved member has no open request, so there is nowhere to keep an address and no mail left to send:
// GET says nothing is needed, POST answers 409 already-approved instead of a "saved" that saved nothing.
//
// The first save is also when the approvers hear about them (announceSignupRequest):
// queuePendingStravaSignup holds the alert back until there is someone to tell.
const EMAIL = /^[^\s@*]+@[^\s@*]+\.[^\s@*]{2,}$/;

type Db = ReturnType<typeof createServerClient>;

async function pendingRequest(db: Db, athleteId: string) {
  const { data, error } = await db.from('signup_requests')
    .select('id, email, notify_email')
    .eq('athlete_id', athleteId).eq('status', 'pending')
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  return { row: data as { id: string; email: string; notify_email: string | null } | null, error };
}

export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const athleteId = auth.user.athleteId;
  if (!athleteId) return NextResponse.json({ needed: false, email: null });
  const db = createServerClient();
  const { data: athlete } = await db.from('athletes').select('email, name, approved').eq('id', athleteId).maybeSingle();
  // A real address on the row means the ordinary mails already reach them.
  if (!isSyntheticAuthEmail((athlete as { email?: string | null } | null)?.email)) return NextResponse.json({ needed: false, email: null });
  const { row, error } = await pendingRequest(db, athleteId);
  if (!row && !error && (athlete as { approved?: boolean | null } | null)?.approved === true) return NextResponse.json({ needed: false, email: null });
  return NextResponse.json({
    needed: true,
    email: row?.notify_email ?? null,
    name: (athlete as { name?: string | null } | null)?.name ?? null,
  });
}

export async function POST(request: Request) {
  const auth = await requireSession(request);
  // Exempt from the approval gate (lib/auth/approval-gate), so a pending member gets here.
  if (!auth.ok) return authError(auth);
  const athleteId = auth.user.athleteId;
  if (!athleteId) return NextResponse.json({ error: 'no-athlete' }, { status: 400 });
  const { email, groupId } = (await request.json().catch(() => ({}))) as { email?: string; groupId?: string | null };
  const clean = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(clean) || clean.endsWith('.local')) return NextResponse.json({ error: 'bad-email' }, { status: 400 });

  const db = createServerClient();
  const { data: athlete } = await db.from('athletes').select('email, name, group_id, approved').eq('id', athleteId).maybeSingle();
  const a = athlete as { email?: string | null; name?: string | null; group_id?: string | null; approved?: boolean | null } | null;
  if (!a) return NextResponse.json({ error: 'no-athlete' }, { status: 400 });

  const { row, error: readError } = await pendingRequest(db, athleteId);
  if (readError && (readError.code === '42703' || readError.code === 'PGRST204')) return NextResponse.json({ error: 'not-ready' }, { status: 503 });
  if (readError) return NextResponse.json({ error: 'failed' }, { status: 500 });

  if (!row && a.approved === true) return NextResponse.json({ ok: false, saved: false, error: 'already-approved' }, { status: 409 });

  const first = !row?.notify_email;
  const changed = row?.notify_email !== clean;
  // A few changes an hour, as for the claim link: enough to fix a typing mistake.
  const before = changed ? await recentEmailChanges(db, athleteId) : null;
  if (before !== null && before >= EMAIL_CHANGES_PER_HOUR) {
    return NextResponse.json({ ok: false, saved: false, error: 'too-many', message: TOO_MANY_CHANGES_HE }, { status: 429 });
  }
  let requestEmail = row?.email || (a.email ?? '');
  if (row) {
    if (changed) {
      const { error } = await db.from('signup_requests').update({ notify_email: clean }).eq('id', row.id);
      if (error) return NextResponse.json({ error: 'failed' }, { status: 500 });
    }
  } else {
    // No open request (it failed to insert at sign-in, or predates the queue): open
    // one now, or nobody would ever see them waiting.
    const { error } = await db.from('signup_requests').insert({
      email: a.email, status: 'pending', athlete_id: athleteId, source: 'strava-login', notify_email: clean,
    });
    if (error && error.code !== '23505') return NextResponse.json({ error: 'failed' }, { status: 500 });
    requestEmail = a.email ?? '';
  }

  // The pace group they think they belong to, so the approver doesn't meet "no group".
  // Theirs to suggest only while nobody has placed them; the approver can still change it.
  let groupName: string | null = null;
  if (groupId && !a.group_id && a.approved !== true) {
    const { data: g } = await db.from('groups').select('id, name').eq('id', groupId).eq('coach_id', COACH_ID).maybeSingle();
    if (g) {
      const { error } = await db.from('athletes').update({ group_id: (g as { id: string }).id }).eq('id', athleteId);
      // Best effort inside, like the write above it.
      if (!error) await recordPackChange(db, { athleteId, fromGroupId: null, toGroupId: (g as { id: string }).id, fromDate: israelToday(), by: 'self' });
      groupName = (g as { name: string }).name;
    }
  }

  // "We got it" to the new address, at once: the wrong address shows up as a mail that
  // never came, while they are still looking at the screen that lets them fix it.
  // The change is recorded first and counted again with itself in: requests that arrive together
  // can't all pass the check above. Not recorded or not counted = the address is saved, no mail.
  const recorded = await recordOnbEvent({ step: 'notify_email_left', athleteId, device: deviceFromUa(request.headers.get('user-agent')), meta: { first, changed } });
  const counted = changed && before !== null && recorded ? await recentEmailChanges(db, athleteId) : null;
  // Approved while this was being saved: the approval's own mail is the one to get, not "we got it" after it.
  const again = await db.from('athletes').select('approved').eq('id', athleteId).maybeSingle();
  const letIn = (again.data as { approved?: boolean | null } | null)?.approved === true;
  let mailed = false;
  if (counted !== null && counted <= EMAIL_CHANGES_PER_HOUR && a.approved !== true && !again.error && again.data && !letIn) {
    const r = await notifyRegistrationReceived({ email: clean, name: a.name ?? null, athleteId, via: 'strava' }).catch(() => null);
    mailed = !!r?.ok;
  }
  if (first && a.approved !== true && !letIn) {
    await announceSignupRequest({ athleteId, email: requestEmail || a.email || clean, groupName, contactEmail: clean });
  }
  return NextResponse.json({ ok: true, saved: true, email: clean, mailed });
}
