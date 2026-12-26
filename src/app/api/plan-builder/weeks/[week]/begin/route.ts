import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { readLock } from '@/lib/plan-builder/server';
import { beginTraineeWeek, isBuiltWeek, WeekThere } from '@/lib/plan-builder/week-begin';
import { withDraftVersion } from '@/lib/plan-builder/draft-version';
import { lockView } from '@/lib/plan-builder/lock';
import { athleteFacts, readEnablementRows } from '@/lib/features/server';
import { resolveFeature } from '@/lib/features/flags';
import { badWeek, fail, gate } from '@/lib/plan-builder/route-helpers';
import { WEEK_BUSY, WeekBusy } from '@/lib/plans/week-guard';

export const dynamic = 'force-dynamic';

/** The switch `native_week_builder_save` for the coach who asks. Null = not read. */
async function saveOn(db: ReturnType<typeof createServerClient>, me: string): Promise<boolean | null> {
  const [{ rows, failed }, facts] = await Promise.all([readEnablementRows(['native_week_builder_save'], db), athleteFacts(me, db)]);
  return failed || !rows || !facts ? null : resolveFeature('native_week_builder_save', rows, facts).enabled;
}

const THERE = {
  week_there: 'כבר יש שבוע אישי לשבוע הזה, ולכן הוא לא הוחלף. אפשר לערוך אותו בשבוע של המתאמן.',
  draft_changed: 'הטיוטה השתנתה מאז שנשמרה מכאן, ולכן היא לא הוחלפה. אפשר לערוך אותה בשבוע של המתאמן.',
} as const;

/**
 * POST ?athleteId=<uuid> { body: { workouts }, draftVersion? } → { draft }: the week a coach built in "בניית שבוע" as this
 * trainee's draft. One trainee in one request. Who may: whoever may PUT weeks/:week for them. Only a draft: nothing is
 * published, nobody is told, no watch gets it, and the trainee does not see it.
 * It never replaces a week: 422 { error, code: 'week_there' } where the trainee has one of their own (draft, scheduled,
 * published or taken back). `draft.draftVersion` sent back = save again over that very save; 422 { code: 'draft_changed' }
 * when it is not the one that stands. 409 { error: 'locked', lock }: somebody else is editing. 409 { code: 'week_busy' }.
 * With the switch `native_week_builder_save` off: 409 { code: 'save_off' }; not read: 503 { code: 'switch_unread' }.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ week: string }> }) {
  const { denied, me, caller, who } = await gate(req);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  if (!who) return NextResponse.json({ error: 'athleteId required', code: 'bad_request' }, { status: 400 });
  const sent = await req.json().catch(() => null);
  if (!isBuiltWeek(sent?.body)) return NextResponse.json({ error: 'body.workouts required: each with dayOfWeek, name and steps', code: 'bad_request' }, { status: 400 });
  const draftVersion = typeof sent.draftVersion === 'string' && sent.draftVersion ? sent.draftVersion : null;
  try {
    const db = createServerClient();
    const on = await saveOn(db, me);
    if (on === null) return NextResponse.json({ error: 'לא הצלחנו לבדוק אם אפשר לשמור מכאן עכשיו. אפשר לנסות שוב.', code: 'switch_unread' }, { status: 503 });
    if (!on) return NextResponse.json({ error: 'שמירת שבוע מכאן סגורה כרגע.', code: 'save_off' }, { status: 409 });
    const lock = lockView(await readLock(db, week, who), me);
    if (lock.state === 'other') return NextResponse.json({ error: 'locked', code: 'week_locked', lock }, { status: 409 });
    return NextResponse.json({ draft: withDraftVersion(await beginTraineeWeek(db, week, who, sent.body, me, draftVersion)) });
  } catch (e) {
    if (e instanceof WeekThere) return NextResponse.json({ error: THERE[e.why], code: e.why }, { status: 422 });
    if (e instanceof WeekBusy) return NextResponse.json(WEEK_BUSY, { status: 409 });
    return fail(e, 'week begin failed');
  }
}
