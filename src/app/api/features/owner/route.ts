import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { CLUB_SCOPE_ID, FEATURES, OFFERED_FEATURE_KEYS, resolveFeature } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE, athleteFacts } from '@/lib/features/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { EnablementRow } from '@/lib/features/flags';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/features/owner → the owner's "הפיצ'רים שלי" board (owner 12.12): every key in FEATURES but the closed ones (CLOSED_FEATURES) with
//   { key, label, defaultEnabled, club: true|false|null, mine: true|false|null, effective }
//   `club` is the club-scope row, `mine` the owner's own athlete row (null = no row), `effective` what he
//   sees today after most-specific-wins. Super user only — everyone else 403, view-as included (the
//   session resolver drops isSuperUser while viewing as). Writes go through PUT
//   /api/features/{key}/enablements, where club + own-row scopes are super-user only (mayToggle).
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  const headers = { 'Cache-Control': 'private, no-store' };
  if (denied) { denied.headers.set('Cache-Control', 'private, no-store'); return denied; }
  if (!caller.isSuperUser || caller.viewingAsBy || !caller.athleteId) {
    return NextResponse.json({ error: 'forbidden', code: 'owner_only' }, { status: 403, headers });
  }
  try {
    const db = createServerClient();
    const me = caller.athleteId;
    // Only rows that can apply to the owner: every non-athlete row plus his own athlete rows. Reading
    // every athlete row of 265 keys would pass Supabase's silent 1000-row cap.
    const [read, facts] = await Promise.all([
      db.from(ENABLEMENTS_TABLE).select('feature, scope_type, scope_id, enabled, set_by, set_at')
        .or(`scope_type.neq.athlete,scope_id.eq.${me}`).limit(5000),
      athleteFacts(me, db),
    ]);
    if (read.error && !isMissingTable(read.error)) {
      return NextResponse.json({ error: 'Failed to read', code: 'read_failed', details: read.error.message }, { status: 500, headers });
    }
    const rows = (read.data || []) as EnablementRow[];
    const features = OFFERED_FEATURE_KEYS.map((key) => {
      const own = rows.filter((r) => r.feature === key);
      const club = own.find((r) => r.scope_type === 'club' && r.scope_id === CLUB_SCOPE_ID);
      const mine = own.find((r) => r.scope_type === 'athlete' && r.scope_id === me);
      return {
        key,
        label: FEATURES[key].label,
        defaultEnabled: FEATURES[key].defaultEnabled,
        club: club ? !!club.enabled : null,
        mine: mine ? !!mine.enabled : null,
        effective: resolveFeature(key, own, facts ?? { id: me }).enabled,
      };
    });
    return NextResponse.json({ athleteId: me, features, migrationPending: read.error ? true : false }, { headers });
  } catch (error: any) {
    console.error('[features/owner] GET failed', errorCode(error));
    return NextResponse.json({ error: error?.message || 'Failed' }, { status: 500, headers });
  }
}
