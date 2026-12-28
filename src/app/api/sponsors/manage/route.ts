import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { eventExists, sponsorErr, sponsorStaffGate } from '@/lib/sponsors/manage-server';
import { CARD_PLACEMENTS, SPONSORS_TABLE, SPONSOR_STAFF_COLS, toStaffSponsor, validSponsorWrite, type SponsorStaffRow } from '@/lib/sponsors/sponsors';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET  /api/sponsors/manage → { sponsors: [StaffSponsor] }   every row, out-of-window included, staff only
// POST /api/sponsors/manage { name, placement, eventId?, tagline?, logoUrl?, link?, activeFrom?, activeUntil?, sortOrder? }
//      → 201 { sponsor }
//
// Set 13.12 B6: staff add sponsors (the member card reads GET /api/sponsors). requireStaff; writes refused
// while viewing-as; flag native_sponsors (off → 404 feature_off); before migration 412 → 503 `unavailable`.
// Contract: docs/native-contracts/sponsors.md.

const unavailable = () => sponsorErr(503, 'unavailable', 'Sponsors are not set up yet');

export async function GET(request: Request) {
  const g = await sponsorStaffGate(request, false);
  if (g.denied) return g.denied;
  try {
    const { data, error } = await g.db.from(SPONSORS_TABLE).select(SPONSOR_STAFF_COLS).in('placement', CARD_PLACEMENTS)
      .order('placement', { ascending: true }).order('sort_order', { ascending: true }).order('created_at', { ascending: true });
    if (error) {
      if (isMissingTable(error)) return unavailable();
      throw error;
    }
    const today = israelToday();
    return NextResponse.json({ sponsors: ((data || []) as SponsorStaffRow[]).map((r) => toStaffSponsor(r, today)) });
  } catch (error) {
    console.error('[sponsors/manage] GET failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load sponsors'), { status: 500 });
  }
}

export async function POST(request: Request) {
  const g = await sponsorStaffGate(request, true);
  if (g.denied) return g.denied;
  const v = validSponsorWrite(await request.json().catch(() => null));
  if (!v.ok) return sponsorErr(400, 'bad_request', 'Invalid sponsor', { fields: v.fields });
  try {
    if (!(await eventExists(g.db, v.value.event_id))) return sponsorErr(400, 'unknown_event', 'No such event', { fields: ['eventId'] });
    const { data, error } = await g.db.from(SPONSORS_TABLE)
      .insert({ ...v.value, created_by: g.caller.athleteId ?? null })
      .select(SPONSOR_STAFF_COLS).single<SponsorStaffRow>();
    if (error) {
      if (isMissingTable(error)) return unavailable();
      throw error;
    }
    return NextResponse.json({ sponsor: toStaffSponsor(data, israelToday()) }, { status: 201 });
  } catch (error) {
    console.error('[sponsors/manage] POST failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to add the sponsor'), { status: 500 });
  }
}
