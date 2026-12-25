import { NextResponse } from 'next/server';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { createServerClient } from '@/lib/supabase/server';
import { APPROVER_EMAILS } from '@/lib/constants';
import { recipientsForKind } from '@/lib/notifications/routing';
import { onlyApprovers } from '@/lib/notifications/approvers';
import { inviteTokenSpent, stampSignedIn } from '@/lib/auth/invite-token';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { mintMemberSession } from '@/lib/auth/member-session';
import { groupDisplayName, resolveGroup } from '@/lib/utils';
import { COACH_ID } from '@/lib/constants';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { assignmentFor, type Assignment } from '@/lib/join/assignment';
import { firstNames, publicStatusFor, rateLimited, sessionGrantAllowed, statusSecretMatches } from '@/lib/onboarding/signup-status';

export const dynamic = 'force-dynamic';

/**
 * POST /api/public/signup/status — PUBLIC, keyed by the applicant's secret (gap 2).
 *   { id, secret }                → { status, approvers, createdAt, notify, group?, approvedBy?, session? }
 *   { id, secret, notify: true }  → same, after recording the "להודיע לי" opt-in (gap 3)
 *
 * POST and not the brief's GET: the secret is a credential (it can mint a session once)
 * and query strings end up in access logs.
 *
 * The secret is 256 random bits issued once by POST /api/public/signup to the
 * submission that created the row; only its hash is stored (migration 189). A wrong
 * id and a wrong secret answer the same 404, so the route cannot confirm request ids.
 *
 * `approvers` (gap 7, decision 2026-11-21): FIRST NAMES of the staff this request is
 * routed to — recipientsForKind('signup_request'), the routing that pushes them.
 * null (unconfigured) → the mail's own fallback, APPROVER_EMAILS. [] → []. Never an
 * email or id. Recorded as an exposure change in CLAUDE.md.
 *
 * `session` appears ONCE, on the first poll that sees the approval: the member lands
 * signed in without typing their address. status_grant_used_at is claimed atomically
 * before minting, so two polls cannot both get one. After that: sign in by code.
 * Only for an account the approval created from this request: one that existed before
 * it, or holds a staff role, never gets it (sessionGrantAllowed), nor does one whose row or address
 * carries any other staff right (rowGivesMore).
 *
 * The secret proves who SENT the form, not who owns the address on it: anybody can register
 * another person's. So the grant is also gone once that member has signed in by any door
 * (inviteTokenSpent), and GRANT_DAYS after the approval. `approved` then comes without a
 * `session`, and the app opens the code sign-in with the address filled in. What is still open is
 * the first session itself, until the address is proved: the full fix is a mailed code before it.
 */
type Db = ReturnType<typeof createServerClient>;

async function approverFirstNames(supabase: Db): Promise<string[]> {
  try {
    const routed = await recipientsForKind('signup_request', supabase);
    // The same people the alert reaches: the applicant is never told to wait for somebody who cannot approve.
    const ids = routed && await onlyApprovers(supabase, routed);
    if (ids === null) {
      const { data } = await supabase.from('athletes').select('name, email').in('email', APPROVER_EMAILS);
      // The order of the list, not of the table — the first approver named first.
      const rows = ((data || []) as Array<{ name: string | null; email: string }>).sort(
        (a, b) => APPROVER_EMAILS.indexOf(a.email) - APPROVER_EMAILS.indexOf(b.email),
      );
      return firstNames(rows.map((r) => r.name));
    }
    if (ids.length === 0) return [];
    const { data } = await supabase.from('athletes').select('name').in('id', ids);
    return firstNames(((data || []) as Array<{ name: string | null }>).map((r) => r.name));
  } catch {
    return [];
  }
}

/**
 * Roi 12.12 item 13: where the questionnaire points this applicant — flag `signup_assignment`
 * (club scope, default off). Only this request's own answers (the secret already matched) and the
 * club's pack names, which /api/public/groups already serves. Best effort: a failed read → null,
 * pre-158 (no `intake` column) → null; the status answer never fails over it.
 */
async function assignmentOf(supabase: Db, id: string): Promise<Assignment | null> {
  try {
    const { rows, failed } = await readEnablementRows(['signup_assignment'], supabase);
    if (failed || !resolveClubScope('signup_assignment', rows ?? [])) return null;
    const [{ data: req, error }, { data: groups }] = await Promise.all([
      supabase.from('signup_requests').select('intake').eq('id', id).maybeSingle(),
      supabase.from('groups').select('id, name').eq('coach_id', COACH_ID),
    ]);
    if (error || !req) return null;
    return assignmentFor((req as { intake?: unknown }).intake ?? null, (groups || []) as Array<{ id: string; name: string | null }>);
  } catch {
    return null;
  }
}

/** Did the row get a staff right or another address since it was read? Throws when that cannot be read. A row that is gone counts. */
async function changedSince(supabase: Db, member: { id: string; email: string | null }): Promise<boolean> {
  const [more, { data, error }] = await Promise.all([
    rowGivesMore(supabase, member.id, null),
    supabase.from('athletes').select('email').eq('id', member.id).maybeSingle(),
  ]);
  if (error) throw error;
  return more || !data || data.email !== member.email;
}

