// The bodies of /api/pace-band* (flag `pace_band_setting`, migration 416). The route files do the
// session gate (resolveVerifiedCaller); everything after it — flag, view-as, who may write which
// layer, validation — is here, so every door answers the same codes.
// Contract: docs/native-contracts/pace-band.md.

import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { mayActFor, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { packLeaderIds } from '@/lib/packs/server';
import { COACH_ID } from '@/lib/constants';
import {
  DEFAULT_PACE_BAND_SEC, MAX_PACE_BAND_SEC, isTraineeBandManager, mayWriteClubBand, mayWritePackBand, mayWriteTraineeBand,
  parseBandBody, type PaceBandScope,
} from './resolve';
import { effectiveBand, paceBandOn, readBandLayers, writeBandLayer } from './server';

type Db = ReturnType<typeof createServerClient>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const bandErr = (status: number, code: string, error?: string) =>
  NextResponse.json({ error: error ?? code, code }, { status });

const BOUNDS = { defaultSecPerKm: DEFAULT_PACE_BAND_SEC, maxSecPerKm: MAX_PACE_BAND_SEC };

/** null when the request may go on; otherwise the answer. */
async function preflight(db: Db, caller: VerifiedCaller, write: boolean): Promise<Response | null> {
  if (!(await paceBandOn(db))) return bandErr(404, 'feature_off', 'not found');
  if (write && caller.viewingAsBy) return bandErr(403, 'view_as', 'Read-only while viewing as someone else');
  return null;
}

/** GET /api/pace-band[?athleteId=] — the band that applies to a runner, and where it came from. */
export async function getEffectiveBand(db: Db, caller: VerifiedCaller, athleteIdParam: string | null): Promise<Response> {
  const pre = await preflight(db, caller, false);
  if (pre) return pre;
  const athleteId = athleteIdParam || caller.athleteId;
  if (!athleteId) return bandErr(400, 'athlete_required', 'athleteId is required');
  if (!UUID_RE.test(athleteId)) return bandErr(400, 'invalid_athlete');
  // Your own band, or staff. A teammate's band is not secret, but it says how tightly a coach grades
  // them — the same line /api/plan-execution draws for the score.
  if (!mayActFor(caller, athleteId)) return bandErr(403, 'forbidden');
  const { data: athlete } = await db.from('athletes').select('id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (!athlete) return bandErr(404, 'not_found');
  const e = await effectiveBand(db, athleteId);
  return NextResponse.json({
    athleteId,
    secPerKm: e.band.secPerKm,
    source: e.band.source,
    packId: e.packId,
    layers: e.layers,
    available: e.available,
    ...BOUNDS,
  });
}

async function layerValue(db: Db, scope: PaceBandScope, key: string): Promise<{ value: number | null; available: boolean }> {
  const layers = await readBandLayers(db, scope === 'pack' ? [key] : [], scope === 'trainee' ? [key] : []);
  if (!layers) return { value: null, available: false };
  const value = scope === 'club' ? layers.club : scope === 'pack' ? layers.packs.get(key) ?? null : layers.trainees.get(key) ?? null;
  return { value, available: true };
}

async function put(db: Db, caller: VerifiedCaller, scope: PaceBandScope, key: string, body: unknown): Promise<Response> {
  const parsed = parseBandBody(body);
  if (!parsed) return bandErr(400, 'invalid_band', `secPerKm must be a whole number 0..${MAX_PACE_BAND_SEC}, or null to clear`);
  const r = await writeBandLayer(db, scope, key, parsed.secPerKm, caller.athleteId);
  if (r === 'unavailable') return bandErr(503, 'unavailable', 'migration 416 is not applied');
  return NextResponse.json({ scope, ...(scope === 'club' ? {} : { id: key }), secPerKm: parsed.secPerKm, ...BOUNDS });
}

// ── club (admin) ──────────────────────────────────────────────────────────────────────────────

export async function clubBand(db: Db, caller: VerifiedCaller, method: 'GET' | 'PUT', body?: unknown): Promise<Response> {
  const pre = await preflight(db, caller, method === 'PUT');
  if (pre) return pre;
  if (method === 'GET') {
    if (!caller.isSuperUser && !caller.isStaff) return bandErr(403, 'staff_required');
    const v = await layerValue(db, 'club', 'club');
    return NextResponse.json({ scope: 'club', secPerKm: v.value, available: v.available, ...BOUNDS });
  }
  if (!mayWriteClubBand(caller)) return bandErr(403, 'admin_required', 'Only an admin sets the club band');
  return put(db, caller, 'club', 'club', body);
}

// ── pack (that pack's leader, or staff) ──────────────────────────────────────────────────────

export async function packBand(db: Db, caller: VerifiedCaller, packId: string, method: 'GET' | 'PUT', body?: unknown): Promise<Response> {
  const pre = await preflight(db, caller, method === 'PUT');
  if (pre) return pre;
  if (!UUID_RE.test(packId)) return bandErr(400, 'invalid_pack');
  const leaders = caller.isSuperUser || caller.isStaff ? [] : await packLeaderIds(db, packId);
  if (!mayWritePackBand(caller, leaders)) return bandErr(403, 'forbidden', 'Only this pack\'s leader or staff');
  const { data: pack } = await db.from('groups').select('id, name').eq('id', packId).maybeSingle();
  if (!pack) return bandErr(404, 'not_found');
  if (method === 'GET') {
    const [v, club] = await Promise.all([layerValue(db, 'pack', packId), layerValue(db, 'club', 'club')]);
    return NextResponse.json({ scope: 'pack', id: packId, name: pack.name, secPerKm: v.value, clubSecPerKm: club.value, available: v.available, ...BOUNDS });
  }
  return put(db, caller, 'pack', packId, body);
}

// ── trainee (their academy coach, or the academy manager line) ──────────────────────────────────────────────────────────

export async function traineeBand(db: Db, caller: VerifiedCaller, athleteId: string, body: unknown): Promise<Response> {
  const pre = await preflight(db, caller, true);
  if (pre) return pre;
  if (!UUID_RE.test(athleteId)) return bandErr(400, 'invalid_athlete');
  // Runners — a pack leader included — never reach the coach lookup.
  if (!caller.isSuperUser && !caller.isStaff) return bandErr(403, 'staff_required');
  const { data: athlete } = await db.from('athletes').select('id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (!athlete) return bandErr(404, 'not_found');
  // ROLE-AUDIT S4: a club coach is staff but not this trainee's coach → 403 (lib/pace-band/resolve.ts).
  const coachIds = isTraineeBandManager(caller) ? [] : await coachIdsOf(db, athleteId, undefined, { orThrow: true, unless: caller.athleteId });
  if (!mayWriteTraineeBand(caller, coachIds, athleteId)) return bandErr(403, 'not_your_trainee', 'Not your trainee');
  return put(db, caller, 'trainee', athleteId, body);
}

