import { NextResponse } from 'next/server';
import { NOT_DELETION } from '@/lib/account/request-line';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';
import { chatReportsGoToList } from '@/lib/moderation/list-switch';
import { feedbackLeftOut, withoutMyReporters } from '@/lib/moderation/reporter';
import { easyDue } from '@/lib/plans/easy-week-server';
import { injuredPackOpen } from '@/lib/plans/injured-pack-server';
import { easyInUse } from '@/lib/watch/easy-hold';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/needs-you — the counts behind "מה חדש?"'s "דורש אותך" (2026-10-20):
 * join requests waiting for a decision (and how long the oldest has waited) and new
 * bug reports. The feedback count comes from /api/staff/attention, which already owns
 * that rule. Only things that wait for an action; the screen hides a zero.
 *
 * `easyDue` (only when there are any): club runners on an easy week whose day to look again has come and nobody decided,
 * for whoever may mark a club runner's injury. Nothing is sent about it; it is only shown here.
 *
 * `injuredPack` (item 158, only with `injured_pack` on for the caller and only when there is something to say): this week began, and so many club runners on
 * an easy week have no runs in it. A number and the week, no names. `injuredPackUnknown`: it could not be read.
 *
 * `joinUnknown` / `reportsUnknown` / `easyUnknown` (only when true; the last only where easy weeks are in use): that count could not be read, and the number beside it
 * is not one. The numbers stay numbers, because the apps already out there read them so.
 */
export async function GET(request: Request) {
  try {
    return await needsYou(request);
  } catch (err) {
    console.error('[admin/needs-you] failed:', errorCode(err));
    reportRouteError('admin/needs-you', err);
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

async function needsYou(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  const fresh = db.from('feedback').select('id', { count: 'exact', head: true }).eq('status', 'new');
  // Chat reports used to be rows of the feedback queue, and were in this number: with the list they stay in it.
  const toList = await chatReportsGoToList(db);
  const [reqs, reports, content, pairs, filed, easy, pack] = await Promise.all([
    db.from('signup_requests').select('id, created_at, athlete_id').eq('status', 'pending').neq('source', 'club-backfill').order('created_at'),
    isAdminCaller(caller) ? fresh : fresh.or(NOT_DELETION), // as in the list they open
    toList ? db.from('content_reports').select('id', { count: 'exact', head: true }).eq('status', 'open') : null,
    // A report about somebody is not in their list, nor in their number.
    toList ? db.from('content_reports').select('id, target_type, target_id, author_athlete_id').eq('status', 'open').order('created_at', { ascending: false }).limit(1000) : null,
    feedbackLeftOut(db, caller),
    easyDue(db, { athleteId: caller.athleteId ?? null, isSuperUser: !!caller.isSuperUser, roles: caller.roles ?? (caller.role ? [caller.role] : []) })
      .catch(async (err) => { console.error('[admin/needs-you] easy weeks not read:', errorCode(err)); return (await easyInUse(db)) ? null : []; }),
    injuredPackOpen(db, caller).catch((err) => { console.error('[admin/needs-you] the week of the easy weeks\' page not read:', errorCode(err)); return 'unread' as const; }),
  ]);
  const two = (pairs?.data ?? []) as Array<{ target_type: string; target_id: string; author_athlete_id: string | null }>;
  const leftOut = two.length - (await withoutMyReporters(db, caller, two)).length;
  const contentError = content?.error ?? pairs?.error;
  const rows = (reqs.data ?? []) as Array<{ id: string; created_at: string; athlete_id: string | null }>;
  // A request whose person is already approved is bookkeeping, not somebody waiting.
  const ids = rows.map((r) => r.athlete_id).filter((x): x is string => !!x);
  const { data: ath, error: athError } = ids.length ? await db.from('athletes').select('id, approved').in('id', ids) : { data: [], error: null };
  const approved = new Set(((ath ?? []) as Array<{ id: string; approved: boolean | null }>).filter((a) => a.approved === true).map((a) => a.id));
  const waiting = rows.filter((r) => !r.athlete_id || !approved.has(r.athlete_id));
  const oldestDays = waiting.length ? Math.floor((Date.now() - new Date(waiting[0].created_at).getTime()) / 86_400_000) : 0;
  const joinError = reqs.error ?? athError;
  if (joinError) console.error('[admin/needs-you] join requests not read:', joinError.message);
  if (reports.error) console.error('[admin/needs-you] reports not read:', reports.error.message);
  if (contentError) console.error('[admin/needs-you] content reports not read:', contentError.message);
  return NextResponse.json({
    join: waiting.length, joinOldestDays: oldestDays, reports: Math.max(0, (reports.count ?? 0) - filed.new) + (contentError ? 0 : Math.max(0, (content?.count ?? 0) - leftOut)),
    ...(joinError ? { joinUnknown: true } : {}), ...(reports.error || contentError ? { reportsUnknown: true } : {}),
    ...(easy?.length ? { easyDue: easy } : {}), ...(easy ? {} : { easyUnknown: true }),
    ...(pack === 'unread' ? { injuredPackUnknown: true } : pack ? { injuredPack: pack } : {}),
    // It can name a runner: kept by no cache on the way, nor by the browser.
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
