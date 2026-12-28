import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { notifyStaff } from '@/lib/notifications/staff';
import { closeRequestLines, lineIsOpen, lineState, listRequest } from '@/lib/account/request-line';
import { SELF_DELETE_BLOCKED_REASON, facesMayBeLeft, stoppedBy } from '@/lib/account/stop-reason';
import { stoppedNotice, TOLD_FOR_MS } from '@/lib/account/stopped-notice';
import { DELETED_EMAIL } from '@/lib/account/youth-data';
import { internalErrorBody } from '@/lib/api-error';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { featureKnown } from '@/lib/features/server';

export const dynamic = 'force-dynamic';

/**
 * "Delete my account" — a REQUEST to admin, never a deletion (settings rev 3 Q5).
 *
 * Self only: the athlete comes from the verified session, never the body, so no
 * caller can file one for somebody else (this would otherwise be exactly the
 * "deletion driven by a body field" CLAUDE.md forbids). Routed through
 * `recipientsForKind('account_delete_request')` (admin by default, migration 193;
 * notifyStaff falls back to the hardcoded staff list while 193 is unapplied).
 * The admin carries it out with `select anonymise_athlete('<id>')`: the person's
 * identity goes, their rows in coach and club stats stay, anonymised.
 *
 * GET  → { request: { status, createdAt, canAskAgain? } | null, migrated, erasesEverything? }
 *   `canAskAgain`: true with `native_deletion_ask_again` on, when the open request may be sent once more (POST below) and no line of theirs
 *   is open. Not sent in every other case, also when one of these was not read, and never when face data may still be there (facesMayBeLeft):
 *   the technical team finishes that one, not a person working from the report list.
 *   `erasesEverything`: true while a deletion in the app (POST api/account/delete) takes everything (`self_delete_everything`). Not sent
 *   when it does not, or is not known: the app then names more of what stays. It says nothing about this request, which staff carry out.
 * POST { reason? } → { request, already? } (idempotent: a pending one is returned as is, with `already: true`)
 *   `code`: `no_athlete` / `not_ready` = this account or server can't ask here (the website then asks as before)
 *   A new request is also a line in the report list (`feedback`), with no mail or push of its own.
 *   The open one was left by a deletion of their own that stopped: nobody was asked by it, so the line goes then too, one open line
 *   however often they ask. The alert goes only with `deletion_left_open_notice` on for the club (not read = off), once in seven days.
 *   The answer is still `already: true`. With `native_deletion_ask_again` on for them: 500 `not_sent` when the line was not written and no
 *   alert went out, so nobody would know. Off, or not read: `already: true` then too, as before.
 *   Stopped at the face data: the alert is the one the deletion sends for that stop (not to finish it by hand), and only while it is
 *   true: it offers another try in the app, so with either switch of that deletion off, or not read, there is the line and no alert.
 * DELETE → cancels a pending request.
 */
const SLA_DAYS = 7;

async function caller(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (!caller.athleteId) return { denied: NextResponse.json({ error: 'no athlete', code: 'no_athlete' }, { status: 403 }) };
  return { athleteId: caller.athleteId, email: caller.email || null, viewed: !!caller.viewingAsBy };
}
const unmigrated = (e: { code?: string; message?: string } | null) => !!e && (e.code === '42P01' || /account_deletion_requests/.test(e.message || ''));
const shape = (r: { status: string; created_at: string } | null) => r ? { status: r.status, createdAt: r.created_at, slaDays: SLA_DAYS } : null;

/** May the open request of this person be sent once more? Only a clear yes. Nothing is read for an ordinary request. Never throws. */
async function canAskAgain(db: ReturnType<typeof createServerClient>, athleteId: string, reason: string | null | undefined): Promise<boolean> {
  if (!stoppedBy(reason) || facesMayBeLeft(reason)) return false;
  if ((await featureKnown('native_deletion_ask_again', athleteId, db).catch(() => null)) !== true) return false;
  return (await lineState(db, athleteId)) === false;
}

type Told = Awaited<ReturnType<typeof notifyStaff>>;
/** The answer to a request that was open already. `listed`: a line of theirs is in the report list. `told`: what the alert came to, when one was tried. */
async function askedAgain(db: ReturnType<typeof createServerClient>, athleteId: string, open: { status: string; created_at: string } | null, listed: boolean, told?: Told) {
  const heard = listed || (!!told && (told.sent > 0 || (told.recipients > 0 && !told.failed)));
  if (!heard && (await featureKnown('native_deletion_ask_again', athleteId, db).catch(() => null)) === true) {
    return NextResponse.json({ error: 'not sent', code: 'not_sent' }, { status: 500 });
  }
  return NextResponse.json({ request: shape(open), already: true });
}

