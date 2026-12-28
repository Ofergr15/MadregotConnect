import { errorCode, failedSteps } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { invalidateToken } from '@/lib/auth-session';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { featureKnown, isFeatureEnabled } from '@/lib/features/server';
import { notifyStaff } from '@/lib/notifications/staff';
import { reportChats } from '@/lib/account/chat-staff';
import { formNote } from '@/lib/account/form-note';
import { stoppedNotice, type Left } from '@/lib/account/stopped-notice';
import { onlyProvenAddress } from '@/lib/account/proven-address';
import { DELETED_EMAIL, anonymiseAvailable, facesHeld, facesLeft, facesLeftAfterLogin, facesUnread, keepRequestOpen, leftAfterLogin, onlyPlacesLate, selfDeleteAccount, selfDeleteRefusal, SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_UNREAD_REASON, type SelfDeleteResult, type SelfRow } from '@/lib/account/self-delete';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Informational only: never fails the deletion. `kept`: a form on their address stayed, because it may be somebody else's.
 * `chatsLeft`: that has a notice of its own (chat-staff), and this one must not say "nothing to do".
 * `unfinished`: a later step failed, so the account may still be there.
 */
async function tellStaff(athleteId: string, kept: boolean, unfinished = false, chatsLeft = false): Promise<void> {
  try {
    await notifyStaff({
      kind: 'account_delete_request',
      url: '/dashboard/settings',
      tag: `account-deleted-${athleteId}`,
      category: 'management',
      copy: (locale) => unfinished ? (locale === 'en'
        ? { title: 'Account deletion', body: 'A member\'s account deletion did not finish. A form with the same email address was kept, because it may be somebody else\'s. Please check it.' }
        : { title: 'מחיקת חשבון', body: 'מחיקת חשבון מהאפליקציה לא הסתיימה. טופס עם אותה כתובת מייל נשאר, כי אולי הוא של מישהו אחר. צריך לבדוק אותו.' }) : locale === 'en'
        ? { title: 'Account deleted', body: kept ? 'A member deleted their account from the app. A form with the same email address was kept, because it may be somebody else\'s. Please check it.' : `A member deleted their account from the app. ${chatsLeft ? 'Some chat items are left, see the other notice.' : 'Nothing to do.'}` }
        : { title: 'חשבון נמחק', body: kept ? 'חשבון במועדון נמחק מהאפליקציה. טופס עם אותה כתובת מייל נשאר, כי אולי הוא של מישהו אחר. צריך לבדוק אותו.' : `חשבון במועדון נמחק מהאפליקציה. ${chatsLeft ? 'נשארו פריטים בצ׳אט, הפרטים בהתראה נפרדת.' : 'אין צורך לטפל.'}` },
    });
  } catch { /* informational only */ }
}

/**
 * POST /api/account/delete { confirm: "DELETE" } — the member deletes their OWN account, now
 * (App Store 5.1.1(v); lib/account/self-delete.ts says exactly what goes and what stays).
 *
 * The first self-service destructive route (CLAUDE.md "Exposure"):
 *  - Self only. The athlete is the verified session's; any id in the body is ignored.
 *  - Refused while an admin views as the member, for staff / super users / protected
 *    addresses (they go through the club admin, so the club can't lose its admin by a tap),
 *    and without the typed confirmation word.
 *  - Behind `native_account_delete` (default off): off → 404, and the app keeps the old
 *    request flow (POST /api/account/delete-request). The owner turns it on for review.
 *  - `self_delete_everything` (default off): what more goes is in lib/account/self-delete. Not read → 500, nothing touched.
 *  - Migration 193 missing → 503 before anything is touched.
 *  - Idempotent: an already-anonymised row answers 200 { deleted: true, alreadyDeleted: true }.
 *
 * 500 `finish_later` (only when it started with that switch): the face data could not be erased (Amazon, storage). The request stays open and the
 *    staff are told; trying again carries on. `retry: false`: only the technical team can finish it, mostly because the login is gone already.
 *    An app that doesn't know the code shows its text for `failed`.
 *    Also with the switch off, when an earlier try stopped there: nothing is touched, or the ids at Amazon would be lost. The staff are
 *    told of that only with `deletion_left_open_notice` on.
 *    Not when the face rows could not be read: that is `failed`, an open request stays as it was, and the next try starts fresh.
 *    With the login gone already the rest is finished, and the open request says that the face rows are left.
 *    Also, with `retry: false`, for any other step that failed after the login was gone. Not when only the time for the second look at
 *    the places was over: that is a 200, and the staff are told.
 * 500 `failed` with the full deletion off, once the login is gone: a request is open and says so, and nobody is told unless
 *    `deletion_left_open_notice` is on (the daily count, lib/account/left-open).
 * 200 → { deleted: true, alreadyDeleted?, stravaDeauthorized: boolean | null, signedOut: true, formNote?: { he, en } }
 * `formNote` (`self_delete_form_note`, off by default): one line, the same in every 200 (lib/account/form-note).
 */
