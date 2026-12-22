import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { assertU21ServerEnv } from '@/lib/u21/env-guard';
import { enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { NO_STORE, tableMissing } from '@/lib/youth/coach-queue-server';
import { UUID_RE, YOUTH_QUEUE_TABLE, parseActionBody } from '@/lib/youth/coach-queue';
import { youthErr } from '@/lib/youth/messages-server';
import { clearYouthCache } from '@/lib/youth/world';
import {
  MARK_ATHLETE_COLUMNS, MARK_REGISTRATION_COLUMNS, consentRow, healthRow, markRefusal, type MarkAthlete, type MarkRegistration,
} from '@/lib/youth/mark';

export const dynamic = 'force-dynamic';

/** Flag `youth_admin_mark` (club scope, default off). A read that cannot answer counts as off. */
async function markOn(db: ReturnType<typeof createServerClient>): Promise<boolean> {
  try {
    const rows = await enablementRows('youth_admin_mark', db as never);
    return rows ? resolveClubScope('youth_admin_mark', rows) : false;
  } catch {
    return false;
  }
}

// POST /api/youth/registrations/{id}/mark { athleteId } — an ADMIN marks the registrant's athlete row as a U21 youth
// (S5). Only from a registration the youth coach approved; parent sign-off + age re-checked on the row; the athlete must
// be the registrant (same email), active, not staff. Writes youth_health, youth_guardian_consent (under 18), then
// athletes.is_youth + role u21. Flag `youth_admin_mark` (404 feature_off). Contract docs/native-contracts/youth-mark.md.
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const env = assertU21ServerEnv();
    if (env.denied) return env.denied;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await markOn(db))) return youthErr(404, 'feature_off', 'not found');
    if (caller.viewingAsBy) return youthErr(403, 'view_as', 'Read-only while viewing as someone else');
    if (!caller.isSuperUser && !hasRole(caller, 'admin')) return youthErr(403, 'admin_only', 'Only an admin marks a youth');

    const { id } = await ctx.params;
    if (!UUID_RE.test(id)) return youthErr(404, 'not_found');
    const body = parseActionBody(await request.json().catch(() => undefined), ['athleteId']);
    const athleteId = body?.athleteId;
    if (!body || typeof athleteId !== 'string' || !UUID_RE.test(athleteId)) return youthErr(400, 'bad_request', 'body: { athleteId }');

    const { data: reg, error: regErr } = await db.from(YOUTH_QUEUE_TABLE).select(MARK_REGISTRATION_COLUMNS).eq('id', id).maybeSingle<MarkRegistration>();
    if (regErr) {
      if (tableMissing(regErr)) return youthErr(503, 'unavailable');
      throw regErr;
    }
    if (!reg) return youthErr(404, 'not_found');

    const { data: athlete, error: athErr } = await db.from('athletes').select(MARK_ATHLETE_COLUMNS).eq('id', athleteId).maybeSingle<MarkAthlete>();
    if (athErr) {
      if (isMissingColumn(athErr, 'is_youth')) return youthErr(503, 'unavailable', 'migration 414 not applied');
      throw athErr;
    }
    if (!athlete) return youthErr(404, 'athlete_not_found');
    if (athlete.is_youth === true) return NextResponse.json({ ok: true, athleteId, already: true }, { headers: NO_STORE });

    const refused = markRefusal(reg, athlete);
    if (refused) return youthErr(409, refused, undefined, undefined, NO_STORE);

    const nowIso = new Date().toISOString();
    const { error: hErr } = await db.from('youth_health').upsert(healthRow(reg, athleteId, nowIso), { onConflict: 'athlete_id' });
    if (hErr) {
      if (tableMissing(hErr)) return youthErr(503, 'unavailable', 'migration 414 not applied');
      throw hErr;
    }
    const consent = consentRow(reg, athleteId, caller.athleteId ?? null);
    if (consent) {
      const { error: cErr } = await db.from('youth_guardian_consent').insert(consent);
      if (cErr) {
        if (tableMissing(cErr)) return youthErr(503, 'unavailable', 'migration 414 not applied');
        throw cErr;
      }
    }
    // Last, and only on a row that is still not youth: the switch the closed world reads.
    const { data: marked, error: mErr } = await db.from('athletes')
      .update({ is_youth: true, role: 'u21' })
      .eq('id', athleteId).eq('is_youth', false)
      .select('id').maybeSingle();
    if (mErr) throw mErr;
    clearYouthCache();
    console.info('[youth/mark] marked', athleteId, 'from registration', id, 'by', caller.athleteId ?? 'super');
    return NextResponse.json({ ok: true, athleteId, already: !marked, consentRecorded: !!consent }, { headers: NO_STORE });
  } catch (error) {
    console.error('[youth/mark] failed:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json(internalErrorBody('Failed to mark'), { status: 500 });
  }
}
