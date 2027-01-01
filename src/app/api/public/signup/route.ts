import { errorCode } from '@/lib/errors/swallowed';
import { cleanIntake, type Intake } from '@/lib/join/intake';
import { webJoiner, withJoiner } from '@/lib/join-flow/joiner';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { notifyAdminNewSignupRequest, notifyRegistrationReceived } from '@/lib/email';
import { ONBOARDING_V2_FOR_ALL } from '@/lib/install/flag';
import { notifyStaff } from '@/lib/notifications/staff';
import { signupRequestCopy } from '@/lib/notifications/copy';
import { groupDisplayName } from '@/lib/utils';
import { hasStar, isInviteLinkAddress, isLikelyEmail, normaliseEmail, signupAlertName } from '@/lib/signup';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';
import { appMailOn } from '@/lib/onboarding/app-mail';
import { signupChannel } from '@/lib/onboarding/channel';
import { correctPendingRequest } from '@/lib/onboarding/signup-correction';
import { isClosedAccount, mailClosedAccount } from '@/lib/onboarding/known-address-mail';
import { clientIp, createRateLimiter } from '@/lib/academy/intake';
import { SHARED_ROOM, sharedRoomOn } from '@/lib/onboarding/shared-address';

// Every submission writes a row and fires the approver mail, a staff push and a mail to
// the typed address, so an unthrottled public POST is a spam cannon. Same limits and the
// same per-person + per-IP keying as academy/register (a club event shares one Wi-Fi).
const allowSubmit = createRateLimiter(5, 60_000);
const allowFromIp = createRateLimiter(40, 60_000);
import { hashStatusSecret, newStatusSecret } from '@/lib/onboarding/signup-status';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { answersWithProof, isHiddenAddress, stampSignupAppleSub, verifiedSignupAppleSub } from '@/lib/auth/apple-signup';

export const dynamic = 'force-dynamic';

/**
 * POST /api/public/signup — PUBLIC, unauthenticated. The shareable /register form.
 * Body: { email, groupId? }
 *
 * Answers { ok: true, state: 'member' | 'pending' | 'new' } so the form can say
 * plainly that an address is already registered — see the note on that below. A removed or
 * disconnected member gets 'new' without a key, and the truth by mail. Somebody with an 'invited'
 * row that was never approved is 'new' too: they get a request of their own.
 *
 * Writes a row to `signup_requests` (migration 083) and mails the approvers. Every
 * submission is recorded, including one from somebody who already has an account —
 * that one lands as status 'member' and mails nobody (migration 089). It creates
 * NOTHING else: no auth user, no athlete row, no group membership. A
 * request is not a member until somebody approves it, and approval is what
 * creates the athlete (see /api/admin/registrations/approve).
 *
 * DELIBERATELY NOT SESSION-GATED — it runs before the person has any account at
 * all. What keeps it safe is that it can only ever insert into this one table, and
 * never rewrites a row already there by its address: it proves nothing about the address it
 * is given. The one row it may correct is the caller's own waiting request, named by the key
 * they were handed for it (`request: { id, secret }`, lib/onboarding/signup-correction).
 */

/**
 * Log that an existing member submitted the public form (status 'member').
 *
 * Idempotent by email: one row per address, mirroring the pending branch, because
 * a member who opens the link twice is one fact and not two. A later submission
 * with a group picked updates it — that is the only thing they can change here.
 *
 * ⚠️ Every failure is swallowed and logged. This is bookkeeping hung off a public
 * response that is already correct: the person IS a member, they need to be told so,
 * and neither a missing migration 089 (42P01 on the index / 23514 on the status
 * CHECK, if the SQL has not been pasted in yet) nor a race on the unique index is a
 * reason to hand them a 500 instead.
 */
