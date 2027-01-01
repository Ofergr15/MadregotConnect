import type { SupabaseClient } from '@supabase/supabase-js';
import { NextResponse, after } from 'next/server';
import { randomBytes } from 'crypto';
import { hasStar, STAR_HE } from '@/lib/signup';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { notifyAdminNewAcademyRegistration, notifyAcademyFormReceived } from '@/lib/email';
import { isTestAccount } from '@/lib/athletes/test-accounts';
import { TimeoutError, withTimeout } from '@/lib/with-timeout';
import { formNameProblem, normalizeDisplayName } from '@/lib/names/latin';
import { clientIp, createRateLimiter, isBotSubmit, isInviteFresh, looksLikeToken, phoneProblem } from '@/lib/academy/intake';
import { ADDRESS_NOTICE, invitePrefill, recordFormCandidate } from '@/lib/academy/intake-server';
import { academyManagerIds, notifyStaff } from '@/lib/notifications/staff';
import { academyApplicantCopy } from '@/lib/notifications/copy';
import { likelyClubMember } from '@/lib/academy/link-server';
import { mayRegister } from '@/lib/academy/registration';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { inviteTokenSpent, isPrivilegedEmail, privilegedEmailResponse } from '@/lib/auth/invite-token';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { NOT_APPROVED, NOT_REMOVED, wroteNothing } from '@/lib/auth/account-inactive';
import { isImportedIntake, mergeIntake } from '@/lib/academy/sheet-import';
import { acceptImported } from '@/lib/academy/sheet-import-server';
import { importProfileColumns } from '@/lib/academy/import-form';
import { addressKept, keepAskedAddress } from '@/lib/academy/asked-address';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** Mails and pushes go once the answer is out. Outside a request (a script, a test) they are waited for. */
async function afterAnswer(job: () => Promise<unknown>): Promise<void> {
  const run = async () => { await alone('notices', job); };
  try { after(run); } catch { await run(); }
}

/** Longer than a send's own limit with its retries (lib/http/timeout, lib/http/retry), so this ends only what really hangs. */
const NOTICE_MS = 45_000;
const LOOKUP_MS = 10_000;

/** One that fails is logged, and the others still go. null = it failed, or it did not end in `ms`: then it is not known whether
 *  it went, so it is neither sent again nor called not sent. */
async function alone<T>(what: string, job: () => Promise<T>, ms?: number): Promise<T | null> {
  try { return await (ms ? withTimeout(job(), ms, what) : job()); } catch (err) {
    if (err instanceof TimeoutError) console.error(`Academy register: ${what}: no answer in ${ms} ms, not known whether it went`);
    else console.error(`Academy register: ${what} failed:`, errorCode(err));
    return null;
  }
}


// Every submit mails the admin and the typed address, so a script hammering this
// public endpoint is a spam cannon. Five a minute from one address is more than a
// person correcting a typo ever needs. Best effort per instance: see intake.ts.
//
// Keyed on the address AND the email (launch N32): a club event shares one Wi-Fi, and the
// sixth applicant there got "Too many attempts". Five a minute per person stands; one
// address as a whole is capped much higher, which still stops a script.
const allowSubmit = createRateLimiter(5, 60_000);
const allowFromIp = createRateLimiter(40, 60_000);

/**
 * A second submit of the same card inside this window (a double tap, a browser retry, a
 * "did it go?" re-send) saves the details but mails nobody again: the trainee already has
 * the "קיבלנו" mail and staff already have the heads-up. 2026-11-18, אופיר חיון: two of each.
 */
export const FORM_RESEND_WINDOW_MS = 10 * 60_000;

