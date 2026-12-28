import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { loadPack, packMembers } from '@/lib/packs/server';
import { countByPack, countedMembers } from '@/lib/packs/counted';
import { internalErrorBody } from '@/lib/api-error';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/packs/mine — the caller's own pack (role 'member') and every pack they lead
 * (role 'leader', migration 215). Names and counts only.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ packs: [] });
    const db = createServerClient();
    const [{ data: me, error: meError }, { data: led, error: ledError }] = await Promise.all([
      db.from('athletes').select('group_id').eq('id', caller.athleteId).maybeSingle(),
      db.from('pack_leaders').select('pack_id').eq('athlete_id', caller.athleteId),
    ]);
    // Not read is not "leads no pack": a leader would become a member. Before migration 215 nobody leads.
    if (meError) throw meError;
    if (ledError && !isSchemaMissing(ledError)) throw ledError;
    const roles = new Map<string, 'leader' | 'member'>();
    if (me?.group_id) roles.set(me.group_id, 'member');
    for (const r of (led || []) as Array<{ pack_id: string }>) roles.set(r.pack_id, 'leader');
    const counted = await countedMembers(db);
    const counts = counted && countByPack(counted);
    const packs = (await Promise.all([...roles].map(async ([id, role]) => {
      const pack = await loadPack(db, id);
      if (!pack) return null;
      const memberCount = counts ? counts.get(id) ?? 0 : (await packMembers(db, id)).length;
      return { id, name: pack.name, groupIndex: pack.groupIndex, role, memberCount };
    }))).filter(Boolean);
    return NextResponse.json({ packs });
  } catch (err: any) {
    console.error('GET /api/packs/mine error:', errorCode(err));
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}
