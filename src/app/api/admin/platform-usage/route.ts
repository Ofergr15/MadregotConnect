import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireAdminCaller } from '@/lib/auth/require-admin';
import { enablementRows, isFeatureEnabled } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { loadPlatformUsage } from '@/lib/admin/platform-usage';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

const FEATURE = 'platform_usage_admin' as const;

/**
 * GET /api/admin/platform-usage (Q-197, T-68) — how the club uses the iOS app vs the PWA vs a browser tab.
 *
 *   -> { generatedAt, windows: [1,7,30], platforms: { ios-app|pwa|web|unknown|untagged: { 1d|7d|30d:
 *        { activeAthletes, serverErrors5xx (null = not measured), bugReports } } }, platformColumn, notes }
 *
 * Read-only and aggregate-only: counts, never an athlete id, a name or a message. Admin only (the super user
 * or the `admin` role, off the verified JWT), behind `platform_usage_admin` (default off → 404). The counting
 * rules live in lib/admin/platform-usage.ts.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireAdminCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const on = caller?.athleteId
      ? await isFeatureEnabled(FEATURE, caller.athleteId, db)
      : resolveClubScope(FEATURE, (await enablementRows(FEATURE, db)) ?? []);
    if (!on) return NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });

    const usage = await loadPlatformUsage(db);
    return NextResponse.json(usage, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Platform usage read failed:', error);
    return NextResponse.json(internalErrorBody('Failed to load platform usage'), { status: 500 });
  }
}
