// ── Pace band extras (G11): three read-only staff views over the layers of PR #583 ──────────────
//
//   GET /api/pace-band/overrides                 who overrides the club band (packs + trainees)
//   GET /api/pace-band/pack/:id/members          a pack's members, each with their effective band + source
//   GET /api/pace-band/trainee/:id/last-runs     a trainee's last 3 planned runs: old ±10 rule → current band
//
// Flag `pace_band_setting` (off → 404 feature_off), staff only (403 staff_required), no writes. The
// last-runs view also needs the trainee-band line (403 not_your_trainee; ROLE-AUDIT S4, 22.12).
// The route files do the session gate (resolveVerifiedCaller); everything after it is here.
// Scoring reuses the replay's gradeTwice (lib/pace-band/replay.ts) — the same pure path
// GET /api/plan-execution and scripts/replay-pace-band.mts grade with.
// Contract: docs/native-contracts/pace-band-extras.md.

import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { COACH_ID } from '@/lib/constants';
import { ACTIVITY_SELECT, type ActivityRow, type StoredPlanMatch } from '@/lib/plan-execution/resolve';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import {
  DEFAULT_PACE_BAND_SEC, MAX_PACE_BAND_SEC, PACE_BAND_TABLE, bandFrom, isTraineeBandManager, mayWriteTraineeBand, type PaceBandScope,
} from './resolve';
import { gradeTwice, layersFromRows } from './replay';
import { paceBandOn } from './server';
import { bandErr } from './routes';

type Db = ReturnType<typeof createServerClient>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOUNDS = { defaultSecPerKm: DEFAULT_PACE_BAND_SEC, maxSecPerKm: MAX_PACE_BAND_SEC };

/** How many planned runs the before → after view shows. */
export const LAST_RUNS = 3;
/** How far back to look for them: the trainee's newest runs, of which the planned ones are kept. */
const RECENT_WINDOW = 40;

type BandRow = { scope: PaceBandScope; scope_key: string; sec_per_km: number };
type AthleteRow = { id: string; name: string | null; group_id: string | null };

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'he');

/** Flag, then staff. null = go on. */
async function staffRead(db: Db, caller: VerifiedCaller): Promise<Response | null> {
  if (!(await paceBandOn(db))) return bandErr(404, 'feature_off', 'not found');
  if (!caller.isSuperUser && !caller.isStaff) return bandErr(403, 'staff_required');
  return null;
}

/** Every stored layer row. null = the table is not there (416 not pasted). */
async function allBandRows(db: Db): Promise<BandRow[] | null> {
  const { data, error } = await db.from(PACE_BAND_TABLE).select('scope, scope_key, sec_per_km');
  if (error) {
    if (isMissingTable(error)) return null;
    throw new Error(error.message);
  }
  return ((data || []) as BandRow[]).filter((r) => Number.isFinite(Number(r.sec_per_km)));
}

async function rows<T>(label: string, q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(`${label}: ${error.message}`);
  return (data || []) as T[];
}

// ── a. who overrides the club band ──────────────────────────────────────────────────────────

export async function bandOverrides(db: Db, caller: VerifiedCaller): Promise<Response> {
  const pre = await staffRead(db, caller);
  if (pre) return pre;
  const bandRows = await allBandRows(db);
  if (!bandRows) {
    return NextResponse.json({ club: { secPerKm: null }, packs: [], trainees: [], available: false, ...BOUNDS });
  }
  const layers = layersFromRows(bandRows);
  const [groups, athletes] = await Promise.all([
    rows<{ id: string; name: string }>('groups', db.from('groups').select('id, name')),
    rows<AthleteRow>('athletes', db.from('athletes').select('id, name, group_id').eq('coach_id', COACH_ID)),
  ]);
  const packName = new Map(groups.map((g) => [String(g.id), g.name]));
  const memberCount = new Map<string, number>();
  for (const a of athletes) if (a.group_id) memberCount.set(String(a.group_id), (memberCount.get(String(a.group_id)) ?? 0) + 1);

  // A stored row for a pack or athlete that no longer exists is not shown: nobody is graded by it.
  const packs = [...layers.packs]
    .filter(([id]) => packName.has(id))
    .map(([packId, secPerKm]) => ({ packId, name: packName.get(packId)!, secPerKm, members: memberCount.get(packId) ?? 0 }))
    .sort(byName);
  const athleteById = new Map(athletes.map((a) => [String(a.id), a]));
  const trainees = [...layers.trainees]
    .filter(([id]) => athleteById.has(id))
    .map(([athleteId, secPerKm]) => {
      const a = athleteById.get(athleteId)!;
      const packId = a.group_id ? String(a.group_id) : null;
      return { athleteId, name: a.name || athleteId.slice(0, 8), packId, packName: packId ? packName.get(packId) ?? null : null, secPerKm };
    })
    .sort(byName);
  return NextResponse.json({ club: { secPerKm: layers.club }, packs, trainees, available: true, ...BOUNDS });
}

