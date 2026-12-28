import { createServerClient } from '@/lib/supabase/server';
import { json, RAW_BODY_MAX, readJsonBody, patrickWorkerGate, SNAPSHOT_KINDS, SNAPSHOT_MAX_BYTES, SNAPSHOTS_KEPT, type SnapshotKind } from '@/lib/patrick/core';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** POST {kind, payload} — the Mac worker's snapshot. Worker key only. */
export async function POST(request: Request) {
  try {
    const denied = await patrickWorkerGate(request);
    if (denied) return denied;
    const r = await readJsonBody(request, RAW_BODY_MAX);
    if (!r.ok) return r.res;
    const kind = r.body.kind;
    if (typeof kind !== 'string' || !SNAPSHOT_KINDS.includes(kind as SnapshotKind)) return json({ error: 'bad kind' }, 400);
    const payload = r.body.payload;
    if (payload == null || typeof payload !== 'object') return json({ error: 'payload must be an object or array' }, 400);
    if (JSON.stringify(payload).length > SNAPSHOT_MAX_BYTES) return json({ error: 'too large' }, 413);
    const supabase = createServerClient();
    const { error } = await supabase.from('patrick_snapshots').insert({ kind, payload });
    if (error) return json({ error: 'Failed to save', details: error.message }, 500);
    // Keep the latest SNAPSHOTS_KEPT per kind. Best-effort: a failed prune doesn't fail the write.
    const { data: keep } = await supabase.from('patrick_snapshots').select('id').eq('kind', kind)
      .order('id', { ascending: false }).range(SNAPSHOTS_KEPT - 1, SNAPSHOTS_KEPT - 1);
    const floor = Array.isArray(keep) ? (keep[0] as { id?: number } | undefined)?.id : undefined;
    if (typeof floor === 'number') await supabase.from('patrick_snapshots').delete().eq('kind', kind).lt('id', floor);
    return json({ ok: true });
  } catch (error: unknown) {
    console.error('patrick/worker/snapshot', errorCode(error));
    return json({ error: 'Failed to save' }, 500);
  }
}
