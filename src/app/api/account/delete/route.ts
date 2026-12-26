import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { invalidateToken } from '@/lib/auth-session';
import { isFeatureEnabled } from '@/lib/features/server';
import { notifyStaff } from '@/lib/notifications/staff';
import { formNote } from '@/lib/account/form-note';
import { onlyProvenAddress } from '@/lib/account/proven-address';
import { DELETED_EMAIL, anonymiseAvailable, selfDeleteAccount, selfDeleteRefusal, type SelfRow } from '@/lib/account/self-delete';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Informational only: never fails the deletion. `kept`: a form on their address stayed, because it may be somebody else's.
 * `unfinished`: a later step failed, so the account may still be there.
 */
async function tellStaff(athleteId: string, kept: boolean, unfinished = false): Promise<void> {
  try {
    await notifyStaff({
      kind: 'account_delete_request',
      url: '/dashboard/settings',
      tag: `account-deleted-${athleteId}`,
      category: 'management',
      copy: (locale) => unfinished ? (locale === 'en'
        ? { title: 'Account deletion', body: 'A member\'s account deletion did not finish. A form with the same email address was kept, because it may be somebody else\'s. Please check it.' }
        : { title: 'מחיקת חשבון', body: 'מחיקת חשבון מהאפליקציה לא הסתיימה. טופס עם אותה כתובת מייל נשאר, כי אולי הוא של מישהו אחר. צריך לבדוק אותו.' }) : locale === 'en'
        ? { title: 'Account deleted', body: kept ? 'A member deleted their account from the app. A form with the same email address was kept, because it may be somebody else\'s. Please check it.' : 'A member deleted their account from the app. Nothing to do.' }
        : { title: 'חשבון נמחק', body: kept ? 'חשבון במועדון נמחק מהאפליקציה. טופס עם אותה כתובת מייל נשאר, כי אולי הוא של מישהו אחר. צריך לבדוק אותו.' : 'חשבון במועדון נמחק מהאפליקציה. אין צורך לטפל.' },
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
 *  - Migration 193 missing → 503 before anything is touched.
 *  - Idempotent: an already-anonymised row answers 200 { deleted: true, alreadyDeleted: true }.
 *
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
    .select('id, email, role, is_super_user, strava_athlete_id, strava_auth')
    .eq('id', caller.athleteId).maybeSingle();
  const row = (data as SelfRow | null) ?? null;

  const refusal = selfDeleteRefusal(caller, row, body?.confirm);
  if (refusal) return NextResponse.json({ error: refusal.error, code: refusal.code }, { status: refusal.status });
  const self = row as SelfRow;
  const note = await formNote(db, self.id);

  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  if (self.email && DELETED_EMAIL.test(self.email)) {
    // Already anonymised. Redo the idempotent steps, so a call that failed half-way (login or
    // traces left) is finished by the retry instead of being answered "deleted".
    const again = await selfDeleteAccount(db, self, caller.email || null, { resume: true });
    if (!again.ok) {
      console.error('[account/delete] resume failed:', again.error);
      return NextResponse.json({ error: 'failed to delete', code: 'failed' }, { status: 500 });
    }
    if (token) invalidateToken(token);
    return NextResponse.json({ deleted: true, alreadyDeleted: true, stravaDeauthorized: null, signedOut: true, ...note });
  }
  if (!(await anonymiseAvailable(db))) {
    return NextResponse.json({ error: 'account deletion not migrated yet (193)', code: 'migration_pending' }, { status: 503 });
  }

  const r = await selfDeleteAccount(db, self, caller.email || null, { provenOnly: await onlyProvenAddress(db, self.id) });
  const kept = !!r.youthFormsKept?.length; // which ones: the ids are in the log
  if (!r.ok) {
    console.error('[account/delete] failed:', r.error, kept ? `under-21 forms kept: ${r.youthFormsKept!.join(', ')}` : '');
    // The retry may no longer have the address, and then it cannot find these forms again: said now.
    if (kept) await tellStaff(self.id, true, true);
    return NextResponse.json({ error: 'failed to delete', code: 'failed' }, { status: 500 });
  }
  if (token) invalidateToken(token);
  // Ids and counts only — never the name or the address.
  console.log(`[account/delete] self-deleted ${self.id}:`, JSON.stringify({ devices: r.devicesRevoked, auth: r.authUsers, strava: r.stravaDeauthorized, garminRetries: r.garminRetriesCancelled, audit: r.audit, failed: r.failed, youthForms: r.youthFormsErased, youthFormsKept: r.youthFormsKept }));

  await tellStaff(self.id, kept);

  return NextResponse.json({ deleted: true, stravaDeauthorized: r.stravaDeauthorized, signedOut: true, ...note });
}
