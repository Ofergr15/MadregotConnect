import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { createRateLimiter } from '@/lib/academy/intake';
import { parseOfficialBody } from '@/lib/race-live/official-manual';
import { applyOfficialRows, loadOfficialContext, previewOutcome } from '@/lib/race-live/official-manual-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * Race day, staff only (verified JWT): official chip times pasted by hand (round 17, native "תוצאות רשמיות").
 *   POST { rows: [{ bib, time "H:MM:SS", line? }], dryRun: boolean }
 *   dryRun=true  → the preview: per row the matched runner (our normalised bib, exactly one entry), parsed seconds,
 *                  the stored finish + source, change / unchanged / rejected (+ reason). Writes nothing.
 *   dryRun=false → the same plan, and every `change` row written through recordOfficialResult — the official
 *                  results job's own write path (finish at the staff-entry rank, finisher card, ledger). Idempotent:
 *                  a second apply finds every row `unchanged` and writes nothing. Audited (migration 399).
 * Errors (stable `code`): bad_request 400, payload_too_large 413, staff_required 403, not_found 404,
 * not_valencia_marathon 409, rate_limited 429, internal 500.
 */
const allow = createRateLimiter(20, 60_000);

export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!allow(`official:${caller.athleteId ?? caller.email}`)) {
    return NextResponse.json({ error: 'too many requests, try again in a minute', code: 'rate_limited' }, { status: 429 });
  }
  const parsed = parseOfficialBody(await request.json().catch(() => null));
  if ('error' in parsed) return NextResponse.json(parsed, { status: parsed.code === 'payload_too_large' ? 413 : 400 });
  try {
    const db = createServerClient();
    const ctx = await loadOfficialContext(db, eventId);
    if (!ctx.ok) return NextResponse.json({ error: ctx.error, code: ctx.code }, { status: ctx.status });
    const out = parsed.dryRun
      ? previewOutcome(eventId, parsed.rows, ctx)
      : await applyOfficialRows(db, eventId, parsed.rows, ctx, caller.athleteId);
    return NextResponse.json(out);
  } catch (error: unknown) {
    console.error('race official results failed', eventId, errorCode(error));
    return NextResponse.json(internalErrorBody('save failed'), { status: 500 });
  }
}
