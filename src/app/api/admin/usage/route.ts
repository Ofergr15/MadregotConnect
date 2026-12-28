import { NextResponse } from 'next/server';
import { loadUsage } from '@/lib/admin/usage';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

/**
 * GET /api/admin/usage: who opened the app and the website, and with which version (lib/admin/usage.ts).
 * The super user of the verified session alone: an admin gets 403, and so does a super user while viewing as somebody.
 * Behind `usage_view` (off): 404, asked only after the 403.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser || caller.viewingAsBy) return NextResponse.json({ error: 'forbidden', code: 'owner_only' }, { status: 403, headers });
  if (!(await isFeatureEnabled('usage_view', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found', code: 'feature_off' }, { status: 404, headers });
  }
  try {
    return NextResponse.json(await loadUsage(createServerClient()), { headers });
  } catch (err) {
    console.error('[admin/usage] not read:', errorCode(err));
    return NextResponse.json({ error: 'The usage could not be read', code: 'read_failed' }, { status: 500, headers });
  }
}
