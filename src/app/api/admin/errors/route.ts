import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { topErrors, windowDays, type StoredGroupRow } from '@/lib/observability/error-groups';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * ניהול ← שגיאות השרת (task 261): the server's top error groups of the last N days.
 *   GET ?days=7 (1–30) → { ready, days[], total, groups: TopError[] }
 * Rows hold an error's SHAPE only (lib/observability/error-groups.ts) — no person's data.
 * Admins and the super user, like push health.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) return NextResponse.json({ error: 'Admin access required', code: 'forbidden' }, { status: 403 });

  const n = Number(new URL(request.url).searchParams.get('days') ?? 7);
  const span = Number.isInteger(n) && n >= 1 && n <= 30 ? n : 7;
  const days = windowDays(span);
  const db = createServerClient();

  let rows: StoredGroupRow[];
  try {
    // Paged (key: fingerprint + day): a `.limit(3000)` was cut at 1000, so `total` was short.
    rows = await fetchAllRows<StoredGroupRow>((from, to) => db.from('server_error_groups')
      .select('fingerprint, day, source, error_name, message, count, first_seen, last_seen, sample_request_id')
      .gte('day', days[0])
      .order('count', { ascending: false }).order('fingerprint').order('day')
      .range(from, to));
  } catch (error) {
    if (isMissingTable(error)) return NextResponse.json({ ready: false, days, total: 0, groups: [] });
    console.error('admin/errors read failed:', errorCode(error));
    return NextResponse.json({ error: 'Could not read the error groups', code: 'internal' }, { status: 500 });
  }
  const fps = [...new Set(rows.map((r) => r.fingerprint))].slice(0, 300);
  // A group with a row from before the window is not new.
  const older = fps.length
    ? await fetchAllRows<{ fingerprint: string }>((from, to) => db.from('server_error_groups').select('fingerprint')
      .in('fingerprint', fps).lt('day', days[0]).order('fingerprint').order('day').range(from, to)).catch(() => [])
    : [];
  const seenBefore = new Set(older.map((r) => r.fingerprint));
  const groups = topErrors(rows, days, seenBefore);
  return NextResponse.json({ ready: true, days, total: rows.reduce((s, r) => s + (Number(r.count) || 0), 0), groups });
}
