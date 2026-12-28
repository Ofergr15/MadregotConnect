import { errorCode } from '@/lib/errors/swallowed';
import { issueRefreshToken, revokeDevice, signAccessToken } from './device-auth';
import { WATCH_TABLES } from './schema';
import { bool, str } from './http';
import type { Db } from './types';

/** Live devices an athlete may hold at once; registering past it retires those without a push token first (see `rank`). */
export const MAX_LIVE_DEVICES = 5;
/** Seen this lately, a device without a push token still counts as in use. For today's app that is the day it registered. */
const IN_USE_MS = 30 * 86_400_000;

export interface DeviceStatePatch {
  app_version?: string | null;
  os_version?: string | null;
  device_name?: string | null;
  apns_token?: string | null;
  scheduler_authorized?: boolean;
  health_authorized?: boolean;
}

/** The device-reported fields a client may set, validated; unknown keys are ignored. */
export function devicePatchFrom(body: Record<string, unknown>): DeviceStatePatch {
  const patch: DeviceStatePatch = {};
  if ('appVersion' in body) patch.app_version = str(body.appVersion, 40);
  if ('osVersion' in body) patch.os_version = str(body.osVersion, 40);
  if ('deviceName' in body) patch.device_name = str(body.deviceName, 80);
  if ('apnsToken' in body) {
    const t = str(body.apnsToken, 200);
    patch.apns_token = t && /^[0-9a-f]{32,200}$/i.test(t) ? t.toLowerCase() : null;
  }
  const sched = bool(body.schedulerAuthorized);
  if (sched !== undefined) patch.scheduler_authorized = sched;
  const health = bool(body.healthAuthorized);
  if (health !== undefined) patch.health_authorized = health;
  return patch;
}

/**
 * One phone, one member: whoever registers this push token now has the phone in hand, so a live row of somebody else with the
 * same token is a sign-out that never arrived, and that person's notices would land here. The token is compared exactly.
 * The installation id alone ends nothing of somebody else's: it is copied to another phone with a backup, and whoever knew it
 * could silence its owner. With another token there is nothing to end: the old token no longer reaches this phone.
 * There is one APNs environment per server (APNS_ENV) and no column for it, so the same table is the same environment.
 * Never throws and never stops the registration: what failed is only logged, and the next registration tries again.
 */
async function endOthersOnThisPhone(db: Db, athleteId: string, apnsToken: string | null | undefined, now: number): Promise<void> {
  if (!apnsToken) return;
  try {
    const { data, error } = await db
      .from(WATCH_TABLES.devices)
      .select('id, athlete_id')
      .eq('apns_token', apnsToken)
      .is('revoked_at', null);
    let failed = error ? 1 : 0;
    for (const d of (data || []) as Array<{ id: string; athlete_id: string }>) {
      if (d.athlete_id !== athleteId && !(await revokeDevice(db, d.id, now))) failed++;
    }
    if (failed) console.error('[device/register] another member may still be live on this phone', { failed });
  } catch (e) {
    console.error('[device/register] another member may still be live on this phone', errorCode(e));
  }
}

export interface Registration {
  deviceId: string;
  refreshToken: string;
  accessToken: string;
  accessTokenExpiresAt: string;
}

