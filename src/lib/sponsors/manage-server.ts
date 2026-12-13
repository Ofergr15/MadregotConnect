import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { SPONSORS_FEATURE, type SponsorStaffRow, type SponsorWrite } from './sponsors';

/**
 * The staff side of sponsors (set 13.12 B6): /api/sponsors/manage[/:id]. Contract:
 * docs/native-contracts/sponsors.md ("Staff writes").
 *
 * requireStaff (no session 401, non-staff 403 `staff_required`), then writes refused while viewing-as
 * (403 `view_as`), then flag `native_sponsors` resolved like the member read (athlete row, else club
 * scope) — off → 404 `feature_off`. There is no public or member write.
 */

type Db = ReturnType<typeof createServerClient>;

export const sponsorErr = (status: number, code: string, error?: string, extra?: Record<string, unknown>) =>
  NextResponse.json({ error: error ?? code, code, ...extra }, { status });

export async function sponsorStaffGate(request: Request, write: boolean): Promise<{ denied: Response } | { denied: null; caller: VerifiedCaller; db: Db }> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied };
  if (write && caller.viewingAsBy) return { denied: sponsorErr(403, 'view_as', 'Read-only while viewing as someone else') };
  const db = createServerClient();
  const on = caller.athleteId
    ? await isFeatureEnabled(SPONSORS_FEATURE, caller.athleteId, db)
    : resolveClubScope(SPONSORS_FEATURE, (await enablementRows(SPONSORS_FEATURE, db)) ?? []);
  if (!on) return { denied: sponsorErr(404, 'feature_off', 'not found') };
  return { denied: null, caller, db };
}

/** The row's writable columns, for merging a PATCH. */
export function writeOf(r: SponsorStaffRow): SponsorWrite {
  return {
    name: String(r.name ?? ''), tagline: r.tagline ?? null, logo_url: r.logo_url ?? null, link: r.link ?? null,
    placement: r.placement === 'event' ? 'event' : 'home', event_id: r.event_id ?? null,
    active_from: r.active_from ? String(r.active_from).slice(0, 10) : null,
    active_until: r.active_until ? String(r.active_until).slice(0, 10) : null,
    sort_order: r.sort_order ?? 0,
  };
}

/** An event row must point at a real event (the FK would say so as a 500). */
export async function eventExists(db: Db, eventId: string | null): Promise<boolean> {
  if (!eventId) return true;
  const { data, error } = await db.from('events').select('id').eq('id', eventId).maybeSingle();
  if (error) throw error;
  return !!data;
}
