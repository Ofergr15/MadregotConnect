import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { loadPack } from './server';
import { hasRole } from '@/lib/auth/roles';
import { youthGroupIds } from '@/lib/youth/coach-role';
import { isStaffRow } from '@/lib/youth/world';

/**
 * Staff assign / clear a pack leader (set 13.12, native r-pack-leader-empty's staff path, flag
 * `pack_leader_status`). `pack_leaders` (migration 215) is empty in prod; until now the only way in
 * was the SQL editor. Contract docs/native-contracts/packs-leader-assign.md.
 *
 * A pack may have several leaders (the table's key is pack + athlete), so the write is per person:
 * `{ athleteId, leader: true }` adds them (idempotent), `{ athleteId, leader: false }` removes them.
 * The answer is the pack's leaders after the write, names only.
 */

type Db = ReturnType<typeof createServerClient>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const err = (status: number, code: string, error?: string) =>
  NextResponse.json({ error: error ?? code, code }, { status });

export function parseAssign(body: unknown): { athleteId: string; leader: boolean } | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.athleteId !== 'string' || !UUID_RE.test(b.athleteId) || typeof b.leader !== 'boolean') return null;
  return { athleteId: b.athleteId, leader: b.leader };
}

export interface LeaderOut { athleteId: string; name: string; inPack: boolean }

/** The pack's leaders, by name. `inPack` = they run in this pack (a leader from another pack is allowed, and shown). */
export async function readLeaders(db: Db, packId: string): Promise<LeaderOut[] | null> {
  const { data, error } = await db.from('pack_leaders').select('athlete_id').eq('pack_id', packId);
  if (error) {
    if (isSchemaMissing(error)) return null;
    throw new Error(error.message);
  }
  const ids = ((data || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id);
  if (ids.length === 0) return [];
  const { data: people, error: pErr } = await db.from('athletes').select('id, name, group_id').in('id', ids);
  if (pErr) throw new Error(pErr.message);
  const byId = new Map(((people || []) as Array<{ id: string; name: string | null; group_id: string | null }>).map((p) => [p.id, p]));
  return ids
    .map((id) => ({ athleteId: id, name: byId.get(id)?.name || '', inPack: byId.get(id)?.group_id === packId }))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));
}

/**
 * GET: the pack's leaders, the same body the POST answers after a write. No such pack is 404; a missing `pack_leaders` (migration 215) is 503 like the POST.
 */
export async function listLeaders(db: Db, packId: string): Promise<Response> {
  if (!UUID_RE.test(packId)) return err(404, 'not_found', 'No such pack');
  const pack = await loadPack(db as never, packId);
  if (!pack) return err(404, 'not_found', 'No such pack');
  const leaders = await readLeaders(db, packId);
  if (leaders === null) return err(503, 'unavailable', 'pack_leaders is not there yet (migration 215)');
  return NextResponse.json({ pack: { id: pack.id, name: pack.name, groupIndex: pack.groupIndex }, leaders });
}

export async function assignLeader(db: Db, caller: VerifiedCaller, packId: string, body: unknown): Promise<Response> {
  if (!UUID_RE.test(packId)) return err(404, 'not_found', 'No such pack');
  const input = parseAssign(body);
  if (!input) return err(400, 'bad_request', 'Body must be { athleteId: uuid, leader: boolean }');
  const pack = await loadPack(db as never, packId);
  if (!pack) return err(404, 'not_found', 'No such pack');
  // Y8: leading a youth group makes a staff account the youth coach (lib/youth/coach-role.ts), so only an
  // admin changes its leaders, and only a staff account can lead it (no adult runner leads minors).
  // A failed youth read counts as a youth group (fails closed).
  const youthGroups = await youthGroupIds(db as never);
  const isYouthGroup = !youthGroups || youthGroups.has(packId);
  if (isYouthGroup && !caller.isSuperUser && !hasRole(caller, 'admin')) return err(403, 'admin_only', 'Only an admin sets the youth coach');

  if (input.leader) {
    // The role columns only for a youth group: every other pack reads exactly what it did before.
    const { data: a } = await db.from('athletes').select(isYouthGroup ? 'id, status, coach_id, role, extra_roles' : 'id, status, coach_id').eq('id', input.athleteId)
      .maybeSingle<{ id: string; status: string | null; coach_id: string | null; role?: string | null; extra_roles?: string[] | null }>();
    // Only an active member of this club can lead; anyone else is the same 400.
    if (!a || a.coach_id !== COACH_ID || (a.status ?? 'active') !== 'active') return err(400, 'invalid_athlete', 'Not an active club member');
    if (isYouthGroup && !isStaffRow(a)) return err(400, 'youth_group_staff_only', 'A youth group is led by a staff account only');
    const { error } = await db.from('pack_leaders')
      .upsert({ pack_id: packId, athlete_id: input.athleteId, created_by: caller.athleteId }, { onConflict: 'pack_id,athlete_id', ignoreDuplicates: true });
    if (error) {
      if (isSchemaMissing(error)) return err(503, 'unavailable', 'pack_leaders is not there yet (migration 215)');
      throw new Error(error.message);
    }
  } else {
    const { error } = await db.from('pack_leaders').delete().eq('pack_id', packId).eq('athlete_id', input.athleteId);
    if (error) {
      if (isSchemaMissing(error)) return err(503, 'unavailable', 'pack_leaders is not there yet (migration 215)');
      throw new Error(error.message);
    }
  }
  const leaders = await readLeaders(db, packId);
  return NextResponse.json({ pack: { id: pack.id, name: pack.name, groupIndex: pack.groupIndex }, leaders: leaders ?? [] });
}