export async function POST(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'no athlete', code: 'no_athlete' }, { status: 403 });

  const db = createServerClient();
  if (!(await isFeatureEnabled('native_account_delete', caller.athleteId, db))) {
    return NextResponse.json({ error: 'not enabled', code: 'not_enabled' }, { status: 404 });
  }

  const body = (await request.json().catch(() => ({}))) as { confirm?: unknown };
  const { data } = await db.from('athletes')
    .select('id, email, role, status, is_super_user, strava_athlete_id, strava_auth')
    .eq('id', caller.athleteId).maybeSingle();
  const row = (data as SelfRow | null) ?? null;

  const refusal = selfDeleteRefusal(caller, row, body?.confirm);
  if (refusal) return NextResponse.json({ error: refusal.error, code: refusal.code }, { status: refusal.status });
  const self = row as SelfRow;
  const note = await formNote(db, self.id);

  // Not read is not "off": a deletion that leaves things behind can't be finished later, there is no login left to ask with.
  const everything = await featureKnown('self_delete_everything', self.id, db);
  if (everything === null) {
    console.error('[account/delete] self_delete_everything was not read; nothing was deleted');
    return NextResponse.json({ error: 'failed to delete', code: 'failed' }, { status: 500 });
  }

  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  if (self.email && DELETED_EMAIL.test(self.email)) {
    // Already anonymised. Redo the idempotent steps, so a call that failed half-way (login or
    // traces left) is finished by the retry instead of being answered "deleted".
    const again = await selfDeleteAccount(db, self, caller.email || null, { resume: true, everything });
    await reportChats(db, self.id, again);
    if (!again.ok) {
      console.error('[account/delete] resume failed:', failedSteps(again.failed));
      if (facesUnread(again)) return finishLater(db, self.id, false, 'unread', everything || await clubSwitchOn('deletion_left_open_notice', db));
      if (facesLeft(again)) return finishLater(db, self.id, false, 'faces', await tellAbout(db, again));
      if (leftAfterLogin(again)) return finishLater(db, self.id, false, 'rest');
      return NextResponse.json({ error: 'failed to delete', code: 'failed' }, { status: 500 });
    }
    if (token) invalidateToken(token);
    return NextResponse.json({ deleted: true, alreadyDeleted: true, stravaDeauthorized: null, signedOut: true, ...note });
  }
  if (!(await anonymiseAvailable(db))) {
    return NextResponse.json({ error: 'account deletion not migrated yet (193)', code: 'migration_pending' }, { status: 503 });
  }

  const r = await selfDeleteAccount(db, self, caller.email || null, { everything, provenOnly: await onlyProvenAddress(db, self.id) });
  const placesLate = onlyPlacesLate(r);
  await reportChats(db, self.id, placesLate ? { ...r, ok: true } : r); // nothing, unless the chats were asked for
  const kept = !!r.youthFormsKept?.length; // which ones: the ids are in the log
  if (!r.ok) {
    console.error('[account/delete] failed:', failedSteps(r.failed.length ? r.failed : [r.error]), kept ? `under-21 forms kept: ${r.youthFormsKept!.join(', ')}` : '');
    // The retry may no longer have the address, and then it cannot find these forms again: said now.
    if (kept) await tellStaff(self.id, true, true);
    if (facesHeld(r)) return finishLater(db, self.id, false, 'held', await tellAbout(db, r));
    if (facesLeft(r)) return finishLater(db, self.id, !facesLeftAfterLogin(r));
    // Deleted, as far as the member goes. What may be left is one run that arrived meanwhile: for the staff.
    if (placesLate) {
      await leaveOpen(db, self.id, false, 'rest');
      if (token) invalidateToken(token);
      return NextResponse.json({ deleted: true, stravaDeauthorized: r.stravaDeauthorized, signedOut: true, ...note });
    }
    if (leftAfterLogin(r)) return finishLater(db, self.id, false, 'rest');
    return NextResponse.json({ error: 'failed to delete', code: 'failed' }, { status: 500 });
  }
  if (token) invalidateToken(token);
  // Ids and counts only — never the name or the address.
  console.log(`[account/delete] self-deleted ${self.id}:`, JSON.stringify({ devices: r.devicesRevoked, auth: r.authUsers, strava: r.stravaDeauthorized, garminRetries: r.garminRetriesCancelled, chats: r.chats, audit: r.audit, analytics: r.analytics, failed: r.failed, youthForms: r.youthFormsErased, youthFormsKept: r.youthFormsKept }));

  await tellStaff(self.id, kept, false, !!r.chatsLeft?.length);

  return NextResponse.json({ deleted: true, stravaDeauthorized: r.stravaDeauthorized, signedOut: true, ...note });
}