export async function GET(request: Request) {
  const c = await caller(request);
  if (c.denied) return c.denied;
  const db = createServerClient();
  const { data, error } = await db.from('account_deletion_requests').select('status, created_at, reason')
    .eq('athlete_id', c.athleteId).eq('status', 'pending').maybeSingle();
  if (unmigrated(error)) return NextResponse.json({ request: null, migrated: false });
  if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  const [everything, again] = await Promise.all([
    featureKnown('self_delete_everything', c.athleteId, db).catch(() => null),
    c.viewed ? false : canAskAgain(db, c.athleteId, data?.reason), // an admin who looks as somebody else gets the answer as it was
  ]);
  const open = shape(data);
  return NextResponse.json({ request: open && again ? { ...open, canAskAgain: true } : open, migrated: true, ...(everything ? { erasesEverything: true } : {}) });
}

export async function POST(request: Request) {
  try {
    const c = await caller(request);
    if (c.denied) return c.denied;
    const body = await request.json().catch(() => ({}));
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) || null : null;
    const db = createServerClient();
    const existing = await db.from('account_deletion_requests').select('status, created_at, reason')
      .eq('athlete_id', c.athleteId).eq('status', 'pending').maybeSingle();
    if (unmigrated(existing.error)) return NextResponse.json({ error: 'account_deletion_requests not migrated yet (193)', code: 'not_ready' }, { status: 503 });
    const stopped = !!stoppedBy(existing.data?.reason);
    if (existing.data && !stopped) return NextResponse.json({ request: shape(existing.data), already: true });
    const { data, error } = stopped ? existing : await db.from('account_deletion_requests')
      .insert({ athlete_id: c.athleteId, reason }).select('status, created_at').single();
    if (error?.code === '23505') { // sent twice at once: the other one is the open request, and it told the staff
      const { data: open } = await db.from('account_deletion_requests').select('status, created_at')
        .eq('athlete_id', c.athleteId).eq('status', 'pending').maybeSingle();
      if (open) return NextResponse.json({ request: shape(open), already: true });
    }
    if (error) throw error;
    const { data: who } = await db.from('athletes').select('name, email, groups!group_id(name)').eq('id', c.athleteId)
      .maybeSingle<{ name: string | null; email: string | null; groups: { name: string | null } | null }>();
    const name = who?.name || 'ללא שם';
    // Before the alert, which may be missed: a line in the list staff work from (lib/account/request-line).
    const listed = (stopped && (await lineIsOpen(db, c.athleteId))) || await listRequest(db, { athleteId: c.athleteId, name: who?.name ?? null, email: who?.email || c.email, group: who?.groups?.name ?? null });
    // Asking again with one that stopped: the line above is always there, an alert waits for its switch.
    if (stopped && !(await clubSwitchOn('deletion_left_open_notice', db))) return askedAgain(db, c.athleteId, data, listed);
    if (stoppedBy(existing.data?.reason) === SELF_DELETE_BLOCKED_REASON) {
      const gone = DELETED_EMAIL.test(who?.email ?? ''); // no login is left: that text offers no other try
      const canRetry = !!who && !gone && (await Promise.all((['native_account_delete', 'self_delete_everything'] as const)
        .map((f) => featureKnown(f, c.athleteId, db).catch(() => null)))).every((on) => on === true);
      const told = gone || canRetry ? await notifyStaff(stoppedNotice(c.athleteId, canRetry, 'faces')) : undefined;
      return askedAgain(db, c.athleteId, data, listed, told);
    }
    const told = await notifyStaff({
      kind: 'account_delete_request',
      url: `/dashboard/settings?athlete=${c.athleteId}`,
      tag: `delete-request-${c.athleteId}`,
      category: 'management',
      actorAthleteId: c.athleteId,
      ...(stopped ? { objectId: `asked-again:${c.athleteId}`, dedupWindowMs: TOLD_FOR_MS } : {}),
      copy: (locale) => locale === 'en'
        ? { title: 'Account deletion request', body: `${name} asked to delete their account — handle within ${SLA_DAYS} days.` }
        : { title: 'בקשה למחיקת חשבון', body: `${name}: בקשה למחוק את החשבון — לטפל תוך ${SLA_DAYS} ימים.` },
    });
    return stopped ? askedAgain(db, c.athleteId, data, listed, told) : NextResponse.json({ request: shape(data) });
  } catch (err: unknown) {
    console.error('[account/delete-request] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const c = await caller(request);
  if (c.denied) return c.denied;
  const db = createServerClient();
  const { data: cancelled, error } = await db.from('account_deletion_requests').update({ status: 'cancelled', handled_at: new Date().toISOString() })
    .eq('athlete_id', c.athleteId).eq('status', 'pending').select('id');
  if (unmigrated(error)) return NextResponse.json({ request: null, migrated: false });
  if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  if (cancelled?.length) await closeRequestLines(db, c.athleteId); // nothing was open: no line of theirs is touched
  return NextResponse.json({ request: null });
}
