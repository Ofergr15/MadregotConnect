import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { topErrors, windowDays, type StoredGroupRow } from '@/lib/observability/error-groups';

export const dynamic = 'force-dynamic';

/**
 * ניהול ← שגיאות השרת (task 261): the server's top error groups of the last N days.
 *   GET ?days=7 (1–30) → { ready, days[], total, groups: TopError[] }
 * Rows hold an error's SHAPE only (lib/observability/error-groups.ts) — no person's data.
 * Admins and the super user, like push health.
 */
const MAX_ROWS = 3000;

export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) return NextResponse.json({ error: 'Admin access required', code: 'forbidden' }, { status: 403 });

  const n = Number(new URL(request.url).searchParams.get('days') ?? 7);
  const span = Number.isInteger(n) && n >= 1 && n <= 30 ? n : 7;
  const days = windowDays(span);
  const db = createServerClient();

  const { data, error } = await db.from('server_error_groups')
    .select('fingerprint, day, source, error_name, message, count, first_seen, last_seen, sample_request_id')
    .gte('day', days[0])
    .order('count', { ascending: false })
    .limit(MAX_ROWS);
  if (error) {
    if (isMissingTable(error)) return NextResponse.json({ ready: false, days, total: 0, groups: [] });
    console.error('admin/errors read failed:', error);
    return NextResponse.json({ error: 'Could not read the error groups', code: 'internal' }, { status: 500 });
  }
  const rows = (data || []) as StoredGroupRow[];
  const fps = [...new Set(rows.map((r) => r.fingerprint))].slice(0, 300);
  // A group with a row from before the window is not new.
  const { data: older } = fps.length
    ? await db.from('server_error_groups').select('fingerprint').in('fingerprint', fps).lt('day', days[0]).limit(3000)
    : { data: [] };
  const seenBefore = new Set(((older || []) as { fingerprint: string }[]).map((r) => r.fingerprint));
  const groups = topErrors(rows, days, seenBefore);
  return NextResponse.json({ ready: true, days, total: rows.reduce((s, r) => s + (Number(r.count) || 0), 0), groups });
}
