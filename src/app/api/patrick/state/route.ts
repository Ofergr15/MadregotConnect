import { createServerClient } from '@/lib/supabase/server';
import { json, requirePatrickOwner, SNAPSHOT_KINDS } from '@/lib/patrick/core';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** GET — the latest snapshot of each kind (queue / team / report). Admin-only. */
export async function GET(request: Request) {
  try {
    const { denied } = await requirePatrickOwner(request);
    if (denied) return denied;
    const supabase = createServerClient();
    const out: Record<string, { ts: string; payload: unknown } | null> = {};
    for (const kind of SNAPSHOT_KINDS) {
      const { data, error } = await supabase
        .from('patrick_snapshots').select('ts, payload').eq('kind', kind)
        .order('ts', { ascending: false }).limit(1).maybeSingle();
      if (error) return json({ error: 'Failed to read snapshots', details: error.message }, 500);
      out[kind] = (data as { ts: string; payload: unknown } | null) ?? null;
    }
    return json(out);
  } catch (error: unknown) {
    console.error('patrick/state', errorCode(error));
    return json({ error: 'Failed to read state' }, 500);
  }
}
