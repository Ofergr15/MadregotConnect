import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { createRateLimiter } from '@/lib/academy/intake';
import { readCappedJson } from '@/lib/public-sinks';
import {
  CLIENT_EVENTS_MAX_BYTES,
  TRACE_EVENT_KINDS,
  TRACE_POSTS_PER_MINUTE,
  TRACE_ROWS_PER_DAY,
  hasTraceKinds,
  sanitiseEvents,
  sanitiseTraceEvents,
} from '@/lib/bugs/client-events';

export const dynamic = 'force-dynamic';

/**
 * The one door the browser (and, for testers, the iOS app) has into
 * `client_events` — see migration 118 for what the table is for, migration 459
 * for the trace columns, and `lib/bugs/client-events.ts` for the rules of the wire.
 *
 * ── WHY THIS DOES NOT WIDEN ANYTHING ────────────────────────────────────────
 *
 * It is a write-only funnel into one debugging table. There is no GET: the
 * readers are the nightly detector pass (detector kinds) and the staff
 * session-trace route (trace kinds, owner + admin), both with the service role,
 * so nothing here gives a caller a way to read anything — not their own
 * events, and certainly not anybody else's.
 *
 * The session is required, and the athlete is taken from it. That means a crash
 * on the LOGIN page is not reported, which is a real gap and the right trade: the
 * alternative is an endpoint that accepts writes from anybody on the internet, on
 * a public URL, for a 25-person club. The five detectors this feeds are all about
 * signed-in use of the app anyway.
 *
 * Detector kinds: it always answers 200 with a count, including when it stored
 * nothing. The web reporter must never retry, never queue, and never surface a
 * failure to an athlete — a bug reporter that produces its own visible errors is
 * worse than no bug reporter, and one that retries turns a bad deploy into a flood.
 *
 * Trace kinds (TRACE-SPEC T1): stored ONLY when `native_trace` resolves on for the
 * caller (cached 60 s per athlete); otherwise dropped silently. 20 trace POSTs a
 * minute and 5,000 trace rows a day per athlete; over either → 200
 * `{stored: 0, limited: true}` so the client drops the batch instead of retrying.
 * The body is capped at 64 KB for everyone: over it → 413 `payload_too_large`
 * (the web reporter's largest batch is ~15 KB, so its behaviour does not change).
 *
 *   POST { events: [...] } → 200 { stored, dropped, limited?, storageMissing? } | 413
 */

const allowTracePost = createRateLimiter(TRACE_POSTS_PER_MINUTE, 60_000);

const FLAG_TTL_MS = 60_000;
const flagCache = new Map<string, { on: boolean; at: number }>();

async function traceEnabled(athleteId: string, nowMs: number): Promise<boolean> {
  const hit = flagCache.get(athleteId);
  if (hit && nowMs - hit.at < FLAG_TTL_MS) return hit.on;
  const on = await isFeatureEnabled('native_trace', athleteId).catch(() => false);
  flagCache.set(athleteId, { on, at: nowMs });
  if (flagCache.size > 2000) {
    for (const [k, v] of flagCache) if (nowMs - v.at >= FLAG_TTL_MS) flagCache.delete(k);
  }
  return on;
}

function postedCount(body: unknown): number {
  const raw = Array.isArray(body) ? body : (body as { events?: unknown })?.events;
  return Array.isArray(raw) ? raw.length : 0;
}

export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const read = await readCappedJson(request, CLIENT_EVENTS_MAX_BYTES);
    if (!read.ok) {
      if (read.reason === 'too_large') {
        return NextResponse.json({ stored: 0, error: 'payload_too_large' }, { status: 413 });
      }
      return NextResponse.json({ stored: 0 });
    }
    const body = read.body;
    const posted = postedCount(body);
    const nowMs = Date.now();
    const supabase = createServerClient();

    let stored = 0;
    let storageMissing = false;
    let limited = false;

    // Detector kinds: exactly as before.
    const events = sanitiseEvents(body);
    if (events.length) {
      const { error } = await supabase
        .from('client_events')
        .insert(events.map(e => ({ ...e, athlete_id: caller.athleteId })));
      // A missing table (migration 118 unapplied) is reported as stored: 0 rather
      // than as a 500. The client cannot do anything about it either way, and a 500
      // here would show up in the app's own error reporting as a bug of its own.
      if (error) storageMissing = true;
      else stored += events.length;
    }

    // Trace kinds: cohort first (off = silent drop), then the two caps.
    if (caller.athleteId && hasTraceKinds(body) && (await traceEnabled(caller.athleteId, nowMs))) {
      let trace = sanitiseTraceEvents(body, nowMs);
      if (trace.length && !allowTracePost(caller.athleteId, nowMs)) {
        limited = true;
        trace = [];
      }
      if (trace.length) {
        const since = new Date(nowMs - 86_400_000).toISOString();
        const { count, error: countError } = await supabase
          .from('client_events')
          .select('id', { count: 'exact', head: true })
          .eq('athlete_id', caller.athleteId)
          .in('kind', [...TRACE_EVENT_KINDS])
          .gte('created_at', since);
        // A failed count is not a licence to write unbounded: treat it as full.
        const room = countError ? 0 : Math.max(0, TRACE_ROWS_PER_DAY - (count ?? 0));
        if (room < trace.length) limited = true;
        trace = trace.slice(0, room);
      }
      if (trace.length) {
        const { error } = await supabase
          .from('client_events')
          .insert(trace.map(e => ({ ...e, athlete_id: caller.athleteId })));
        // Migration 459 unapplied (no trace columns): same stance as 118.
        if (error) storageMissing = true;
        else stored += trace.length;
      }
    }

    const out: Record<string, unknown> = { stored, dropped: Math.max(0, posted - stored) };
    if (limited) out.limited = true;
    if (storageMissing) out.storageMissing = true;
    return NextResponse.json(out);
  } catch {
    return NextResponse.json({ stored: 0 });
  }
}
