import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { loadPack } from './server';
import { appendLog } from '@/lib/access/grants';
import { youthGroupIds } from '@/lib/youth/coach-role';
import { isStaffRow } from '@/lib/youth/world';

/**
 * An admin assigns / clears a pack leader (set 13.12, native r-pack-leader-empty's staff path, flag
 * `pack_leader_status`). `pack_leaders` (migration 215) is empty in prod; until now the only way in
 * was the SQL editor. Contract docs/native-contracts/packs-leader-assign.md.
 *
 * A pack may have several leaders (the table's key is pack + athlete), so the write is per person:
 * `{ athleteId, leader: true }` adds them (idempotent), `{ athleteId, leader: false }` removes them.
 * The answer is the pack's leaders after the write, names only.
 *
 * The caller is an admin or the super user: the route asks before it calls this.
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
  // Y8: leading a youth group makes a staff account the youth coach (lib/youth/coach-role.ts), so only a
  // staff account can lead it (no adult runner leads minors).
  // A failed youth read counts as a youth group (fails closed).
  const youthGroups = await youthGroupIds(db as never);
  const isYouthGroup = !youthGroups || youthGroups.has(packId);

  const { data: was, error: wasErr } = await db.from('pack_leaders').select('pack_id, athlete_id, created_by, created_at').eq('pack_id', packId).eq('athlete_id', input.athleteId).maybeSingle();
  if (wasErr) {
    if (isSchemaMissing(wasErr)) return err(503, 'unavailable', 'pack_leaders is not there yet (migration 215)');
    throw new Error(wasErr.message);
  }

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
  // A right that changed with no line about it is not kept: the row goes back to what it was.
  if (!!was !== input.leader) {
    try {
      await logLeaderChange(db, caller, input.athleteId, pack.name, input.leader);
    } catch (e) {
      const back = input.leader
        ? await db.from('pack_leaders').delete().eq('pack_id', packId).eq('athlete_id', input.athleteId)
        : await db.from('pack_leaders').upsert(was as never, { onConflict: 'pack_id,athlete_id' });
      console.error('pack leader change not logged:', e, back.error ? 'and NOT put back' : 'put back', back.error ?? '');
      return err(500, 'not_logged', 'Failed to update the pack leaders');
    }
  }
  const leaders = await readLeaders(db, packId);
  return NextResponse.json({ pack: { id: pack.id, name: pack.name, groupIndex: pack.groupIndex }, leaders: leaders ?? [] });
}

/** One line in the permissions log (הרשאות, admins only): who, when, whom, which pack, before and after. */
async function logLeaderChange(db: Db, caller: VerifiedCaller, athleteId: string, packName: string, leader: boolean): Promise<void> {
  const ids = [athleteId, ...(caller.athleteId ? [caller.athleteId] : [])];
  const { data } = await db.from('athletes').select('id, name').in('id', ids);
  const name = (id: string | null) => ((data || []) as Array<{ id: string; name: string | null }>).find((a) => a.id === id)?.name ?? null;
  const word = (on: boolean) => (on ? 'מוביל' : 'לא מוביל');
  await appendLog(db, {
    by: caller.athleteId ?? null, byName: name(caller.athleteId) ?? caller.email ?? null, athleteId, name: name(athleteId),
    what: `${leader ? '+' : '−'} מוביל דבוקה · ${packName} (לפני: ${word(!leader)}, אחרי: ${word(leader)})`,
  });
}
