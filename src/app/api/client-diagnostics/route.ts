import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { createRateLimiter } from '@/lib/academy/intake';
import { readCappedJson } from '@/lib/public-sinks';
import { MAX_BODY_BYTES, diagnosticRows } from '@/lib/client-diagnostics/payload';

export const dynamic = 'force-dynamic';

// POST /api/client-diagnostics — native crash / hang / CPU / disk-write / launch diagnostics (r17 item 9).
//
//   Bearer <member session> + { v: 1, kind: 'diagnostic', app, build, os, device, day, diagnostics: [...] }
//     202 { accepted: n }                 rows stored in client_diagnostics (migration 402)
//     400 bad-body | bad-shape | unsupported-kind | no-diagnostics
//     403 view-as (a staff member viewing as someone files nothing under that member) | no-athlete
//     404 while `native_crash_reports` is off for the caller (checked before the body is read)
//     413 over 32 KB · 429 more than 20 posts an hour from one athlete · 503 table missing (402 not applied)
//
// The athlete id comes from the verified session only. Every body field is allowlisted and pattern-checked
// (lib/client-diagnostics/payload.ts); nothing personal is stored beyond the athlete id. No third-party SDK.

/** MetricKit delivers at most one diagnostic payload per crash (iOS 15+) plus a daily batch. */
const allowFromAthlete = createRateLimiter(20, 60 * 60_000);
const json = (body: unknown, status = 200) => NextResponse.json(body, { status });

export async function POST(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return json({ error: 'view-as' }, 403);
  if (!caller.athleteId) return json({ error: 'no-athlete' }, 403);
  if (!(await isFeatureEnabled('native_crash_reports', caller.athleteId).catch(() => false))) {
    return json({ error: 'Not available' }, 404);
  }
  if (!allowFromAthlete(caller.athleteId)) return json({ error: 'too-many' }, 429);

  const read = await readCappedJson(request, MAX_BODY_BYTES);
  if (!read.ok) return json({ error: read.reason === 'too_large' ? 'too-large' : 'bad-body' }, read.reason === 'too_large' ? 413 : 400);
  const parsed = diagnosticRows(read.body, caller.athleteId);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const { error } = await createServerClient().from('client_diagnostics').insert(parsed.rows);
  if (error) {
    if ((error as { code?: string }).code === '42P01') return json({ error: 'not-ready' }, 503);
    console.error('[client-diagnostics] insert failed:', error.message);
    return json({ error: 'failed' }, 500);
  }
  return json({ accepted: parsed.rows.length }, 202);
}
