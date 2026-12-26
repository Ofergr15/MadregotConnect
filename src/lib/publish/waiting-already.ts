import type { createServerClient } from '@/lib/supabase/server';
import { targetKey } from './earlier-try';
import { splitMessage, type AudienceTarget } from './model';

/**
 * A message was put on its hour and the answer was lost, so it is sent again. With the hour still ahead that made a second set
 * of rows, and everybody got it twice; with the hour too close it was told that nothing was sent, and "publish now" did the same.
 * So the sender's own rows for that very hour are read first: the same words and picture, waiting or sent by now (the hour
 * itself may have come). Reads only.
 * The answer: who of the audience has a row (`targetKey`). Null = it could not be read.
 */
export async function waitingAlready(db: ReturnType<typeof createServerClient>, m: {
  email: string; text: string; imageUrl: string | null; targets: AudienceTarget[]; scheduleAt: unknown;
}): Promise<Set<string> | null> {
  const at = typeof m.scheduleAt === 'string' ? Date.parse(m.scheduleAt) : NaN;
  if (Number.isNaN(at)) return new Set(); // not a time: nothing was ever put on it
  try {
    const { data, error } = await db.from('scheduled_notifications').select('title_he, body_he, image_url, audience_type, audience_id')
      .eq('created_by', m.email).eq('kind', 'custom').eq('schedule_type', 'once_at').eq('scheduled_at', new Date(at).toISOString()).in('status', ['scheduled', 'sent']);
    if (error || !data) throw error ?? new Error('no rows answered');
    const { title, body } = splitMessage(m.text);
    const has = new Set((data as Array<{ title_he: string; body_he: string; image_url: string | null } & AudienceTarget>)
      .filter((r) => r.title_he === title && r.body_he === body && (r.image_url ?? null) === m.imageUrl).map(targetKey));
    return new Set(m.targets.map(targetKey).filter((k) => has.has(k)));
  } catch (err) {
    console.error('[publish/message] whether it waits already was not read:', (err as { code?: string; message?: string } | null)?.code ?? (err as Error)?.message ?? '');
    return null;
  }
}
