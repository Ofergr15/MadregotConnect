import { errorCode } from '@/lib/errors/swallowed';
import { after, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { notifyAthleteClaim } from '@/lib/email';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/claim-member  { email }
 *
 * "אני כבר חבר במדרגות" — the member's own way out of a duplicate, settled
 * by the owner.
 *
 * The story this closes: somebody joined by email months ago, signs in with Strava
 * today, and Strava hands us a numeric id and a display name but no address. The
 * callback matches their roster row across scripts where it can and merges it
 * (migration 097), and an approver can confirm a near match from the queue. What
 * neither can do is act on a name that carries too little signal to be evidence —
 * "Roey Roth" reduces to r·r·t — so that member lands on /pending-approval as a
 * stranger, holding a brand-new empty account, while their real one sits in the
 * roster with all their history in it.
 *
 * This route takes the address they type, and if it belongs to a member, mails THE OWNER
 * (since 2027-01-01, Ofer: rare cases are settled by the owner, and nobody is mailed about them)
 * a single-use link (migration 098) which merges the two rows. The typed address is never
 * trusted: the owner checks who it is.
 *
 * ── WHY THE ANSWER IS ALWAYS THE SAME ────────────────────────────────────────────
 * `{ ok: true }` whether or not the address matched anybody. Any signed-in Strava
 * account can call this, so a per-address yes/no would turn it into an oracle for
 * "is this person in the club" — a membership list, one guess at a time. Nobody is
 * told which it was. The work for a match runs after the answer, so
 * the time it takes says nothing either.
 *
 * A row with staff rights is never mailed: one press there would let a stranger's
 * Strava sign in as that person. They sign in with a code to their address and connect
 * their own Strava from inside the app.
 */

/** A shell may ask a handful of times an hour. Enough for a typo and a retry; not
 *  enough to walk a list of addresses, and not enough to be a way of mailing
 *  club members. */
const MAX_PER_HOUR = 5;
/** The link is in the owner's mail, and waits for them. */
const CLAIM_LINK_MS = 7 * 86_400_000;

export async function POST(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);

    // Only a Strava sign-in that landed on a shell row has anything to claim. A
    // member signed into their real account asking to be merged into another
    // account is the thing this must never do — that direction deletes a real row,
    // and it is not a decision to take from a form.
    if (!auth.user.athleteId || !isSyntheticAuthEmail(auth.user.email)) {
      return NextResponse.json({ error: 'not-a-strava-signin' }, { status: 400 });
    }
    const shellId = auth.user.athleteId;

    const body = (await request.json().catch(() => ({}))) as { email?: string };
    const email = (body.email || '').trim().toLowerCase();
    // Not validation for its own sake: an address that cannot be an address will
    // never match a roster row, so answering early saves the reads.
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: 'bad-email' }, { status: 400 });
    }

    const supabase = createServerClient();

    // Every try is written down before anything is looked up, whoever the address belongs to: the limit then says
    // nothing about who is a member, and tries sent together all see each other. The row names only the sign-in
    // that asked. The typed address is not in it, and the row is born expired, so its token opens nothing.
    const { data: mine, error: triedError } = await supabase.from('athlete_claims')
      .insert({ token: randomBytes(32).toString('hex'), shell_athlete_id: shellId, target_athlete_id: shellId, sent_to: '', expires_at: new Date().toISOString() })
      .select('id').single();
    const { data: tries, error: triesError } = triedError ? { data: null, error: null } : await supabase
      .from('athlete_claims')
      .select('id')
      .eq('shell_athlete_id', shellId)
      .eq('target_athlete_id', shellId)
      .gt('created_at', new Date(Date.now() - 3600_000).toISOString())
      .limit(MAX_PER_HOUR + 1);
    if (triedError || triesError || !mine) {
      // Includes "relation does not exist" where 098 was not applied. Said to everybody, match or not.
      console.error('claim-member: could not count the tries', errorCode(triedError ?? triesError));
      return NextResponse.json({ error: 'claim-unavailable', code: 'unavailable' }, { status: 503 });
    }
    if ((tries ?? []).length > MAX_PER_HOUR) {
      // A refused try does not count, or trying again would keep them out for good.
      await supabase.from('athlete_claims').delete().eq('id', (mine as { id: string }).id);
      // The one case worth naming: the person is stuck and needs to know to stop
      // trying and ask the coach, rather than typing variations of their address.
      return NextResponse.json({ error: 'too-many', code: 'rate_limited' }, { status: 429 });
    }

    // Only 'removed' is filtered: a claim would move this sign-in (and its Strava) onto a row
    // staff closed, and take it out of the approval queue. Nothing is mailed, same answer.
    // No other status is. A member who was invited but never
    // finished — `invited`, because the club's mail could not be delivered — is
    // exactly the person most likely to end up here.
    const { data: matches } = await supabase
      .from('athletes')
      .select('id, name, email, status')
      .eq('email', email)
      .limit(2);
    const target = (matches || []).find(a => a.id !== shellId && !isSyntheticAuthEmail(a.email) && a.status !== 'removed');

    if (target) after(() => mailClaim({ shellId, stravaName: auth.user.name || null, target: { id: target.id, name: target.name }, email }));

    // Same answer for "mailed" and "no such member". See the header.
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('claim-member failed:', errorCode(err));
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}

/** After the answer: nothing here can be told to the caller, so what fails is logged. */
async function mailClaim(c: { shellId: string; stravaName: string | null; target: { id: string; name: string | null }; email: string }): Promise<void> {
  try {
    const supabase = createServerClient();
    // Could not check is a yes: no mail.
    const more = await rowGivesMore(supabase, c.target.id, null).catch((err: unknown) => {
      console.error('claim-member: rights not read', errorCode(err));
      return true;
    });
    if (more) return;
    const token = randomBytes(32).toString('hex');
    const { error } = await supabase.from('athlete_claims').insert({
      token,
      shell_athlete_id: c.shellId,
      target_athlete_id: c.target.id,
      sent_to: c.email,
      // A week, for the owner to get to it.
      expires_at: new Date(Date.now() + CLAIM_LINK_MS).toISOString(),
    });
    if (error) {
      console.error('claim-member: could not record the claim', errorCode(error));
      return;
    }
    const sent = await notifyAthleteClaim({ email: c.email, token, stravaName: c.stravaName, targetName: c.target.name || null, athleteId: c.target.id });
    if (!sent.ok) console.error('claim-member: the claim mail did not go out', sent.code);
  } catch (err) {
    console.error('claim-member: after the answer failed:', errorCode(err));
  }
}
