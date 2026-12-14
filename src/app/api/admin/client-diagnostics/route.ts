import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { DIAGNOSTIC_TYPES, LIST_COLUMNS, toItem } from '@/lib/client-diagnostics/payload';

export const dynamic = 'force-dynamic';

// GET /api/admin/client-diagnostics — the native crash reports, newest first, staff only (r17 item 9).
//
//   ?page=0&limit=50 (max 100) &type=crash|hang|cpu|diskWrite|launch &app=2.42.0 &athleteId=<uuid>
//   -> { items: DiagnosticItem[], page, limit, hasMore }
//
// Reads client_diagnostics (migration 402) with the service role. Staff see the athlete id (to ask the
// member "what were you doing?"), never anything else personal — none is stored.

const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function int(raw: string | null, fallback: number, min: number, max: number): number {
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export async function GET(request: Request) {
  const { denied } = await requireStaffCaller(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  const page = int(q.get('page'), 0, 0, 10_000);
  const limit = int(q.get('limit'), 50, 1, 100);
  const type = q.get('type');
  const app = q.get('app');
  const athleteId = q.get('athleteId');
  if (type && !(DIAGNOSTIC_TYPES as readonly string[]).includes(type)) return json({ error: 'bad-type' }, 400);
  if (app && !VERSION.test(app)) return json({ error: 'bad-app' }, 400);
  if (athleteId && !UUID.test(athleteId)) return json({ error: 'bad-athlete' }, 400);

  let query = createServerClient().from('client_diagnostics').select(LIST_COLUMNS)
    .order('received_at', { ascending: false }).order('id', { ascending: false });
  if (type) query = query.eq('type', type);
  if (app) query = query.eq('app_version', app);
  if (athleteId) query = query.eq('athlete_id', athleteId);
  // One extra row tells whether there is a next page, without a count(*).
  const from = page * limit;
  const { data, error } = await query.range(from, from + limit);
  if (error) {
    if ((error as { code?: string }).code === '42P01') return json({ error: 'not-ready' }, 503);
    return json({ error: 'failed' }, 500);
  }
  const rows = (data || []) as unknown as Array<Record<string, unknown>>;
  return json({ items: rows.slice(0, limit).map(toItem), page, limit, hasMore: rows.length > limit });
}