/** Did this card's "received" mail already go out inside the window? Best effort: a failed read sends. */
async function receivedRecently(supabase: SupabaseClient, candidateId: string, now = Date.now()): Promise<boolean> {
  try {
    const since = new Date(now - FORM_RESEND_WINDOW_MS).toISOString();
    const { data, error } = await supabase
      .from('email_log').select('id')
      .eq('candidate_id', candidateId).eq('template', 'academy_form_received')
      .gte('created_at', since).limit(1);
    return !error && Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

/**
 * Claim this card's "received" mails + staff push, atomically: a conditional UPDATE that only
 * one request can win. Postgres takes the row lock for the UPDATE; a second, concurrent UPDATE
 * of the same row waits for the first to commit, then re-checks its WHERE against the new row
 * version (READ COMMITTED re-evaluation), finds form_mail_claimed_at already inside the window,
 * and updates — and returns — nothing. So exactly one caller gets a row back and sends.
 *
 * Needs migration 178 (form_mail_claimed_at, NOT applied yet). Until then, and on any other
 * failed write, it falls back to the email_log read above (best effort: a failed read sends).
 */
export async function claimFormMail(supabase: SupabaseClient, candidateId: string, now = Date.now()): Promise<boolean> {
  try {
    const since = new Date(now - FORM_RESEND_WINDOW_MS).toISOString();
    const claim = () => supabase
      .from('academy_candidates')
      .update({ form_mail_claimed_at: new Date(now).toISOString() })
      .eq('id', candidateId);
    // Two plain conditions, one after the other, and not one `.or()`: that is run again on the row handed back, which is claimed by then, so the winner got nothing back.
    let { data, error } = await claim().is('form_mail_claimed_at', null).select('id');
    if (!error && !data?.length) ({ data, error } = await claim().lt('form_mail_claimed_at', since).select('id'));
    if (!error && Array.isArray(data)) return data.length > 0;
    if (error && !isMissingColumn(error)) console.error('Academy register: mail claim failed:', errorCode(error));
  } catch (err) {
    console.error('Academy register: mail claim threw:', errorCode(err));
  }
  return !(await receivedRecently(supabase, candidateId, now));
}

/**
 * Staff are told once per card that the form came with another address than the card's, also inside
 * the ten minutes above. The unique (candidate_id, stage) lets one request win; readers of the steps
 * pass over a stage they do not know.
 */
async function claimAddressNotice(supabase: SupabaseClient, candidateId: string): Promise<boolean> {
  const { error } = await supabase.from('academy_candidate_events').insert({ candidate_id: candidateId, stage: ADDRESS_NOTICE, recorded_by: 'academy-form' });
  if (error && error.code !== '23505') console.error('Academy register: address notice not claimed:', errorCode(error));
  return !error;
}

/**
 * GET /api/academy/register?i={invite token} — the prefill for a personal link.
 * Name, email and phone of that one card, or `{ prefill: null }` for anything else
 * (unknown, stale, malformed): the form then simply opens empty.
 */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('i');
  try {
    const prefill = await invitePrefill(createServerClient() as unknown as SupabaseClient, token);
    return NextResponse.json({ prefill });
  } catch {
    return NextResponse.json({ prefill: null });
  }
}

/**
 * POST /api/academy/register — public academy sign-up.
 * Body: { name, email, phone?, intake?, inviteToken?, src?, website? }
 * `phone` is optional; a non-blank one that is not a phone number is a 400 `bad-phone`.
 * Creates an unapproved academy applicant, puts them on the funnel board with the
 * form step done (see recordFormCandidate), emails the coach to review and the
 * applicant to say it arrived. Staff accept from the funnel card, which mails a
 * link to /join/{token}.
 *
 * `website` is the honeypot (intake.ts): filled means a bot, answered like a success.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const ip = clientIp(request.headers);
    const who = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!allowFromIp(ip) || !allowSubmit(`${ip}|${who}`)) {
      return NextResponse.json({ error: 'Too many attempts, try again in a minute' }, { status: 429 });
    }

    // The manager's switch (lib/academy/registration.ts). A coach's personal
    // invitation (the token from the funnel) gets through a closed door.
    if (!(await mayRegister(createServerClient(), body?.inviteToken))) {
      return NextResponse.json(
        { error: 'Academy registration is currently closed.', message: 'ההרשמה לאקדמיה סגורה כרגע.' },
        { status: 403 }
      );
    }
    if (isBotSubmit(body)) return NextResponse.json({ success: true });
    const { name, email, phone, intake, inviteToken, src } = body || {};
    if (!name?.trim() || !email?.trim()) {
      return NextResponse.json({ error: 'Name and email are required' }, { status: 400 });
    }
    // Hebrew or English (formNameProblem): the Strava connection at /join puts the
    // Latin name on the roster later. Only a name with no letters at all is refused.
    if (formNameProblem(name)) {
      return NextResponse.json({ error: 'Please write your name', code: 'no-letters' }, { status: 400 });
    }
    // Optional (Q-174, App Store 5.1.1(v)): missing or blank is stored as null; anything sent
    // must read as a phone number (phoneProblem). The form says it in its own words.
    if (phoneProblem(phone)) {
      return NextResponse.json({ error: 'Invalid phone number', code: 'bad-phone' }, { status: 400 });
    }
    const fullName = normalizeDisplayName(name);

    const supabase = createServerClient();
    const normEmail = email.toLowerCase().trim();

    // The row this form is FOR: a personal link's card names it (2026-10-19 — a trainee who
    // corrected the pre-filled email used to get a second pending account), else the row with
    // this email (re-registration), else none and one is inserted.
    const ATHLETE_COLS = 'id, email, status, approved, invite_token, onboarding_status, academy_intake';
    type Existing = { id: string; email?: string | null; status?: string | null; approved?: boolean | null; invite_token?: string | null; onboarding_status?: string | null; academy_intake?: unknown };
    let existing: Existing | null = null;
    // A card the academy's file opened (sheet-import): its form writes the profile columns too,
    // and its confirmation is the approval (acceptImported below).
    let imported = false;
    // Their row was named by the card's own link, not by the address typed here.
    let byCard = false;
    // The card that link names. A link past its 30 days names one only with an address already on it.
    let linkCardId: string | null = null;
    // That card's own address: null = it has none, undefined = not known.
    let linkEmail: string | null | undefined;
    if (looksLikeToken(inviteToken)) {
      let { data: card, error: cardError }: { data: unknown; error: { code?: string; message?: string } | null } = await supabase.from('academy_candidates').select('id, email, invited_at, athlete_id, source, intake').eq('invite_token', inviteToken).maybeSingle();
      // Before migration 128 (no intake column): the card still names the row.
      if (cardError && isMissingColumn(cardError)) {
        ({ data: card, error: cardError } = await supabase.from('academy_candidates').select('id, email, invited_at, athlete_id, source').eq('invite_token', inviteToken).maybeSingle());
      }
      // Not read is not "no such card", nor "nobody yet" below: the form would open a second account.
      if (cardError && !isMissingTable(cardError)) throw cardError;
      const c = card as { id?: string; email?: string | null; invited_at?: string | null; athlete_id?: string | null; source?: string | null; intake?: unknown } | null;
      let own: Existing | null = null;
      if (c?.athlete_id) {
        const { data, error } = await supabase.from('athletes').select(ATHLETE_COLS).eq('coach_id', COACH_ID).eq('id', c.athlete_id).maybeSingle();
        if (error && !isMissingColumn(error)) throw error;
        own = (data as Existing | null) ?? null;
      }
      const known = [own?.email, c?.email].some((e) => (e || '').toLowerCase().trim() === normEmail);
      if (c && (known || isInviteFresh(c.invited_at))) {
        imported = c.source === 'existing' && isImportedIntake(c.intake);
        linkCardId = c.id ?? null;
        linkEmail = typeof c.email === 'string' ? c.email.toLowerCase().trim() || null : c.email;
        if (own) { existing = own; byCard = true; }
      }
    }
    if (!existing) {
      const { data, error } = await supabase
        .from('athletes')
        .select(ATHLETE_COLS)
        .eq('coach_id', COACH_ID)
        .eq('email', normEmail)
        .maybeSingle();
      if (error && !isMissingColumn(error)) throw error;
      existing = (data as Existing | null) ?? null;
    }
    // Same block as the join link's (api/athletes/connect): an address that carries staff powers is
    // never put on a row, or on a new one, from a public form. Its own holder's row is unaffected.
    if (isPrivilegedEmail(normEmail) && normEmail !== (existing?.email || '').toLowerCase().trim()) return privilegedEmailResponse();
    if (hasStar(normEmail) && normEmail !== (existing?.email || '').toLowerCase().trim()) {
      return NextResponse.json({ error: 'invalid-email', code: 'invalid-email', message: STAR_HE }, { status: 400 });
    }

    // Somebody staff removed applies again: the form reaches staff like any new application, and
    // nothing here lets them in — not the import's auto-accept, not an accept from before. Their
    // row is not written at all: a row put back to 'invited' would read as an ordinary applicant on
    // the next submit, and the auto-accept would then let them in. Staff restore them, then accept from the card.
    let returning = existing?.status === 'removed';

    // Only a row that is ITSELF a pending academy application may be rewritten from here.
    // This endpoint is public and unauthenticated, and the row below sets approved:false,
    // role 'academy_user' and status 'invited' — applied to anybody else's row it logged a
    // club member out to the waiting room and stripped a coach's staff role (`role` is what
    // requireStaff reads), for whoever typed that member's address into the form. An existing
    // member who really wants the academy is a real case, and it is the coach's to act on:
    // the row stays exactly as it is, the coach gets the same email marked as an existing
    // member, and the card is linked from the funnel and accept is what flags them. The answer is the same
    // success either way, so the form cannot be used to learn whose address is on the roster.
    const phoneValue = typeof phone === 'string' ? phone.trim() || null : null;
    const intakeObj = intake && typeof intake === 'object' ? (intake as Record<string, unknown>) : null;
    // An imported card is let in by its own confirmation — unless the accept refused (no coach
    // chosen in the file, say). The answer says which, so the screen never promises an install
    // mail that did not go out (sign-up E2E, 2026-10-28).
    let letIn = false;
    // And whether that mail went. Said only beside `letIn: true`, so only to the holder of the card's link: the answer to a
    // typed address alone stays the same for everybody.
    let mailed = false;
    const importedAnswer = () => (imported ? { letIn, ...(letIn ? { mailed } : {}) } : {});
    // The card was accepted before this submit: they are in, so "קיבלנו, the install link is
    // coming" would mislead. The details are saved; nobody is mailed; the page says so to the
    // holder of the card's own link. A typed address alone: one answer for every address.
    let alreadyIn = false;
    // They are in, and the form came with another address than their account's: it stays, and the page says so. Said only to
    // the holder of the card's link, and never whether anybody else has the address: that is not looked up.
    const keptAddress = async (row: Existing) => {
      if (!byCard || !linkCardId || !addressKept(normEmail, row.email, linkEmail)) return {};
      const cardId = linkCardId;
      await alone('asked address', () => keepAskedAddress(supabase as unknown as SupabaseClient, cardId, normEmail, linkEmail));
      return { addressKept: true };
    };
    const afterSave = async (athleteId: string | null, existingMember: boolean, readLikelyMember?: () => Promise<string | null>) => {
      const candidateId = await recordFormCandidate(supabase as unknown as SupabaseClient, {
        name: fullName, email: normEmail, phone: phoneValue, inviteToken, src, athleteId, intake: intakeObj, onlyCard: byCard ? linkCardId : null,
      });
      // An existing trainee's details form (their card was opened as 'existing'): the manager
      // must read it as that, not as a new applicant (Ofer, 2026-10-19).
      let existingTrainee = false;
      if (candidateId) {
        const { data: card } = await supabase.from('academy_candidates').select('source, accepted_at').eq('id', candidateId).maybeSingle();
        const c = card as { source?: string | null; accepted_at?: string | null } | null;
        existingTrainee = c?.source === 'existing' && !returning;
        // Accepted already (by staff, or by this form's own earlier confirmation): save only.
        // A form opened without its ?i= (from the move-in mail, say) is not `imported` here,
        // so this is checked for every card — that is the path the 11-18 duplicates took.
        if (c?.accepted_at && !returning) {
          if (byCard && candidateId === linkCardId) { alreadyIn = true; if (imported) letIn = true; }
          return;
        }
      }
      // Chosen by staff from the academy's file: confirming the details lets them in — the
      // install mail and the coach's heads-up go from the accept; no "waiting for approval".
      // Only on the card the link names: an old link is not followed to its card (recordFormCandidate), and the form may be on another.
      // And only with the card's own address, not the row's (an earlier send may have changed that): another one is for staff to decide.
      if (imported && candidateId && candidateId === linkCardId && !returning && (linkEmail === null || linkEmail === normEmail)) {
        const r: Awaited<ReturnType<typeof acceptImported>> = await acceptImported(supabase, candidateId).catch((err: unknown) => {
          console.error('Academy register: import accept failed:', errorCode(err));
          return { accepted: false };
        });
        if (r.accepted || r.reason === 'already') {
          letIn = true;
          // The screen shows the address typed here, so a mail to another one is not spoken of.
          mailed = r.mailed === true && (r.to ?? '').trim().toLowerCase() === normEmail;
          return;
        }
      }
      const cardEmail = candidateId && candidateId === linkCardId && linkEmail && linkEmail !== normEmail ? linkEmail : null;
      await afterAnswer(async () => {
        const first = !candidateId || await claimFormMail(supabase as unknown as SupabaseClient, candidateId);
        const tellAddress = !!cardEmail && !!candidateId && !!(await alone('address notice', () => claimAddressNotice(supabase as unknown as SupabaseClient, candidateId)));
        if (!first && !tellAddress) return;
        // Side by side, each with its own limit: one that hangs holds up none of the others.
        const lookup = alone('member lookup', async () => (await readLikelyMember?.()) ?? null, LOOKUP_MS);
        await Promise.all([
          // A QA test account (migration 201) gets its own receipt below but emails no admin.
          alone('staff mail', async () => {
            const likelyMember = await lookup;
            if (!(await isTestAccount(supabase, athleteId))) await notifyAdminNewAcademyRegistration({
              name: fullName, email: normEmail, phone, existingMember, candidateId,
              intake: intakeObj, likelyMember, existingTrainee, removedBefore: returning,
              ...(cardEmail ? { cardEmail } : {}),
            });
          }, NOTICE_MS),
          first && alone('receipt mail', async () => notifyAcademyFormReceived({ email: normEmail, name: fullName, candidateId, athleteId, existingTrainee, phone, focus: intakeObj?.focus }), NOTICE_MS),
          // The push is the way into the app: on an iPhone the email's button can only
          // open Safari, but a tapped notification opens the installed app on the card.
          first && alone('staff push', async () => {
            const likelyMember = await lookup;
            return notifyStaff({
              kind: 'academy_applicant',
              url: `/dashboard/academy?tab=funnel${candidateId ? `&candidate=${encodeURIComponent(candidateId)}` : ''}`,
              tag: `academy-applicant-${normEmail}`,
              category: 'management',
              actorAthleteId: athleteId,
              extraRecipientIds: await academyManagerIds(),
              copy: (locale) => academyApplicantCopy(locale, { name: fullName, intake: intakeObj, likelyMember, existingTrainee, removedBefore: returning }),
            });
          }, NOTICE_MS),
        ]);
      });
    };

    // The row stays as it is; the coach hears about the form. An academy applicant's own row is
    // still linked to the card, so one that staff removed can be accepted from it once restored.
    const leaveRowAlone = async (row: Existing) => {
      await afterSave(returning && row.onboarding_status === 'academy_pending' ? row.id : null, true);
      return NextResponse.json({ success: true, ...importedAnswer(), ...(alreadyIn ? { alreadyIn, ...(await keptAddress(row)) } : {}) });
    };
    // The same for an academy member who has already signed in (lib/auth/invite-token), whose row
    // keeps 'academy_pending': neither the card's link nor their typed address may rewrite the
    // email, name or phone of a live account. What they sent is kept on the card.
    const notPending = !!existing && existing.onboarding_status !== 'academy_pending';
    if (existing && (notPending || returning || await inviteTokenSpent(supabase as unknown as SupabaseClient, existing.id))) {
      return leaveRowAlone(existing);
    }

    // Accepted already (approved), not yet signed in: the form is sent again — from the
    // email's link, a reminder, a second tab. Idempotent: the details refresh, nothing else.
    // It used to reset the row to approved:false / invited, undoing the manager's accept.
    const refreshAccepted = async (row: Existing) => {
      const details: Record<string, unknown> = { name: fullName, phone: phoneValue };
      if (intakeObj) details.academy_intake = mergeIntake(row.academy_intake, intakeObj);
      if (imported) Object.assign(details, importProfileColumns(intakeObj));
      const { error: detailsError } = await supabase.from('athletes').update(details).eq('id', row.id).or(NOT_REMOVED);
      if (detailsError) console.error('Academy register: details refresh failed:', errorCode(detailsError));
      if (byCard && linkCardId) {
        const { data: own, error: ownError } = await supabase.from('academy_candidates').select('accepted_at').eq('id', linkCardId).maybeSingle();
        if (ownError) console.error('Academy register: card not read:', errorCode(ownError));
        if ((own as { accepted_at?: string | null } | null)?.accepted_at) { alreadyIn = true; if (imported) letIn = true; }
      }
      return NextResponse.json({ success: true, ...importedAnswer(), ...(alreadyIn ? { alreadyIn } : {}), ...(await keptAddress(row)) });
    };
    if (existing?.approved) return refreshAccepted(existing);
    // The waiting row changed since it was read, and nothing was written: let in meanwhile, or removed.
    const changedSince = async (row: Existing) => {
      const { data: now, error: nowError } = await supabase.from('athletes').select(ATHLETE_COLS).eq('id', row.id).maybeSingle();
      if (nowError) throw nowError;
      const seen = now as Existing | null;
      if (seen?.approved && seen.status !== 'removed') return refreshAccepted(seen);
      returning = true;
      return leaveRowAlone(row);
    };

    // A waiting row that gives staff rights keeps its address: a code to another one would open it.
    if (existing && normEmail !== (existing.email || '').toLowerCase().trim() && await rowGivesMore(supabase as unknown as SupabaseClient, existing.id, null)) return privilegedEmailResponse();

    const token = existing?.invite_token || randomBytes(16).toString('hex');

    const row: Record<string, unknown> = {
      coach_id: COACH_ID,
      name: fullName,
      email: normEmail,
      phone: phone?.trim() || null,
      status: 'invited',
      is_academy: true,
      role: 'academy_user',
      approved: false,
      onboarding_status: 'academy_pending',
      invite_token: token,
      // Merged: what the academy's file put on the row (sheet_results) is the coach's, not the form's.
      academy_intake: intakeObj ? mergeIntake(existing?.academy_intake, intakeObj) : null,
      ...(imported ? importProfileColumns(intakeObj) : {}),
    };

    let error;
    let athleteId: string | null = existing?.id ?? null;
    if (existing) {
      let written: unknown;
      ({ data: written, error } = await supabase.from('athletes').update(row).eq('id', existing.id).or(NOT_REMOVED).or(NOT_APPROVED).select('id, status, approved'));
      if (!error && wroteNothing(written)) return changedSince(existing);
    } else {
      let inserted;
      ({ data: inserted, error } = await supabase.from('athletes').insert(row).select('id').single());
      if (inserted) athleteId = inserted.id;
    }
    // Only a column that isn't there yet (unmigrated) is a reason to try again with the minimal set, as in public/signup.
    // Any other error ends here: the form says it was not sent, and what was typed stays in it.
    if (error && !isMissingColumn(error)) throw error;
    if (error) {
      const minimal = { coach_id: COACH_ID, name: fullName, email: normEmail, status: 'invited', invite_token: token };
      if (existing) {
        let written: unknown;
        ({ data: written, error } = await supabase.from('athletes').update(minimal).eq('id', existing.id).or(NOT_REMOVED).or(NOT_APPROVED).select('id, status, approved'));
        if (!error && wroteNothing(written)) return changedSince(existing);
      } else {
        let inserted;
        ({ data: inserted, error } = await supabase.from('athletes').insert(minimal).select('id').single());
        if (inserted) athleteId = inserted.id;
      }
      if (error) throw error;
    }

    await afterSave(athleteId, false, () => likelyClubMember(supabase as unknown as SupabaseClient, { name: fullName, email: normEmail, phone: phoneValue, athleteId }));

    return NextResponse.json({ success: true, ...importedAnswer(), ...(alreadyIn ? { alreadyIn } : {}) });
  } catch (error: any) {
    console.error('Academy register error:', errorCode(error));
    // Public route, and the form shows `error` to the applicant: the database's own
    // message stays in the log above.
    return NextResponse.json({ error: 'Registration failed' }, { status: 500 });
  }
}
