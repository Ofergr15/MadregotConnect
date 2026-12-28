import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { SPONSORS_FEATURE, SPONSORS_TABLE, parsePlacement, toSponsors, type SponsorRow } from '@/lib/sponsors/sponsors';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/sponsors?placement=home | event&eventId=<uuid> → { sponsors: [{ id, name, tagline, logoUrl, link }] }
 *
 * Roi 12.12 item 18: the sponsor card on the club home and on an event page. Any verified member
 * (resolveVerifiedCaller); flag `native_sponsors` (default off → 404 feature_off), resolved for the
 * caller's athlete row, club scope for a staff account without one. Empty list = no card. Before
 * migration 412 the table is missing and the answer is the same empty list. Contract:
 * docs/native-contracts/sponsors.md.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    const on = caller.athleteId
      ? await isFeatureEnabled(SPONSORS_FEATURE, caller.athleteId, db)
      : resolveClubScope(SPONSORS_FEATURE, (await enablementRows(SPONSORS_FEATURE, db)) ?? []);
    if (!on) return NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });

    const parsed = parsePlacement(new URL(request.url).searchParams);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error, code: 'bad_request' }, { status: 400 });
    const p = parsed.value;

    let q = db.from(SPONSORS_TABLE)
      .select('id, name, tagline, logo_url, link, active_from, active_until, sort_order, created_at')
      .eq('placement', p.placement);
    if (p.placement === 'event') q = q.eq('event_id', p.eventId);
    const { data, error } = await q;
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ sponsors: [] });
      console.error('GET /api/sponsors read failed:', errorCode(error));
      return NextResponse.json(internalErrorBody('Failed to load sponsors'), { status: 500 });
    }
    return NextResponse.json({ sponsors: toSponsors((data || []) as SponsorRow[], israelToday()) });
  } catch (err: unknown) {
    console.error('GET /api/sponsors error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load sponsors'), { status: 500 });
  }
}
