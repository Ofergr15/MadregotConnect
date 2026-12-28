import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorBody, internalErrorBody } from '@/lib/api-error';
import { readJsonObject } from '@/lib/api/parse-body';
import { FEATURE_KEY, parseSettingsBody } from '@/lib/week-summary/model';
import { readClubDefault, readMine, settingsView, writeMine } from '@/lib/week-summary/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store' };

/**
 * The runner's OWN weekly-summary settings (T94b, native_week_summary). Self only — the
 * athlete is the verified session's; there is no id parameter.
 *
 * GET    → { effective, mine, club, customised }
 * PUT    { cardStyle?, imageStyle?, rows?, shareRows?, range?, notifyAt?, notify? } → same shape.
 *        Merged into notification_prefs.weekSummary; the runner's value beats the club default.
 * DELETE → back to the club default (the runner's row is dropped) → same shape.
 */
async function gate(request: Request): Promise<{ denied: Response; athleteId: null } | { denied: null; athleteId: string }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, athleteId: null };
  if (!caller.athleteId) return { denied: NextResponse.json(errorBody(403, 'no athlete', 'forbidden'), { status: 403 }), athleteId: null };
  if (!(await isFeatureEnabled(FEATURE_KEY, caller.athleteId))) {
    return { denied: NextResponse.json(errorBody(404, 'not enabled', 'not_found'), { status: 404 }), athleteId: null };
  }
  return { denied: null, athleteId: caller.athleteId };
}

export async function GET(request: Request) {
  const g = await gate(request);
  if (g.denied) return g.denied;
  const athleteId = g.athleteId;
  const db = createServerClient();
  try {
    const [club, mine] = await Promise.all([readClubDefault(db), readMine(db, athleteId)]);
    return NextResponse.json(settingsView(club, mine), { headers: PRIVATE });
  } catch (err) {
    console.error('[week-summary/settings] read failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function PUT(request: Request) {
  const g = await gate(request);
  if (g.denied) return g.denied;
  const athleteId = g.athleteId;
  const parsed = parseSettingsBody(await readJsonObject(request));
  if (!parsed.ok) return NextResponse.json(errorBody(400, parsed.error), { status: 400 });
  const db = createServerClient();
  try {
    const mine = await writeMine(db, athleteId, parsed.value);
    return NextResponse.json(settingsView(await readClubDefault(db), mine), { headers: PRIVATE });
  } catch (err) {
    console.error('[week-summary/settings] write failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const g = await gate(request);
  if (g.denied) return g.denied;
  const athleteId = g.athleteId;
  const db = createServerClient();
  try {
    await writeMine(db, athleteId, null);
    return NextResponse.json(settingsView(await readClubDefault(db), null), { headers: PRIVATE });
  } catch (err) {
    console.error('[week-summary/settings] reset failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
