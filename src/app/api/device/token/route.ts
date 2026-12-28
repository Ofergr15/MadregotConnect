import { createServerClient } from '@/lib/supabase/server';
import { hasWatchSchema, watchNotEnabled, WATCH_TABLES } from '@/lib/watch/schema';
import { canSignAccessTokens, rotateRefreshToken, signAccessToken } from '@/lib/watch/device-auth';
import { devicePatchFrom } from '@/lib/watch/devices';
import { json, readJson, str } from '@/lib/watch/http';

/**
 * POST /api/device/token — refresh token in, short access token (15 min) and the
 * NEXT refresh token out. The presented refresh token is spent; see
 * lib/watch/device-auth.ts for the 120 s retry grace and reuse revocation.
 *
 * It may also carry the device's current state (app version, APNs token,
 * WorkoutKit/HealthKit authorization): scheduler_authorized is what tells the server
 * whether this athlete can be delivered to at all. The iPhone app does not call this
 * today: its push token arrives only with POST /api/device/register.
 */
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const supabase = createServerClient();
  if (!(await hasWatchSchema(supabase))) return watchNotEnabled();

  const body = await readJson(request, 16 * 1024);
  const presented = str(body?.refreshToken, 200);
  if (!body || !presented) return json({ error: 'refreshToken required' }, 400);

  // Before the exchange: a token spent for an answer that cannot be signed would sign the watch out two minutes later.
  if (!canSignAccessTokens()) return json({ error: 'Device credentials unavailable' }, 500);

  const rotated = await rotateRefreshToken(supabase, presented, Date.now(), async (athleteId) => {
    const { data, error } = await supabase.from('athletes').select('status').eq('id', athleteId).maybeSingle();
    if (error) throw error;
    return (data as { status?: string } | null)?.status === 'active';
  });
  if (!rotated.ok) {
    if (rotated.reason === 'inactive') return json({ error: 'Account is not active' }, 403);
    return json({ error: rotated.reason === 'error' ? 'Could not refresh' : `refresh-${rotated.reason}` }, rotated.reason === 'error' ? 500 : 401);
  }

  const access = signAccessToken({ deviceId: rotated.deviceId, athleteId: rotated.athleteId });
  if (!access) return json({ error: 'Device credentials unavailable' }, 500);

  const patch = devicePatchFrom(body);
  await supabase
    .from(WATCH_TABLES.devices)
    .update({ ...patch, last_seen_at: new Date().toISOString() })
    .eq('id', rotated.deviceId);

  return json({ accessToken: access.token, accessTokenExpiresAt: access.expiresAt, refreshToken: rotated.refreshToken });
}
