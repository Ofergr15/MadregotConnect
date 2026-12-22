import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { TRACE_EVENT_KINDS } from '@/lib/bugs/client-events';
import {
  MAX_LIMIT,
  TIMELINE_KINDS,
  WEB_ERROR_KINDS,
  buildTimeline,
  israelDaysOf,
  parseWindow,
  type DiagnosticRow,
  type ServerErrorRow,
  type TraceRow,
} from '@/lib/trace/timeline';

export const dynamic = 'force-dynamic';

/**
 * Tester session trace (TRACE-SPEC §4a): "what did this tester do, on which screen,
 * and which call failed" — one athlete, one window, one ordered timeline.
 *
 *   GET ?athleteId=<uuid>&from=<iso>&to=<iso>&minStatus=400&kinds=api_result,error&limit=500
 *     window: default the last 2 h, at most 24 h
 *   → { ready: {trace, web, diagnostics, serverErrors}, athlete: {id, name}, window: {from, to},
 *       launches: Launch[], items: TimelineItem[], truncated }
 *
 * Owner and admins ONLY (same gate as /api/admin/errors) — not coaches, not the
 * athlete. Reads with the service role; client_events has RLS on and no member
 * policy (migration 459). Every source degrades on its own: a missing table or
 * column (459 not applied yet) sets that `ready` flag false and the rest still answer.
 * server_error_groups holds no athlete id, so its rows only ever appear attached to a
 * failed api_result as "server errors on this route that day (all users)" — see
 * lib/trace/timeline.ts. No third-party secret is stored or called.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROW_CAP = 5_000; // one day of a tester's trace (TRACE_ROWS_PER_DAY)
const TRACE_COLS = 'id, kind, route, message, app_version, created_at, client_at, seq, launch_id, method, status, duration_ms, request_id, build, flags';
const WEB_COLS = 'id, kind, route, message, app_version, created_at';
const DIAG_COLS = 'id, received_at, day, type, app_version, build, exception, signal, termination_reason';
const ERR_COLS = 'fingerprint, day, source, error_name, message, count, first_seen, last_seen, sample_request_id';

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

type Read<T> = { ok: true; rows: T[] } | { ok: false; missing: boolean };

async function read<T>(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<Read<T>> {
  try {
    const { data, error } = await q;
    if (error) return { ok: false, missing: isSchemaMissing(error) };
    return { ok: true, rows: (data || []) as T[] };
  } catch {
    return { ok: false, missing: false };
  }
}

export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) {
    return json({ error: 'Admin access required', code: 'forbidden' }, 403);
  }

  const q = new URL(request.url).searchParams;
  const athleteId = q.get('athleteId');
  if (!athleteId || !UUID.test(athleteId)) return json({ error: 'bad-athlete' }, 400);
  const win = parseWindow(q.get('from'), q.get('to'), Date.now());
  if (!win.ok) return json({ error: win.error }, 400);

  const minRaw = q.get('minStatus');
  const minStatus = minRaw === null || minRaw === '' ? null : Number(minRaw);
  if (minStatus !== null && !(Number.isInteger(minStatus) && minStatus >= 0 && minStatus <= 599)) {
    return json({ error: 'bad-min-status' }, 400);
  }
  const kindsRaw = q.get('kinds');
  const kinds = kindsRaw ? kindsRaw.split(',').map((k) => k.trim()).filter(Boolean) : null;
  if (kinds && kinds.some((k) => !TIMELINE_KINDS.includes(k))) return json({ error: 'bad-kinds' }, 400);
  const limitRaw = Number(q.get('limit') ?? MAX_LIMIT);
  const limit = Number.isInteger(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, MAX_LIMIT) : MAX_LIMIT;

  const db = createServerClient();
  const { from, to } = win;

  const [athlete, trace, web, diags, errors] = await Promise.all([
    db.from('athletes').select('id, name').eq('id', athleteId).maybeSingle(),
    read<TraceRow>(db.from('client_events').select(TRACE_COLS)
      .eq('athlete_id', athleteId).in('kind', [...TRACE_EVENT_KINDS])
      .gte('client_at', from).lte('client_at', to)
      .order('client_at', { ascending: true }).order('seq', { ascending: true })
      .range(0, ROW_CAP - 1)),
    read<TraceRow>(db.from('client_events').select(WEB_COLS)
      .eq('athlete_id', athleteId).in('kind', [...WEB_ERROR_KINDS])
      .gte('created_at', from).lte('created_at', to)
      .order('created_at', { ascending: true })
      .range(0, MAX_LIMIT - 1)),
    read<DiagnosticRow>(db.from('client_diagnostics').select(DIAG_COLS)
      .eq('athlete_id', athleteId)
      .gte('received_at', from).lte('received_at', to)
      .order('received_at', { ascending: true })
      .range(0, MAX_LIMIT - 1)),
    read<ServerErrorRow>(db.from('server_error_groups').select(ERR_COLS)
      .in('day', israelDaysOf(from, to))
      .order('count', { ascending: false })
      .range(0, MAX_LIMIT - 1)),
  ]);

  if (athlete.error && !isSchemaMissing(athlete.error)) return json({ error: 'failed' }, 500);
  if (!athlete.data) return json({ error: 'unknown-athlete' }, 404);

  const timeline = buildTimeline({
    trace: trace.ok ? trace.rows : [],
    web: web.ok ? web.rows : [],
    diagnostics: diags.ok ? diags.rows : [],
    serverErrors: errors.ok ? errors.rows : [],
    minStatus,
    kinds,
    limit,
  });

  const a = athlete.data as { id: string; name: string | null };
  return json({
    ready: { trace: trace.ok, web: web.ok, diagnostics: diags.ok, serverErrors: errors.ok },
    athlete: { id: a.id, name: a.name },
    window: { from, to },
    launches: timeline.launches,
    items: timeline.items,
    truncated: timeline.truncated || (trace.ok && trace.rows.length >= ROW_CAP),
  });
}
