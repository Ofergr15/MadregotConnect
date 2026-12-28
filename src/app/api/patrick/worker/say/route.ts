import { createServerClient } from '@/lib/supabase/server';
import { json, pushOwner, readJsonBody, patrickWorkerGate, SAY_PER_MINUTE, validateOut } from '@/lib/patrick/core';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST {kind: text|question|report, body, options?, def?, deadline?, priority?, go?}
 * Patrick speaks to the owner. Questions and P0/go reports push (23:30–07:30 quiet, P0 excepted).
 */
export async function POST(request: Request) {
  try {
    const denied = await patrickWorkerGate(request);
    if (denied) return denied;
    const r = await readJsonBody(request, 16384);
    if (!r.ok) return r.res;
    const m = validateOut(r.body);
    if (typeof m === 'string') return json({ error: m }, 400);
    const supabase = createServerClient();
    // Rate cap: a runaway agent loop must not flood the owner (or the table).
    const { count, error: cErr } = await supabase.from('patrick_messages')
      .select('id', { count: 'exact', head: true })
      .eq('dir', 'out').gte('ts', new Date(Date.now() - 60_000).toISOString());
    if (cErr) return json({ error: 'Failed to read', details: cErr.message }, 500);
    if ((count ?? 0) >= SAY_PER_MINUTE) return json({ error: 'rate limited' }, 429);
    const { data, error } = await supabase.from('patrick_messages')
      .insert({ dir: 'out', kind: m.kind, body: m.body, options: m.options, def: m.def, deadline: m.deadline, status: 'new' })
      .select('id, ts, dir, kind, body, options, def, deadline, status').single();
    if (error) return json({ error: 'Failed to save', details: error.message }, 500);
    await pushOwner(m, (data as { id: number }).id);
    return json({ message: data });
  } catch (error: unknown) {
    console.error('patrick/worker/say', errorCode(error));
    return json({ error: 'Failed to save' }, 500);
  }
}
