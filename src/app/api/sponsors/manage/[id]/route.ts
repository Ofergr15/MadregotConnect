import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { eventExists, sponsorErr, sponsorStaffGate, writeOf } from '@/lib/sponsors/manage-server';
import { CARD_PLACEMENTS, SPONSORS_TABLE, SPONSOR_STAFF_COLS, isSponsorId, toStaffSponsor, validSponsorWrite, type SponsorStaffRow } from '@/lib/sponsors/sponsors';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// PATCH  /api/sponsors/manage/:id { any POST field } → { sponsor }   absent = unchanged, null clears an optional
// DELETE /api/sponsors/manage/:id → 204
//
// Set 13.12 B6: staff edit / remove a sponsor. requireStaff; refused while viewing-as; flag native_sponsors
// (off → 404 feature_off); unknown id → 404 not_found; before migration 412 → 503 `unavailable`.
// Contract: docs/native-contracts/sponsors.md.

type Ctx = { params: Promise<{ id: string }> };
const unavailable = () => sponsorErr(503, 'unavailable', 'Sponsors are not set up yet');

async function readRow(db: Parameters<typeof eventExists>[0], id: string): Promise<SponsorStaffRow | null | 'unavailable'> {
  const { data, error } = await db.from(SPONSORS_TABLE).select(SPONSOR_STAFF_COLS).eq('id', id).in('placement', CARD_PLACEMENTS).maybeSingle<SponsorStaffRow>();
  if (error) {
    if (isMissingTable(error)) return 'unavailable';
    throw error;
  }
  return data ?? null;
}

export async function PATCH(request: Request, ctx: Ctx) {
  const g = await sponsorStaffGate(request, true);
  if (g.denied) return g.denied;
  const { id } = await ctx.params;
  if (!isSponsorId(id)) return sponsorErr(404, 'not_found', 'Not found');
  const body = await request.json().catch(() => null);
  try {
    const row = await readRow(g.db, id);
    if (row === 'unavailable') return unavailable();
    if (!row) return sponsorErr(404, 'not_found', 'Not found');
    const v = validSponsorWrite(body, writeOf(row));
    if (!v.ok) return sponsorErr(400, 'bad_request', 'Invalid sponsor', { fields: v.fields });
    if (v.value.event_id !== row.event_id && !(await eventExists(g.db, v.value.event_id))) {
      return sponsorErr(400, 'unknown_event', 'No such event', { fields: ['eventId'] });
    }
    const { data, error } = await g.db.from(SPONSORS_TABLE)
      .update({ ...v.value, updated_at: new Date().toISOString() }).eq('id', id)
      .select(SPONSOR_STAFF_COLS).single<SponsorStaffRow>();
    if (error) throw error;
    return NextResponse.json({ sponsor: toStaffSponsor(data, israelToday()) });
  } catch (error) {
    console.error('[sponsors/manage/:id] PATCH failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save the sponsor'), { status: 500 });
  }
}

export async function DELETE(request: Request, ctx: Ctx) {
  const g = await sponsorStaffGate(request, true);
  if (g.denied) return g.denied;
  const { id } = await ctx.params;
  if (!isSponsorId(id)) return sponsorErr(404, 'not_found', 'Not found');
  try {
    const row = await readRow(g.db, id);
    if (row === 'unavailable') return unavailable();
    if (!row) return sponsorErr(404, 'not_found', 'Not found');
    const { error } = await g.db.from(SPONSORS_TABLE).delete().eq('id', id);
    if (error) throw error;
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error('[sponsors/manage/:id] DELETE failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to remove the sponsor'), { status: 500 });
  }
}