/** Face rows that are only held, because the full deletion is off: a notice about that goes only with `deletion_left_open_notice` on. */
const tellAbout = async (db: ReturnType<typeof createServerClient>, r: SelfDeleteResult): Promise<boolean> => !facesHeld(r) || clubSwitchOn('deletion_left_open_notice', db);

/** Nobody is left to find out by themselves: the request stays open, and the staff get no name, only that it happened.
 * `retry` false: another try is not possible (their login is gone) or would not help (`held`), and neither text offers one. */
async function leaveOpen(db: ReturnType<typeof createServerClient>, athleteId: string, retry: boolean, left: Left, tell = true) {
  const open = await keepRequestOpen(db, athleteId, left === 'rest' ? SELF_DELETE_UNFINISHED_REASON : left === 'unread' ? SELF_DELETE_UNREAD_REASON : undefined);
  let told = false;
  if (!tell) return { open, told };
  try {
    const r = await notifyStaff(stoppedNotice(athleteId, retry, left));
    told = r.recipients > 0 || (r.deduped ?? 0) > 0; // they already have it
  } catch (e) { console.error('[account/delete] staff not told:', errorCode(e)); }
  return { open, told };
}

/** The answer to a member whose deletion the staff finish. */
async function finishLater(db: ReturnType<typeof createServerClient>, athleteId: string, retry: boolean, left: Left = 'faces', tell = true) {
  const { open, told } = await leaveOpen(db, athleteId, retry, left, tell);
  // Nobody knows about it: don't promise.
  if (!open && !told) return NextResponse.json({ error: 'failed to delete', code: 'failed' }, { status: 500 });
  return NextResponse.json({ error: `המחיקה עוד לא הושלמה. ${open ? 'הבקשה נשמרה והצוות ישלים אותה' : 'הצוות קיבל הודעה וישלים אותה'}.${retry ? ' אפשר גם לנסות שוב.' : ''}`, code: 'finish_later', requestOpen: open, ...(retry ? {} : { retry: false }) }, { status: 500 });
}
