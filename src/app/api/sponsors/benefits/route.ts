import { apiError } from '@/lib/api-error';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { errorCode } from '@/lib/errors/swallowed';
import { answer } from '@/lib/file-library/gate';
import { sponsorsFor } from '@/lib/sponsors/club-server';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/sponsors/benefits → { sponsors: [{ id, name, logoUrl, kind, texts }] } — open sponsors with a text for the one who asks, and that
 * text only. Under 21, waiting to be approved, or in no audience: an empty list. Not read = 503 and nothing is shown. Behind
 * `club_sponsor_benefits` (off = 404). Contract: docs/native-contracts/sponsors.md.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  const { rows, failed } = await readClubEnablementRows(['club_sponsor_benefits'], db);
  if (failed) return apiError(503, 'Not available now');
  if (!resolveClubScope('club_sponsor_benefits', rows ?? [])) return Response.json({ error: 'not found', code: 'feature_off' }, { status: 404 });
  try {
    return answer({ sponsors: await sponsorsFor(db, caller) });
  } catch (err) {
    console.error('GET /api/sponsors/benefits failed:', errorCode(err));
    return apiError(503, 'Not available now');
  }
}
