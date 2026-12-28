import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { normalizeSettings, type AcademySettings } from '@/lib/academy/settings';
import { readAcademySettings } from '@/lib/academy/settings-server';
import { isAcademyManager, requireAcademyManager } from '@/lib/academy/pairing-server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** Said instead of the defaults (R3-13): whoever sees the defaults here saves them over the club's own. */
function readFailed(error: unknown): NextResponse {
  console.error('Academy settings read error:', errorCode(error));
  return NextResponse.json({ error: 'Failed to load settings', code: 'settings_read_failed' }, { status: 500 });
}

/** `missedStreak` may be changed only where `academy_missed_streak` is on for this manager; anybody else's save leaves it as it is. */
const mayChangeMissedStreak = (athleteId: string | null) => isFeatureEnabled('academy_missed_streak', athleteId).catch(() => false);

/**
 * GET /api/academy/settings → the coach's academy settings (defaults if unset).
 *
 * Staff only, and the report's recipient addresses for the manager only (launch BL9 / N8b):
 * the route was anonymous, so anyone could read the weekly report's email list.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  let settings: AcademySettings;
  try { settings = await readAcademySettings(); } catch (error) { return readFailed(error); }
  if (isAcademyManager(caller)) return NextResponse.json({ settings });
  return NextResponse.json({ settings: { ...settings, report: { ...settings.report, recipients: [] } } });
}

/** PUT /api/academy/settings — upsert the settings blob. A field that was not sent keeps its saved value. */
export async function PUT(request: Request) {
  try {
    // The manager's: these settings grade every coach's trainees, and the tab
    // that edits them is the manager's alone.
    const { denied, caller } = await requireAcademyManager(request);
    if (denied) return denied;

    const body = await request.json();
    const sent = body?.settings ?? body ?? {};
    let stored: AcademySettings;
    try { stored = await readAcademySettings(); } catch (error) { return readFailed(error); }
    const mayStreak = await mayChangeMissedStreak(caller.athleteId);
    const settings = normalizeSettings({
      ...stored, ...sent,
      tolerances: { ...stored.tolerances, ...sent.tolerances },
      report: { ...stored.report, ...sent.report },
      missedStreak: mayStreak ? { ...stored.missedStreak, ...sent.missedStreak } : stored.missedStreak,
    });

    const supabase = createServerClient();
    const { error } = await supabase
      .from('academy_settings')
      .upsert({ coach_id: COACH_ID, settings, updated_at: new Date().toISOString() }, { onConflict: 'coach_id' });

    if (error) {
      console.error('Academy settings PUT error:', errorCode(error));
      return NextResponse.json({ error: 'Failed to save settings' }, { status: 500 });
    }
    return NextResponse.json({ settings });
  } catch (error: any) {
    console.error('Academy settings PUT error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to save settings' }, { status: 500 });
  }
}
