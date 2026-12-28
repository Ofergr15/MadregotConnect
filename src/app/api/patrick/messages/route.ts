import { createServerClient } from '@/lib/supabase/server';
import { json, requirePatrickOwner } from '@/lib/patrick/core';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** GET ?since=<id> — chat rows after an id (max 200). Admin-only. */
export async function GET(request: Request) {
  try {
    const { denied } = await requirePatrickOwner(request);
    if (denied) return denied;
    const sinceRaw = new URL(request.url).searchParams.get('since') || '0';
    if (!/^\d{1,15}$/.test(sinceRaw)) return json({ error: 'bad since' }, 400);
    const supabase = createServerClient();
    const { data, error } = await supabase
      .from('patrick_messages')
      .select('id, ts, dir, kind, body, options, def, deadline, answer, answered_at, status')
      .gt('id', Number(sinceRaw)).order('id', { ascending: true }).limit(200);
    if (error) return json({ error: 'Failed to read messages', details: error.message }, 500);
    return json({ messages: data ?? [] });
  } catch (error: unknown) {
    console.error('patrick/messages', errorCode(error));
    return json({ error: 'Failed to read messages' }, 500);
  }
}
