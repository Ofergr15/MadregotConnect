import { createServerClient } from '@/lib/supabase/server';
import { checkAnswer, json, readJsonBody, requirePatrickOwner } from '@/lib/patrick/core';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** POST {id, option} — answer one of Patrick's questions. Option must be offered; once only. */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await requirePatrickOwner(request);
    if (denied) return denied;
    const r = await readJsonBody(request);
    if (!r.ok) return r.res;
    const id = r.body.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return json({ error: 'bad id' }, 400);
    const supabase = createServerClient();
    const { data: row, error } = await supabase.from('patrick_messages')
      .select('id, kind, dir, options, answer').eq('id', id).maybeSingle();
    if (error) return json({ error: 'Failed to read', details: error.message }, 500);
    const bad = checkAnswer(row as never, r.body.option);
    if (bad) return json({ error: bad }, bad === 'already answered' ? 409 : 400);
    const option = r.body.option as string;
    // Conditional on answer IS NULL, so two taps race to one winner.
    const { data: won, error: upErr } = await supabase.from('patrick_messages')
      .update({ answer: option, answered_at: new Date().toISOString(), status: 'answered' })
      .eq('id', id).is('answer', null).select('id');
    if (upErr) return json({ error: 'Failed to save', details: upErr.message }, 500);
    if (!Array.isArray(won) || won.length === 0) return json({ error: 'already answered' }, 409);
    const { data: msg, error: insErr } = await supabase.from('patrick_messages')
      .insert({ dir: 'in', kind: 'answer', body: `answer to #${id}: ${option}`.slice(0, 4000), status: 'new', created_by: caller.athleteId })
      .select('id, ts, dir, kind, body, status').single();
    if (insErr) return json({ error: 'Failed to save', details: insErr.message }, 500);
    return json({ ok: true, message: msg });
  } catch (error: unknown) {
    console.error('patrick/answer', errorCode(error));
    return json({ error: 'Failed to save' }, 500);
  }
}