async function recordMemberSubmission(
  supabase: ReturnType<typeof createServerClient>,
  { email, athleteId, groupId }: { email: string; athleteId: string; groupId: string | null },
): Promise<void> {
  try {
    const { data: existing } = await supabase
      .from('signup_requests')
      .select('id')
      .eq('email', email)
      .eq('status', 'member')
      .maybeSingle();

    if (existing) {
      // Same rule as the pending branch: a public resubmission never rewrites a row.
      return;
    }

    const { error } = await supabase.from('signup_requests').insert({
      email,
      group_id: groupId,
      status: 'member',
      source: 'public-form',
      // The account they already have, so the admin row can point at a real person
      // rather than just an address. Filled here and NOT at approval — nothing is
      // being approved, and approved_at/approved_by stay null on purpose.
      athlete_id: athleteId,
    });
    // 23505 = unique_violation: two submissions raced on the partial index. The row
    // that won is the row we wanted.
    if (error && error.code !== '23505') throw error;
  } catch (err) {
    console.error('Failed to record an existing member’s signup submission:', errorCode(err));
  }
}

/** An 'invited' row nobody approved yet: whose decision it is. null = approved, or not read. */
async function invitedWaits(supabase: ReturnType<typeof createServerClient>, athleteId: string): Promise<'club' | 'academy' | null> {
  const { data, error } = await supabase.from('athletes').select('approved, is_academy').eq('id', athleteId).maybeSingle();
  if (error || !data || data.approved === true) return null;
  return data.is_academy ? 'academy' : 'club';
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { email?: string; groupId?: string; fullName?: string; phone?: string; onb?: string; intake?: unknown; personal?: unknown; channel?: unknown; appleIdentityToken?: unknown; appleNonce?: unknown; request?: unknown };
    const email = normaliseEmail(body.email || '');
    const ip = clientIp(request.headers);
    // A hall on one Wi-Fi: past the usual number the switch is asked, and only then (lib/onboarding/shared-address).
    const room = allowFromIp(ip) || (allowFromIp.within(ip, SHARED_ROOM.joins) && await sharedRoomOn());
    if (!room || !allowSubmit(`${ip}|${email}`)) {
      return NextResponse.json({ error: 'Too many attempts, try again in a minute' }, { status: 429 });
    }
    const groupId = body.groupId?.trim() || null;
    // Onboarding v2 (lib/install/flag): the form also asks a name and, optionally,
    // a phone — for the queue and the WhatsApp send, never written onto athletes
    // (the roster name is Latin-only; /join asks for that one).
    const v2 = ONBOARDING_V2_FOR_ALL || body.onb === 'v2';
    const contact = {
      ...(typeof body.fullName === 'string' && body.fullName.trim() ? { full_name: body.fullName.trim().slice(0, 80) } : {}),
      ...(typeof body.phone === 'string' && body.phone.replace(/\D/g, '').length >= 9 ? { phone: body.phone.trim().slice(0, 24) } : {}),
    };
    // The unified sign-up's answers (lib/join/intake.ts, migration 158) — best time,
    // how they came, academy interest. Stored apart so a missing column drops only them.
    // The website's new form (lib/join/signup-flow) also asks a birth date, a parent's phone under 18 and the gender: kept apart inside it.
    const personal = webJoiner(body.personal);
    if (personal && 'error' in personal) return NextResponse.json({ error: personal.error, code: personal.error }, { status: 400 });
    const answers = cleanIntake(body.intake);
    const intake = personal ? withJoiner(answers, personal) as unknown as Intake : answers;
    // Which door the request came through (migration 207): an allowlist, default 'web'.
    const channel = signupChannel(body.channel, request.headers.get('user-agent'));

    // Before the correction below too: it takes an address as well.
    if (!isLikelyEmail(email) || isInviteLinkAddress(email)) {
      return NextResponse.json({ error: 'invalid-email' }, { status: 400 });
    }

    const supabase = createServerClient();

    // Validate the group rather than trusting the body: group_id is a FK, so a
    // bad id would come back as a 500 that reads like the form is broken, and an
    // id belonging to another coach's group would silently be accepted.
    let resolvedGroupId: string | null = null;
    let groupName: string | null = null;
    if (groupId) {
      const { data: group } = await supabase
        .from('groups')
        .select('id, name')
        .eq('id', groupId)
        .eq('coach_id', COACH_ID)
        .maybeSingle();
      // The App Review demo group (only test accounts in it, migration 201) reads as no group.
      const testOnly = group?.id ? await testOnlyGroupIds(supabase) : new Set<string>();
      resolvedGroupId = group?.id && !testOnly.has(group.id) ? group.id : null;
      groupName = resolvedGroupId && group?.name ? groupDisplayName(group.name) : null;
    }

    // ── Correcting their own waiting request ─────────────────────────────────
    // Before anything that could open a second row: a key that does not fit ends here, it
    // never falls through to a new request. Nobody is alerted or mailed again.
    if (body.request !== undefined) {
      const key = (body.request && typeof body.request === 'object' ? body.request : {}) as { id?: unknown; secret?: unknown };
      const result = await correctPendingRequest(supabase as never, key, {
        email,
        // Sent as null or '' = "no pack". A pack that does not resolve keeps the one they chose.
        ...(!('groupId' in body) || (groupId && !resolvedGroupId) ? {} : { group_id: resolvedGroupId }),
        ...contact,
        ...(typeof body.phone === 'string' && !body.phone.trim() ? { phone: null } : {}),
        ...(intake ? { intake: intake as unknown as Record<string, unknown> } : {}),
      });
      if (result === 'updated') return NextResponse.json({ ok: true, state: 'pending', updated: true });
      if (result === 'member') return NextResponse.json({ ok: true, state: 'member', updated: false });
      if (result === 'invalid-email') return NextResponse.json({ error: 'invalid-email', code: 'invalid-email' }, { status: 400 });
      if (result === 'not-found') return NextResponse.json({ error: 'not-found' }, { status: 404 });
      if (result === 'too-many') {
        return NextResponse.json({ error: 'too-many-corrections', message: 'תיקנת את הבקשה כמה פעמים בשעה האחרונה. אפשר לנסות שוב בעוד שעה.' }, { status: 429 });
      }
      if (result === 'proof-needed') return NextResponse.json({ error: 'proof-needed', code: 'proof-needed' }, { status: 409 });
      return NextResponse.json({ error: result === 'decided' ? 'already-decided' : 'email-in-queue' }, { status: 409 });
    }

    // ── The three outcomes, and they are now told apart ──────────────────────
    //
    // This used to answer an identical { ok: true } to all three, so that the
    // endpoint could not be used as a membership check for an arbitrary address.
    // Ofer asked for the opposite twice ("אני רוצה לראות כשאני נרשם עם מייל קיים
    // — שיהיה ממש רשום שהוא כבר נרשם"): people who resubmit cannot tell whether
    // the first attempt worked, and a silent confirmation is what makes them do it.
    //
    // THE TRADE-OFF, stated because it is not visible from the call site: anyone
    // can now type an address here and learn whether it belongs to the club. That
    // was the property being protected. Accepted deliberately — one coach, ~20
    // athletes, and a link that only circulates inside the club — but it is the
    // reason to think twice before this route grows any more fields.
    //
    // `state` is advisory for the copy only. It never changes what gets written.

    // 1. Already in the queue. Update the chosen group (they may have come back to
    //    correct it) and do not mail the approvers a second time.
    //
    //    ⚠️ CHECKED BEFORE THE ATHLETE LOOKUP, and the order is the point. The
    //    pre-launch backfill (migration 090) puts every existing member in this
    //    queue as pending, so from launch week onwards a club member submitting this
    //    form matches BOTH branches. "ההרשמה שלך ממתינה לאישור" is the true and
    //    useful answer for them; "יש לך כבר חשבון, אין צורך להירשם שוב" would be
    //    literally true and actively misleading, because there IS something waiting
    //    to happen to them — the approval that mails their onboarding link.
    const { data: pending } = await supabase
      .from('signup_requests')
      .select('id')
      .eq('email', email)
      .eq('status', 'pending')
      .maybeSingle();
    if (pending) {
      // Nothing is written. This route is public and proves nothing about the address,
      // so an update here let anybody rewrite another person's pending request (group,
      // name, phone, intake) by typing their email. The person who sent it corrects it with
      // their key (above); anybody else goes through the coach (/dashboard/registrations).
      return NextResponse.json({ ok: true, state: 'pending' });
    }

    // 2. Already a member, and NOT in the queue. Nothing to approve — but it is
    //    still recorded, as status 'member' (migration 089).
    //
    //    This case used to write nothing at all, on the reasoning that there is
    //    nothing to queue. True of the queue, false of the record: the person was
    //    told their address is already registered and then vanished from the admin
    //    screen entirely, so the coach could not see that they had responded to the
    //    link. Ofer hit it with his own friends. NOT written as 'approved' — nobody
    //    approved anything and no athlete row was created here, so approved_by
    //    stays empty and the audit trail keeps meaning what it says.
    //
    // Matched on email ALONE, deliberately not also on coach_id. This check had
    // `.eq('coach_id', COACH_ID)` and it let real members through: 4 of the 26
    // athlete rows carry a different coach_id (legacy/seed rows), so those people
    // could re-register from the public form and land in the queue as if they were
    // strangers. `athletes.email` is UNIQUE across the whole table, so the address
    // is the identity here and a coach filter can only ever make the check miss.
    const { data: existingAthlete } = await supabase
      .from('athletes')
      .select('id, name, status')
      .eq('email', email)
      .maybeSingle();
    // A row that was opened for them and never approved ('invited') is not an account: no code is ever mailed to it, so
    // "you already have an account, sign in" was a way in that led nowhere. They ask like anybody else, below, and the
    // approval finds their row by its address. The academy decides on its own applicants: they are told they wait, and
    // nothing is written. Not read = the answer it always was.
    const waits = existingAthlete?.status === 'invited' ? await invitedWaits(supabase, existingAthlete.id) : null;
    if (waits === 'academy') return NextResponse.json({ ok: true, state: 'pending' });
    if (existingAthlete && !waits) {
      await recordMemberSubmission(supabase, {
        email,
        athleteId: existingAthlete.id,
        groupId: resolvedGroupId,
      });
      // A removed or disconnected member is not told "you already have an account" (Ofer, question
      // 96, sign-up task 9): the form ends as a new one and the owner is mailed, nobody else. Nothing
      // is opened, and there is no `request` key, so no screen waits for an approval.
      //  - Only when the mail was accepted, so it is awaited: without it "we will update you" would
      //    be a dead end. 'member' then stays, its button leads to the email code, and asking for
      //    one mails the owner the same (api/auth/email-code, with its own limit).
      //  - Not after Sign in with Apple: 'member' opens the app's page with that way in, while
      //    'new' leaves the form and a line that a request was sent.
      if (isClosedAccount(existingAthlete.status) && !body.appleIdentityToken
        && await mailClosedAccount(supabase as never, email, existingAthlete)) {
        return NextResponse.json({ ok: true, state: 'new' });
      }
      return NextResponse.json({ ok: true, state: 'member' });
    }

    // Staff moved their request to the U21 track: it waits there, and a second one here could be let into the app.
    const { data: moved } = await supabase.from('signup_requests').select('id').eq('email', email).eq('status', 'moved').maybeSingle();
    if (moved) return NextResponse.json({ ok: true, state: 'pending' });

    // 3. New request. Only here: a member, or a request, that already has such an address got its answer above.
    if (hasStar(email)) return NextResponse.json({ error: 'invalid-email', code: 'invalid-email' }, { status: 400 });
    const row = { email, group_id: resolvedGroupId, status: 'pending', source: 'public-form' };
    const hidden = !waits && !!body.appleIdentityToken && isHiddenAddress(email);
    const hiddenApple = hidden ? await verifiedSignupAppleSub(body) : null;
    // Hide My Email: what Apple said is saved in the same step as the request, or there is no request yet and they send it again.
    // The app reads a 503 here as "nothing was done" and says that the sign-up failed and to try again.
    const tryAgain = () => NextResponse.json({ error: 'try-again', code: 'try-again' }, { status: 503 });
    // Not read, or not accepted: without it nobody could come in with this address after the approval.
    if (hiddenApple === 'unread' || (hidden && !hiddenApple)) return tryAgain();
    const proof = hiddenApple?.provenEmail === email ? answersWithProof(intake, email) : null;
    if (proof === undefined) return tryAgain();
    const apart = hiddenApple ? { apple_sub: hiddenApple.sub, intake: proof ?? intake } : null;
    let { error: insertError } = await supabase.from('signup_requests').insert({ ...row, ...contact, ...(intake ? { intake } : {}), ...apart, channel });
    if (apart && insertError && insertError.code !== '23505') {
      console.error('[signup] a request from a hidden address was not saved:', insertError.code);
      return tryAgain();
    }
    // Migration 207 (channel) not pasted yet: the same insert without it, so the request is never lost to it.
    if (insertError && (insertError.code === 'PGRST204' || insertError.code === '42703')) {
      ({ error: insertError } = await supabase.from('signup_requests').insert({ ...row, ...contact, ...(intake ? { intake } : {}) }));
    }
    // Migration 158 (intake) not pasted yet: keep the request and the contact, drop the answers.
    if (insertError && intake && (insertError.code === 'PGRST204' || insertError.code === '42703')) {
      ({ error: insertError } = await supabase.from('signup_requests').insert({ ...row, ...contact }));
    }
    // Migration 131 (full_name, phone) not pasted yet: keep the request, drop the extras.
    if (insertError && Object.keys(contact).length && (insertError.code === 'PGRST204' || insertError.code === '42703')) {
      ({ error: insertError } = await supabase.from('signup_requests').insert(row));
    }

    // 23505 = unique_violation: two submissions raced on the partial unique index
    // over pending emails. Both are the same person pressing twice; the row that
    // won is the one we wanted, so this is a success, not a collision to report.
    if (insertError && insertError.code !== '23505') throw insertError;
    // The funnel's first server-side step (lib/onboarding/events). Never allowed to fail the request.
    let created: { id?: string; created_at?: string } | null = null;
    try {
      ({ data: created } = await supabase.from('signup_requests').select('id, created_at').eq('email', email).eq('status', 'pending').order('created_at', { ascending: false }).limit(1).maybeSingle());
      await recordOnbEvent({ step: 'register_submitted', signupRequestId: created?.id ?? null, device: deviceFromUa(request.headers.get('user-agent')), channel });
    } catch { /* recording is best-effort */ }

    // Gap 2 (migration 189): the applicant's key to their OWN request's status, handed
    // out exactly once — only to the submission that CREATED the row. A resubmission
    // ('pending' above) gets none, so typing somebody's address never yields theirs.
    // Missing column → no secret; the app then says "we'll email you" and doesn't poll.
    const secret = newStatusSecret();
    let statusKey: { id: string; secret: string; createdAt: string | null } | null = null;
    if (!insertError && created?.id) {
      try {
        const { data: stamped, error: stampError } = await supabase
          .from('signup_requests')
          .update({ status_secret_hash: hashStatusSecret(secret) })
          .eq('id', created.id)
          .is('status_secret_hash', null)
          .select('id');
        if (!stampError && stamped && stamped.length > 0) statusKey = { id: created.id, secret, createdAt: created.created_at ?? null };
      } catch { /* pre-189: no status polling, the approval mail still goes */ }
    }

    // The Apple attempt that sent them here (iOS AppleJoinHint): store ONLY a sub we
    // verified ourselves, and only on the row this submission created, so approval can
    // link it (lib/auth/apple-signup). Never returned by any route. Bad/missing token or
    // pre-migration-422 → nothing stored, the signup is exactly as before.
    // Not for somebody whose row was here before: the form proves no address, and an Apple ID on that row would open it.
    if (!insertError && created?.id && body.appleIdentityToken && !waits && !hidden) {
      const apple = await verifiedSignupAppleSub(body);
      // The address they sent is the one Apple proved, Hide My Email too: as good as a code typed for it.
      if (apple && apple !== 'unread') await stampSignupAppleSub(supabase, created.id, apple.sub, hashStatusSecret(secret), apple.provenEmail === email ? answersWithProof(intake, email) : undefined);
    }

    if (!insertError) {
      // This form asks for an address and a group and nothing else, so the local
      // part is all there is to go on — "Dana Levi" out of dana.levi92@gmail.com.
      // Both channels below used to be handed the raw address as the name, which
      // is the same complaint the Strava alert drew: an approver reading a lock
      // screen wants to know who, and an address makes them work it out.
      const who = contact.full_name || signupAlertName({ email });

      // The approvers cannot act on what they do not know arrived. Isolated: a
      // Resend outage must not fail a registration that is already committed.
      try {
        await notifyAdminNewSignupRequest({ email, name: who, groupName, signupRequestId: created?.id ?? null, phone: contact.phone ?? null, intake: answers });
      } catch (mailErr) {
        console.error('Failed to notify approvers of a new signup request:', errorCode(mailErr));
      }
      // …and a push, because the email was the ONLY channel: an approver who
      // doesn't live in their inbox learned about a person waiting at the door
      // whenever they next happened to open the registrations tab. Carries the
      // pending total so a burst reads as one queue rather than N pings.
      // The request is saved: a notice that fails is logged, and the answer below stays the same, key included. The row waits
      // in the entry queue all the same, and the reminder of everybody who waits (lib/onboarding/pending-reminder) names it.
      try {
        const { count } = await supabase
          .from('signup_requests')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'pending');
        const told = await notifyStaff({
          kind: 'signup_request',
          approversOnly: true,
          // The entry queue — the one destination for "somebody is waiting", shared
          // with the admin email and the home alert card. `request=<id>` (this row)
          // lets the iOS app focus the applicant; without an id the url is unchanged.
          url: created?.id
            ? `/dashboard/entry-queue?at=mine&request=${encodeURIComponent(created.id)}`
            : '/dashboard/entry-queue?at=mine',
          // Per-email tag: two different people waiting are two different facts,
          // but the same person pressing submit twice must not stack.
          tag: `signup-request-${email}`,
          category: 'management',
          copy: (locale) => signupRequestCopy(locale, { name: who, pending: count ?? 1 }),
        });
        if (told?.failed) console.error('A new signup request is saved, but its push may not have reached every approver');
      } catch (pushErr) {
        console.error('Failed to push a new signup request to the approvers:', errorCode(pushErr));
      }
    }

    // The applicant's own "we got it" mail: from the app in its own words, behind `signup_received_mail_app`; from the web, v2 only,
    // the journey and what comes next. Only the submission that created the row sends one: a resend ends above, a race has insertError.
    if (!insertError && channel === 'app_ios' && await appMailOn('signup_received_mail_app', supabase as never)) {
      try {
        await notifyRegistrationReceived({ email, name: contact.full_name ?? null, signupRequestId: created?.id ?? null, groupName, phone: contact.phone ?? null, via: 'app' });
      } catch (mailErr) {
        console.error('Failed to send the registration-received mail:', errorCode(mailErr));
      }
    } else if (!insertError && v2) {
      try {
        await notifyRegistrationReceived({ email, name: contact.full_name ?? null, signupRequestId: created?.id ?? null, groupName, phone: contact.phone ?? null });
      } catch (mailErr) {
        console.error('Failed to send the registration-received mail:', errorCode(mailErr));
      }
    }

    return NextResponse.json({ ok: true, state: 'new', ...(statusKey ? { request: statusKey } : {}) });
  } catch (err) {
    console.error('Failed to record signup request:', errorCode(err));
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
