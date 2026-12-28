import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireApprover } from '@/lib/auth/require-approver';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// workoutHour = the team workout's start time (Israel), admin-editable. Drives
// the pre-workout RSVP cutoff (RSVP hides once the workout has passed).
const DEFAULT = { teamDays: [2, 5], dayBefore: { enabled: true, hour: 8 }, eveningBefore: { enabled: true, hour: 18 }, workoutHour: 18 };

// Memoised for the same reason as the tab matrix: one `app_settings` row, edited
// by an admin a few times a year, and read on every dashboard load by four
// separate components (the dashboard itself, AttendanceConfirmCard, the control
// room, ProfileOverview) — measured at a flat ~310 ms per call, all of it
// Supabase round trip. Cleared by this file's own PUT, which is the only writer,
// so the admin editing the reminder times sees their change immediately, on that instance.
// Another instance may hold the old answer for the rest of the 30 s, and an editor opened on it
// saves the old times back. So whoever may save (canApprove, the PUT's own gate) is always
// answered from the database; everybody else shares the memo.
// Module-private rather than an exported helper: Next rejects exports from a
// route file that aren't methods or known config fields.
const MEMO_TTL_MS = 30_000;
// A read that failed is not an answer: before 12.12 it came back as 200 + DEFAULT, and an
// editor that loaded those default times and saved would overwrite the club's real ones.
// Fixed text — never the database's own message.
const READ_FAILED = 'Could not read the reminder config';
const BAD_CONFIG = 'Invalid reminder config';
let memo: { config: typeof DEFAULT; expires: number } | null = null;

// GET is member-gated (owner 03.12, CLAUDE.md "Recorded exposure change"): every reader is a
// signed-in screen (useApi / apiHeaders send the bearer; native WeekToday + the reminder
// editor too). Checked before the memo and outside the try, so neither a warm memo nor the
// catch's 503 answers an anonymous caller.
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    if (!caller.canApprove && memo && memo.expires > Date.now()) {
      return NextResponse.json({ config: memo.config });
    }

    const supabase = createServerClient();
    const { data, error } = await supabase.from('app_settings').select('value').eq('key', 'reminder_config').maybeSingle();
    if (error) {
      console.error('[reminder-config] read failed', errorCode(error));
      return NextResponse.json(errorBody(503, READ_FAILED, 'unavailable'), { status: 503 });
    }
    // No row, or a row that does not parse: the club has no config of its own, so DEFAULT
    // is the honest answer (and safe to memoise).
    let cfg = DEFAULT;
    try { cfg = { ...DEFAULT, ...JSON.parse(data?.value || '') }; } catch { /* default */ }
    memo = { config: cfg, expires: Date.now() + MEMO_TTL_MS };
    return NextResponse.json({ config: cfg });
  } catch (err) {
    console.error('[reminder-config] read threw', errorCode(err));
    return NextResponse.json(errorBody(503, READ_FAILED, 'unavailable'), { status: 503 });
  }
}

const isHour = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 23;
const isSlot = (v: unknown) =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
  && typeof (v as { enabled?: unknown }).enabled === 'boolean' && isHour((v as { hour?: unknown }).hour);

// The PUT body's `config`, checked field by field. Every field is optional (the store is the
// object as handed, and older callers send a subset), but a field that is present must have
// the right type. Unknown keys are dropped rather than persisted. Null = reject.
function parseConfig(v: unknown): Record<string, unknown> | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const c = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (c.teamDays !== undefined) {
    const d = c.teamDays;
    if (!Array.isArray(d) || d.length > 7 || !d.every((x) => Number.isInteger(x) && x >= 0 && x <= 6)) return null;
    if (new Set(d).size !== d.length) return null;
    out.teamDays = d;
  }
  for (const k of ['dayBefore', 'eveningBefore'] as const) {
    if (c[k] === undefined) continue;
    if (!isSlot(c[k])) return null;
    const s = c[k] as { enabled: boolean; hour: number };
    out[k] = { enabled: s.enabled, hour: s.hour };
  }
  if (c.workoutHour !== undefined) {
    if (!isHour(c.workoutHour)) return null;
    out.workoutHour = c.workoutHour;
  }
  if (c.location !== undefined) {
    if (typeof c.location !== 'string' || c.location.length > 200) return null;
    out.location = c.location;
  }
  return out;
}

export async function PUT(request: Request) {
  try {
    const { denied } = await requireApprover(request);
    if (denied) return denied;

    let body: unknown;
    try { body = await request.json(); } catch { body = null; }
    const config = parseConfig((body as { config?: unknown } | null)?.config);
    if (!config) return NextResponse.json(errorBody(400, BAD_CONFIG, 'bad_request'), { status: 400 });

    const supabase = createServerClient();
    const { error } = await supabase
      .from('app_settings')
      .upsert({ key: 'reminder_config', value: JSON.stringify(config), updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;

    memo = null;

    return NextResponse.json({ config });
  } catch (err: unknown) {
    console.error('[reminder-config] save failed', errorCode(err));
    return NextResponse.json(errorBody(500, 'Could not save the reminder config', 'internal'), { status: 500 });
  }
}
