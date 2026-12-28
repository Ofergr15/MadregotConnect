import { createServerClient } from '@/lib/supabase/server';
import { cleanText, json, readJsonBody, requirePatrickOwner } from '@/lib/patrick/core';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** POST {text} — the owner writes to Patrick. Stored as data; nothing executes. */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await requirePatrickOwner(request);
    if (denied) return denied;
    const r = await readJsonBody(request);
    if (!r.ok) return r.res;
    const text = cleanText(r.body.text);
    if (!text) return json({ error: 'text required (1-4000 chars)' }, 400);
    const supabase = createServerClient();
    const { data, error } = await supabase.from('patrick_messages')
      .insert({ dir: 'in', kind: 'text', body: text, status: 'new', created_by: caller.athleteId })
      .select('id, ts, dir, kind, body, status').single();
    if (error) return json({ error: 'Failed to save', details: error.message }, 500);
    return json({ message: data });
  } catch (error: unknown) {
    console.error('patrick/inbox', errorCode(error));
    return json({ error: 'Failed to save' }, 500);
  }
}
