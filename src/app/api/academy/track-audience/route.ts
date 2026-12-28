import { NextResponse } from 'next/server';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { trackAudienceCounts, trackAudienceOn } from '@/lib/academy/track-audience-server';
import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/track-audience — how many a message to one track would reach, and how many it would miss; academy manager
 * only, numbers and no names. 404 while `academy_track_audience` is off.
 */
export async function GET(request: Request) {
  const { denied } = await requireAcademyManager(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    if (!(await trackAudienceOn(db))) return NextResponse.json({ error: 'off', code: 'not_found' }, { status: 404 });
    return NextResponse.json(await trackAudienceCounts(db), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('academy track audience not read:', errorCode(err));
    return NextResponse.json({ error: 'not read', code: 'unavailable' }, { status: 503 });
  }
}
