import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { planBuilderConfig } from '@/lib/plan-builder/constants';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { prepDatesOn, readPrep, validPrep, writePrep } from '@/lib/plan-builder/prep';
import { fail, staff } from '@/lib/plan-builder/route-helpers';

export const dynamic = 'force-dynamic';

/**
 * GET → the builder's fixed settings, and `prep` { startDate, raceDate } (YYYY-MM-DD or null): the club's preparation. No start
 * date = "week X of the preparation" is said nowhere. `prep` not there = it could not be read, or the switch `native_prep_week_dates` is off.
 * Switch `coach_plan_deadline`: the usual hour is Saturday 18:00.
 */
export async function GET(req: NextRequest) {
  const { denied } = await staff(req);
  if (denied) return denied;
  const db = createServerClient();
  const [deadline, dates] = await Promise.all([clubSwitchOn('coach_plan_deadline', db), prepDatesOn(db)]);
  const prep = !dates ? undefined : await readPrep(db).catch((e) => { console.error('[plan-builder] the preparation was not read', e?.code ?? e?.name); return undefined; });
  return NextResponse.json({ ...planBuilderConfig(deadline), ...(prep ? { prep } : {}) });
}

/** PUT { prep: { startDate, raceDate } } → { prep }. Both are written as sent; null, '' or a field left out empties it. A date that is none, or a race before the start → 400 { error, code: 'bad_request', field }. Switch `native_prep_week_dates` off, or not read → 405 with no body, as before there was a PUT. */
export async function PUT(req: NextRequest) {
  const { denied } = await staff(req);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await prepDatesOn(db))) return new NextResponse(null, { status: 405 });
  const body = await req.json().catch(() => null);
  if (!body?.prep || typeof body.prep !== 'object') return NextResponse.json({ error: 'prep required', code: 'bad_request' }, { status: 400 });
  const v = validPrep(body.prep);
  if (!v.ok) {
    const error = v.field === 'startDate' ? 'תאריך תחילת ההכנה לא תקין.' : 'תאריך המרוץ לא תקין, או שהוא לפני תחילת ההכנה.';
    return NextResponse.json({ error, code: 'bad_request', field: v.field }, { status: 400 });
  }
  try {
    await writePrep(db, v.prep);
    return NextResponse.json({ prep: v.prep });
  } catch (e) { return fail(e, 'preparation not saved'); }
}
