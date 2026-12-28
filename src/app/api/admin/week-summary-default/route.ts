import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorBody, internalErrorBody } from '@/lib/api-error';
import { readJsonObject } from '@/lib/api/parse-body';
import { effectiveSettings, FEATURE_KEY, mergeStored, parseSettingsBody } from '@/lib/week-summary/model';
import { readClubDefault, writeClubDefault } from '@/lib/week-summary/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * The club default of the weekly summary (T94b, ניהול › הסיכום השבועי). Staff only, and behind
 * native_week_summary for the calling staff member (off → 404). A runner who chose their own
 * keeps it: this never writes any runner's row.
 *
 * GET → { club: WeekSummarySettings, stored }
 * PUT { cardStyle?, imageStyle?, rows?, shareRows?, range?, notifyAt?, notify? } → same shape.
 */
async function gate(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !(await isFeatureEnabled(FEATURE_KEY, caller.athleteId))) {
    return NextResponse.json(errorBody(404, 'not enabled', 'not_found'), { status: 404 });
  }
  return null;
}

export async function GET(request: Request) {
  const denied = await gate(request);
  if (denied) return denied;
  try {
    const stored = await readClubDefault(createServerClient());
    return NextResponse.json({ club: effectiveSettings(stored, null), stored });
  } catch (err) {
    console.error('[admin/week-summary-default] read failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function PUT(request: Request) {
  const denied = await gate(request);
  if (denied) return denied;
  const parsed = parseSettingsBody(await readJsonObject(request));
  if (!parsed.ok) return NextResponse.json(errorBody(400, parsed.error), { status: 400 });
  const db = createServerClient();
  try {
    const next = mergeStored(await readClubDefault(db), parsed.value);
    await writeClubDefault(db, next);
    return NextResponse.json({ club: effectiveSettings(next, null), stored: next });
  } catch (err) {
    console.error('[admin/week-summary-default] write failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
