import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { insertIntoWeek, isClubWeek, PACKS, type InsertMode, type Pack } from '@/lib/coach/club-week-tools';
import { pickLibraryWorkout, type LibrarySource, type Thresholds } from '@/lib/coach/club-week-server';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';

export const dynamic = 'force-dynamic';

/** A stored week is ~22 KB; anything far past that is not a week. */
const MAX_BODY_BYTES = 256 * 1024;
const ID_RE = /^[0-9a-zA-Z-]{1,64}$/;
const MIN_T = 120; // 2:00/km
const MAX_T = 900; // 15:00/km

function parseThresholds(raw: unknown): Thresholds | null {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Thresholds = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k === 'all' ? 'all' : (PACKS as readonly number[]).includes(Number(k)) ? (Number(k) as Pack) : null;
    if (key == null) return null;
    if (v == null) { out[key] = undefined; continue; }
    const n = Number(v);
    if (!Number.isFinite(n) || n < MIN_T || n > MAX_T) return null;
    out[key] = Math.round(n);
  }
  return out;
}

// POST /api/coach/club-week/insert
//   { parsed, dayOfWeek: 0-6, source: 'academy' | 'club', entryId, thresholds?: { "1"|"2"|"3"|"all": sec/km }, mode?: 'add' | 'replace' }
//   → { parsed, inserted: [pack|null], skipped: [{ pack, reason }], name }
//
// TP-VS-MADREGOT §2 rank 9 (F-12, "TP #8"): "insert from library" for the club plan builder
// (dashboard/plan/new). PREVIEW ONLY — nothing is written: the builder sends the week it
// holds, gets it back with the library workout in that day, and saves it the way it always
// does (POST / PUT /api/plans, with their own gates and side effects).
//
// Staff only (requireStaffCaller — the same readers as both libraries). The academy book
// gives the canon plus the caller's own shelf; the club library needs its own flag
// (`workout_library`). Behind `club_plan_tools` (off by default): 404 while it is off.
export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('club_plan_tools', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return NextResponse.json({ error: 'body too large' }, { status: 413 });
    let body: Record<string, unknown>;
    try { body = JSON.parse(text || '{}'); } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }

    const dayOfWeek = Number(body.dayOfWeek);
    const source = body.source as LibrarySource;
    const entryId = typeof body.entryId === 'string' ? body.entryId : '';
    const mode: InsertMode = body.mode === 'replace' ? 'replace' : 'add';
    const thresholds = parseThresholds(body.thresholds);
    const parsed = body.parsed ?? { workouts: [] };
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) return NextResponse.json({ error: 'dayOfWeek must be 0-6' }, { status: 400 });
    if (source !== 'academy' && source !== 'club') return NextResponse.json({ error: 'source must be academy or club' }, { status: 400 });
    if (!ID_RE.test(entryId)) return NextResponse.json({ error: 'bad entryId' }, { status: 400 });
    if (!thresholds) return NextResponse.json({ error: 'thresholds must be sec/km (120-900) per pack 1-3 or "all"' }, { status: 400 });
    if (!isClubWeek(parsed) && !(parsed && typeof parsed === 'object' && Object.keys(parsed).length === 0)) {
      return NextResponse.json({ error: 'parsed is not a club week' }, { status: 400 });
    }

    const db = createServerClient();
    const pick = await pickLibraryWorkout(db, { source, entryId, dayOfWeek, thresholds, callerId: caller.athleteId });
    if (!pick.ok) {
      const status = pick.reason === 'not-found' ? 404 : pick.reason === 'library-off' ? 404 : 409;
      return NextResponse.json({ error: pick.reason }, { status });
    }
    if (!Object.keys(pick.workouts).length) {
      return NextResponse.json({ error: 'no-threshold', skipped: pick.skipped }, { status: 422 });
    }
    const out = insertIntoWeek(parsed, { dayOfWeek, workouts: pick.workouts, mode });
    return NextResponse.json({ ...out, skipped: pick.skipped, name: pick.name }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/club-week/insert] failed:', error);
    reportRouteError('coach/club-week/insert', error);
    return NextResponse.json(internalErrorBody('Failed to insert the workout'), { status: 500 });
  }
}