// ── b. a pack's members with their effective band ────────────────────────────────────────────

export async function packMembersBand(db: Db, caller: VerifiedCaller, packId: string): Promise<Response> {
  const pre = await staffRead(db, caller);
  if (pre) return pre;
  if (!UUID_RE.test(packId)) return bandErr(400, 'invalid_pack');
  const { data: pack, error } = await db.from('groups').select('id, name').eq('id', packId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!pack) return bandErr(404, 'not_found');
  const [bandRows, members] = await Promise.all([
    allBandRows(db),
    rows<AthleteRow>('athletes', db.from('athletes').select('id, name, group_id').eq('coach_id', COACH_ID).eq('group_id', packId)),
  ]);
  const layers = bandRows ? layersFromRows(bandRows) : null;
  return NextResponse.json({
    packId,
    name: (pack as { name: string }).name,
    packSecPerKm: layers?.packs.get(packId) ?? null,
    clubSecPerKm: layers?.club ?? null,
    members: members
      .map((a) => {
        const id = String(a.id);
        const band = bandFrom(layers, id, packId);
        return { athleteId: id, name: a.name || id.slice(0, 8), secPerKm: band.secPerKm, source: band.source };
      })
      .sort(byName),
    available: layers !== null,
    ...BOUNDS,
  });
}

// ── c. a trainee's last 3 planned runs: old rule → current band ─────────────────────────────

export async function traineeLastRuns(db: Db, caller: VerifiedCaller, athleteId: string): Promise<Response> {
  const pre = await staffRead(db, caller);
  if (pre) return pre;
  if (!UUID_RE.test(athleteId)) return bandErr(400, 'invalid_athlete');
  const { data: athlete, error } = await db.from('athletes').select('id, name, group_id')
    .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw new Error(error.message);
  if (!athlete) return bandErr(404, 'not_found');
  // ROLE-AUDIT S4: the graded runs are the trainee's coaching record — the same line as writing
  // their band (resolve.ts mayWriteTraineeBand). A club coach or another trainee's coach → 403.
  const coachIds = isTraineeBandManager(caller) ? [] : await coachIdsOf(db, athleteId, undefined, { orThrow: true, unless: caller.athleteId });
  if (!mayWriteTraineeBand(caller, coachIds, athleteId)) return bandErr(403, 'not_your_trainee', 'Not your trainee');
  const a = athlete as AthleteRow;
  const packId = a.group_id ? String(a.group_id) : null;

  const [settings, bandRows, recent] = await Promise.all([
    loadAcademySettings(),
    allBandRows(db),
    rows<ActivityRow>('athlete_activities', db.from('athlete_activities').select(ACTIVITY_SELECT)
      .eq('athlete_id', athleteId).order('start_time', { ascending: false }).limit(RECENT_WINDOW)),
  ]);
  const layers = bandRows ? layersFromRows(bandRows) : null;
  const band = bandFrom(layers, athleteId, packId);

  const matches = recent.length
    ? await rows<StoredPlanMatch>('activity_plan_matches', db.from('activity_plan_matches')
      .select('activity_id, weekly_plan_id, workout_key, group_number').in('activity_id', recent.map((r) => r.id)))
    : [];
  // The newest planned runs only: an unplanned run scores nothing under either band.
  const planned = new Set(matches.map((m) => m.activity_id));
  const last = recent.filter((r) => planned.has(r.id)).slice(0, LAST_RUNS);
  const planIds = [...new Set(matches.filter((m) => last.some((r) => r.id === m.activity_id)).map((m) => m.weekly_plan_id))];
  const plans = planIds.length
    ? await rows<{ id: string; parsed_workouts: unknown }>('weekly_plans', db.from('weekly_plans').select('id, parsed_workouts').in('id', planIds))
    : [];

  const runs = gradeTwice(last, matches, new Map(plans.map((p) => [String(p.id), p.parsed_workouts])), settings.tolerances, () => band)
    .map(({ athleteId: _id, ...run }) => run);
  return NextResponse.json({
    athleteId,
    name: a.name || athleteId.slice(0, 8),
    packId,
    band,
    oldSecPerKm: settings.tolerances.paceSec,
    runs,
    available: layers !== null,
    ...BOUNDS,
  });
}