export async function registerDevice(
  db: Db,
  athleteId: string,
  body: Record<string, unknown>,
  now = Date.now(),
): Promise<Registration | { error: string; status: number }> {
  if (body.platform !== undefined && body.platform !== 'ios') return { error: 'unsupported-platform', status: 400 };
  const installationId = str(body.installationId, 100);
  if (!installationId) return { error: 'installationId required', status: 400 };
  const at = new Date(now).toISOString();

  // Re-installing (or re-signing-in on) the same app instance replaces its old
  // registration instead of stacking a second one. The old one ends only when the new one is complete: a failure on the way
  // leaves the phone with its notifications. Read before the insert, so two registrations at once never end each other.
  const { data: same } = await db
    .from(WATCH_TABLES.devices)
    .select('id')
    .eq('athlete_id', athleteId)
    .eq('installation_id', installationId)
    .is('revoked_at', null);

  const patch = devicePatchFrom(body);
  const { data: created, error } = await db
    .from(WATCH_TABLES.devices)
    .insert({
      athlete_id: athleteId,
      platform: 'ios',
      installation_id: installationId,
      last_seen_at: at,
      ...patch,
    })
    .select('id')
    .single();
  if (error || !created) return { error: 'Could not register device', status: 500 };
  const deviceId = (created as { id: string }).id;

  const refresh = await issueRefreshToken(db, deviceId, now);
  const access = signAccessToken({ deviceId, athleteId }, now);
  if (!refresh || !access) {
    await db.from(WATCH_TABLES.devices).update({ revoked_at: at }).eq('id', deviceId);
    return { error: 'Device credentials unavailable', status: 500 };
  }

  // Until here both are live with one push token, and the sender takes one row for a token (lib/push.ts).
  for (const d of (same || []) as Array<{ id: string }>) {
    await db.from(WATCH_TABLES.devices).update({ revoked_at: at }).eq('id', d.id);
    await db.from(WATCH_TABLES.tokens).update({ revoked_at: at }).eq('device_id', d.id).is('revoked_at', null);
  }

  await endOthersOnThisPhone(db, athleteId, patch.apns_token, now);

  // Keep MAX_LIVE_DEVICES: one that can still get a notification first, then one seen lately, then the newest.
  const { data: live } = await db
    .from(WATCH_TABLES.devices)
    .select('id, created_at, apns_token, last_seen_at')
    .eq('athlete_id', athleteId)
    .is('revoked_at', null)
    .order('created_at', { ascending: false });
  // The one just created is kept whatever the clock says.
  const rest = ((live || []) as Array<{ id: string; apns_token: string | null; last_seen_at: string | null }>).filter((d) => d.id !== deviceId);
  const inUse = (d: (typeof rest)[number]) => !!d.last_seen_at && now - Date.parse(d.last_seen_at) <= IN_USE_MS;
  const rank = (d: (typeof rest)[number]) => (d.apns_token ? 0 : inUse(d) ? 1 : 2);
  const others = [0, 1, 2].flatMap((n) => rest.filter((d) => rank(d) === n)).map((d) => d.id);
  const extra = others.slice(MAX_LIVE_DEVICES - 1);
  for (const id of extra) {
    await db.from(WATCH_TABLES.devices).update({ revoked_at: at }).eq('id', id);
    await db.from(WATCH_TABLES.tokens).update({ revoked_at: at }).eq('device_id', id).is('revoked_at', null);
  }

  return { deviceId, refreshToken: refresh.token, accessToken: access.token, accessTokenExpiresAt: access.expiresAt };
}

/** A live device that can receive a native (APNs) push. */
export interface NativePushDevice {
  id: string;
  athlete_id: string;
  apns_token: string;
}

/**
 * The live, push-capable devices of these athletes: not revoked, with a stored APNs token.
 * Empty (never an error) when migration 138 isn't applied or the read fails — native push is
 * additive to web push and must never break a send.
 */
export async function nativeDevicesForAthletes(db: Db, athleteIds: string[]): Promise<NativePushDevice[]> {
  if (athleteIds.length === 0) return [];
  try {
    const { data, error } = await db
      .from(WATCH_TABLES.devices)
      .select('id, athlete_id, apns_token')
      .in('athlete_id', athleteIds)
      .is('revoked_at', null)
      .not('apns_token', 'is', null);
    if (error || !data) return [];
    return (data as NativePushDevice[]).filter((d) => !!d.apns_token);
  } catch {
    return [];
  }
}

/**
 * Clear these push tokens so they are not tried again. The device row itself stays, and gets no notification until the app
 * registers again (POST /api/device/register): it does not do that at every launch. Nothing calls this today: the sender clears
 * a dead token itself, by the time in Apple's answer (lib/push.ts). Best effort.
 */
export async function clearApnsTokens(db: Db, deviceIds: string[]): Promise<void> {
  if (deviceIds.length === 0) return;
  try {
    await db.from(WATCH_TABLES.devices).update({ apns_token: null }).in('id', deviceIds);
  } catch {
    /* evidence of a dead token is not a reason to fail the send */
  }
}