/** Reported by kind and code. The text itself is left out: a parser quotes the stored value, a database error can quote a row. */
function rightsNotRead(err: unknown, athleteId: string): null {
  const { name, code } = (err ?? {}) as { name?: unknown; code?: unknown };
  const what = [name, code].filter((v): v is string => typeof v === 'string' && /^\w{1,40}$/.test(v)).join(' ') || 'unknown';
  console.error('[signup/status] rights not read:', what, { athleteId });
  reportRouteError('public/signup/status', new Error(`rights not read: ${what}`), { athleteId }, 503);
  return null;
}
const askAgain = () => NextResponse.json({ error: 'failed', code: 'unavailable' }, { status: 503 });

const notFound = () => NextResponse.json({ error: 'not-found' }, { status: 404 });

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { id?: unknown; secret?: unknown; notify?: unknown };
  const id = typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : null;
  if (!id) return notFound();
  const client = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (rateLimited(`id:${id}`) || rateLimited(`ip:${client}`)) {
    return NextResponse.json({ error: 'too-many' }, { status: 429, headers: { 'Retry-After': '60' } });
  }

  try {
    const supabase = createServerClient();
    const { data: row, error } = await supabase
      .from('signup_requests')
      .select('id, status, created_at, status_secret_hash, status_grant_used_at, notify_opt_in_at, athlete_id, group_id, approved_by, approved_at')
      .eq('id', id)
      .maybeSingle();
    // Pre-189 there is no secret column, so nobody holds a valid secret yet: 404 is true.
    if (error || !row || !statusSecretMatches(body.secret, row.status_secret_hash as string | null)) return notFound();

    let notifyAt = row.notify_opt_in_at as string | null;
    if (body.notify === true && !notifyAt) {
      notifyAt = new Date().toISOString();
      await supabase.from('signup_requests').update({ notify_opt_in_at: notifyAt }).eq('id', id);
    }

    const status = publicStatusFor(row.status as string);
    const out: Record<string, unknown> = {
      status,
      createdAt: row.created_at,
      // What exists today: the approval email (every approval sends one) plus this poll.
      notify: notifyAt ? 'email' : null,
      approvers: status === 'pending' ? await approverFirstNames(supabase) : [],
    };

    if (status === 'approved' && row.athlete_id) {
      const { data: member } = await supabase
        .from('athletes')
        .select('id, email, name, group_id, status, approved, role, extra_roles, is_academy, created_at')
        .eq('id', row.athlete_id)
        .maybeSingle();
      if (member && member.approved === true && member.status !== 'removed' && member.status !== 'disconnected') {
        if (member.group_id) {
          const { data: g } = await supabase.from('groups').select('id, name').eq('id', member.group_id).maybeSingle();
          if (g) out.group = { id: g.id, name: groupDisplayName(g.name), index: resolveGroup(g.name).index };
        }
        if (row.approved_by) {
          const { data: by } = await supabase.from('athletes').select('name').eq('email', row.approved_by).maybeSingle();
          out.approvedBy = firstNames([by?.name])[0] ?? null;
        }
        // Only the account this approval created gets the one-time session (sessionGrantAllowed).
        // A member who cannot be checked keeps the grant for the next poll, and gets no session now.
        const granted = !row.status_grant_used_at && sessionGrantAllowed(member, row.approved_at as string | null);
        // Nor for a row or an address that carries staff rights (the old coaches table, a mark on the row): the form
        // proved no address. They get `approved` alone, and the app opens the code sign-in, as for a used grant.
        // Not readable: a 503, not `approved`. The app takes `approved` as final and drops its key, so the grant
        // would be lost; after a 503 it asks again on its next poll. Nothing was used up.
        const more = granted ? await rowGivesMore(supabase, member.id, null).catch((err: unknown) => rightsNotRead(err, member.id)) : false;
        if (more === null) return askAgain();
        if (more) console.warn('[signup/status] no session: the row or its address carries staff rights', { athleteId: member.id });
        if (granted && !more
          && !(await inviteTokenSpent(supabase, member.id).catch(() => true))) {
          const { data: claimed } = await supabase
            .from('signup_requests')
            .update({ status_grant_used_at: new Date().toISOString() })
            .eq('id', id)
            .is('status_grant_used_at', null)
            .select('id');
          if (claimed && claimed.length > 0) {
            // Asked again now that the grant is ours: staff may have given a right, or the address may have changed.
            const changed = await changedSince(supabase, member).catch((err: unknown) => rightsNotRead(err, member.id));
            if (changed === null) {
              // As above, and the claim is given back: nothing was handed out.
              await supabase.from('signup_requests').update({ status_grant_used_at: null }).eq('id', id);
              return askAgain();
            }
            const minted = changed ? null : await mintMemberSession(supabase, member as never);
            if (!minted) {
              // The grant stays used: `approved` alone sends them to the code sign-in, and no later poll may open this.
              console.warn('[signup/status] no session: the row changed after the claim', { athleteId: member.id });
            } else if (minted.ok) {
              await stampSignedIn(supabase, member.id);
              out.session = minted.body;
            } else {
              // Give the grant back so the next poll can try again.
              console.error('[signup/status] session mint failed:', minted.error);
              await supabase.from('signup_requests').update({ status_grant_used_at: null }).eq('id', id);
            }
          }
        }
      }
    }
    const assignment = await assignmentOf(supabase, id);
    if (assignment) out.assignment = assignment;
    return NextResponse.json(out);
  } catch (err) {
    console.error('[signup/status] failed:', err);
    reportRouteError('public/signup/status', err);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
