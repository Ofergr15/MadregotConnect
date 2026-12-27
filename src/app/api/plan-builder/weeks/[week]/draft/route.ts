import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { deleteDraft, readLock } from '@/lib/plan-builder/server';
import { DRAFT_IS_OUT, DRAFT_NOT_DELETED, DraftChanged, DraftIsOut, bodyRev } from '@/lib/plan-builder/draft-version';
import { lockView } from '@/lib/plan-builder/lock';
import { athleteFacts, readEnablementRows } from '@/lib/features/server';
import { resolveFeature } from '@/lib/features/flags';
import { badWeek, fail, gate } from '@/lib/plan-builder/route-helpers';
import { WEEK_BUSY, WeekBusy } from '@/lib/plans/week-guard';

export const dynamic = 'force-dynamic';

/**
 * The switch `native_coach_draft_delete`, for the coach who asks. Null = not read. Not isFeatureEnabled: this switch is on
 * by default, and there a read that failed answers the default.
 */
async function deleteOn(db: ReturnType<typeof createServerClient>, me: string): Promise<boolean | null> {
  const [{ rows, failed }, facts] = await Promise.all([readEnablementRows(['native_coach_draft_delete'], db), athleteFacts(me, db)]);
  return failed || !rows || !facts ? null : resolveFeature('native_coach_draft_delete', rows, facts).enabled;
}

/**
 * DELETE ?athleteId=<uuid>&draftVersion=<draft.draftVersion> → { deleted: true }: throws away one trainee's open draft.
 * The week then opens as if there had been none: from what is published, or from the club's week. What was published or
 * sent to a watch stays as it is; nothing is sent and nobody is told. The club's own draft has no delete (400).
 * GET weeks/:week says `mayDeleteDraft: true` while there is one to delete.
 * 409 { code: 'draft_changed' }: saved again, scheduled or published since. 409 { error: 'locked', lock }: somebody else is
 * editing. 409 { code: 'week_busy' }: being saved at this moment. 409 { code: 'draft_is_out' }: a publish of it stopped half
 * way and the trainee already sees it. 404 { code: 'no_draft' }. In all of them nothing is deleted.
 * With the switch `native_coach_draft_delete` off: 409 { code: 'delete_off' }; not read: 503 { code: 'switch_unread' }.
 * A page of this week that was open before and saves afterwards begins a new draft, with what is on that page.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ week: string }> }) {
  const { denied, me, caller, who } = await gate(req);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  if (!who) return NextResponse.json({ error: 'athleteId required: the club draft cannot be deleted' }, { status: 400 });
  const draftVersion = new URL(req.url).searchParams.get('draftVersion');
  if (!draftVersion) return NextResponse.json({ error: 'draftVersion required' }, { status: 400 });
  try {
    const db = createServerClient();
    const on = await deleteOn(db, me);
    if (on === null) return NextResponse.json({ error: 'לא הצלחנו לבדוק אם אפשר למחוק טיוטות עכשיו. אפשר לנסות שוב.', code: 'switch_unread' }, { status: 503 });
    // 409 and not 404: the app reads a 404 here as "there is no draft any more".
    if (!on) return NextResponse.json({ error: 'מחיקת טיוטות סגורה כרגע.', code: 'delete_off' }, { status: 409 });
    const lock = lockView(await readLock(db, week, who), me);
    if (lock.state === 'other') return NextResponse.json({ error: 'locked', lock }, { status: 409 });
    const gone = await deleteDraft(db, week, who, draftVersion);
    if (!gone) return NextResponse.json({ error: 'אין טיוטה לשבוע הזה.', code: 'no_draft' }, { status: 404 });
    // Who deleted whose draft, and which: ids, the hash of its body and how many workouts. Never a name or a text.
    console.info('[plan-builder] draft deleted', JSON.stringify({ by: me, athleteId: who, week, versionId: gone.id, version: gone.version, rev: gone.source?.rev ?? bodyRev(gone.body), workouts: gone.body?.workouts?.length ?? 0 }));
    return NextResponse.json({ deleted: true });
  } catch (e) {
    if (e instanceof DraftChanged) return NextResponse.json(DRAFT_NOT_DELETED, { status: 409 });
    if (e instanceof DraftIsOut) return NextResponse.json(DRAFT_IS_OUT, { status: 409 });
    if (e instanceof WeekBusy) return NextResponse.json(WEEK_BUSY, { status: 409 });
    return fail(e, 'draft delete failed');
  }
}
