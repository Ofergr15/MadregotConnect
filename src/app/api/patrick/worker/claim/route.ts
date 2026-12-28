import { createServerClient } from '@/lib/supabase/server';
import { json, patrickWorkerGate } from '@/lib/patrick/core';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

async function claim(request: Request, mark: boolean) {
  try {
    const denied = await patrickWorkerGate(request);
    if (denied) return denied;
    const supabase = createServerClient();
    const { data, error } = await supabase.from('patrick_messages')
      .select('id, ts, kind, body').eq('dir', 'in').eq('status', 'new')
      .order('id', { ascending: true }).limit(50);
    if (error) return json({ error: 'Failed to read', details: error.message }, 500);
    const rows = (data ?? []) as Array<{ id: number }>;
    if (!mark || rows.length === 0) return json({ messages: rows });
    // Only rows still 'new' flip, and only those are handed over — a second worker gets none.
    const { data: claimed, error: upErr } = await supabase.from('patrick_messages')
      .update({ status: 'claimed' }).in('id', rows.map((x) => x.id)).eq('status', 'new')
      .select('id, ts, kind, body');
    if (upErr) return json({ error: 'Failed to claim', details: upErr.message }, 500);
    return json({ messages: claimed ?? [] });
  } catch (error: unknown) {
    console.error('patrick/worker/claim', errorCode(error));
    return json({ error: 'Failed to claim' }, 500);
  }
}

/** GET — peek at the owner's new messages. POST — claim them (status → claimed). */
export const GET = (request: Request) => claim(request, false);
export const POST = (request: Request) => claim(request, true);
