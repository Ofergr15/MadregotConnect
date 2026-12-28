import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';

/**
 * The member's own practice check-in (task 189, migration 352) — TODAY only, Israel date,
 * always as the verified caller (no athleteId in the body, ever).
 *
 * GET    → { date, checkedIn, checkedInAt }
 * POST   → check in (idempotent: a second tap keeps the first time)
 * DELETE → undo today's check-in
 *
 * A claim, not the record: the coach's mark (PUT /api/attendance/presence) is what counts,
 * and the staff view GET /api/attendance/checkins shows both. Before 352: 503 on writes,
 * `migrationPending` on GET.
 */
async function me(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { res: denied } as const;
  if (!caller.athleteId) return { res: NextResponse.json({ error: 'member account required', code: 'forbidden' }, { status: 403 }) } as const;
  return { res: null, caller, athleteId: caller.athleteId } as const;
}
const pending = () => NextResponse.json({ error: 'check-in table missing — migration 352 not applied', code: 'unavailable' }, { status: 503 });

export async function GET(request: Request) {
  const m = await me(request);
  if (m.res) return m.res;
  const date = israelToday();
  const { data, error } = await createServerClient().from('practice_checkins').select('checked_in_at')
    .eq('athlete_id', m.athleteId).eq('session_date', date).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return NextResponse.json({ date, checkedIn: false, checkedInAt: null, migrationPending: true });
    return NextResponse.json({ error: 'Failed to load check-in', code: 'internal' }, { status: 500 });
  }
  const at = (data as { checked_in_at?: string } | null)?.checked_in_at ?? null;
  return NextResponse.json({ date, checkedIn: !!at, checkedInAt: at });
}

export async function POST(request: Request) {
  const m = await me(request);
  if (m.res) return m.res;
  if (m.caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'forbidden' }, { status: 403 });
  const db = createServerClient();
  const date = israelToday();
  const { data: athlete, error: notRead } = await db.from('athletes').select('group_id, status').eq('id', m.athleteId).maybeSingle();
  if (notRead) return NextResponse.json({ error: 'not saved, try again', code: 'internal' }, { status: 500 });
  const a = athlete as { group_id?: string | null; status?: string | null } | null;
  if (!a || (a.status && a.status !== 'active')) return NextResponse.json({ error: 'active members only', code: 'forbidden' }, { status: 403 });
  // ignoreDuplicates: a second tap keeps the first check-in time.
  const { error } = await db.from('practice_checkins').upsert(
    { athlete_id: m.athleteId, session_date: date, group_id: a.group_id ?? null },
    { onConflict: 'athlete_id,session_date', ignoreDuplicates: true },
  );
  if (error) {
    if (isMissingTable(error)) return pending();
    return NextResponse.json({ error: 'Failed to check in', code: 'internal' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, date, checkedIn: true });
}

export async function DELETE(request: Request) {
  const m = await me(request);
  if (m.res) return m.res;
  if (m.caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'forbidden' }, { status: 403 });
  const date = israelToday();
  const { error } = await createServerClient().from('practice_checkins').delete()
    .eq('athlete_id', m.athleteId).eq('session_date', date);
  if (error) {
    if (isMissingTable(error)) return pending();
    return NextResponse.json({ error: 'Failed to undo check-in', code: 'internal' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, date, checkedIn: false });
}
