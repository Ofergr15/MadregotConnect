import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { PRO_WEEK_FEATURE, PRO_WEEKS_TABLE, parseProWeekInput, toRow } from '@/lib/pro/week';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * PUT /api/admin/pro/week { weekStart, focus?, strength?, nutrition? } → { saved: true, weekStart }
 * Staff only (requireStaffCaller). Writes the week's coach sections the native "מקצועי" tab reads
 * from GET /api/pro/week; a section sent as null/absent is hidden. Flag `native_pro_tab` (resolved for
 * the caller; off → 404). Before migration 410 → 503 { code: "unavailable" }.
 * Contract: docs/native-contracts/pro-week.md.
 */
export async function PUT(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await isFeatureEnabled(PRO_WEEK_FEATURE, caller.athleteId, db))) {
      return NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });
    }
    const body = await request.json().catch(() => null);
    const parsed = parseProWeekInput(body);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error, code: 'bad_request' }, { status: 400 });
    const { error } = await db.from(PRO_WEEKS_TABLE)
      .upsert(toRow(parsed.value, caller.athleteId), { onConflict: 'week_start_date' });
    if (error) {
      if (isMissingTable(error)) {
        return NextResponse.json({ error: 'Pro week not available yet', code: 'unavailable' }, { status: 503 });
      }
      throw new Error(`pro_weeks write failed: ${error.message}`);
    }
    return NextResponse.json({ saved: true, weekStart: parsed.value.weekStart });
  } catch (err: unknown) {
    console.error('PUT /api/admin/pro/week error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the week'), { status: 500 });
  }
}
