import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

/** What the caller read is not what stands any more, and somebody else's change would be lost. Nothing was written. */
export class ChangedMeanwhile extends Error {
  constructor(readonly stands?: unknown) { super('changed meanwhile'); }
}

/**
 * One change to one app_settings row that several people write. It is written only while it is still the row that was
 * read; when somebody saved in between, `change` runs again on theirs. `change` may throw (ChangedMeanwhile): nothing
 * is written then. `fallback`: no row yet, or a value that is not JSON.
 */
export async function changeSetting<T>(supabase: Db, key: string, fallback: T, change: (now: T) => unknown): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const { data: row, error } = await supabase.from('app_settings').select('value, updated_at').eq('key', key).maybeSingle();
    if (error) throw error;
    const value = JSON.stringify(change(parsed(row?.value, fallback)));
    // Never the stamp that was read, even within one millisecond: it is what tells the two saves apart.
    const updated_at = new Date(Math.max(Date.now(), (Date.parse(row?.updated_at ?? '') || 0) + 1)).toISOString();
    if (!row) {
      const { error: insertError } = await supabase.from('app_settings').insert({ key, value, updated_at });
      if (!insertError) return;
      if (insertError.code !== '23505') throw insertError;
      continue;
    }
    const write = supabase.from('app_settings').update({ value, updated_at }).eq('key', key);
    const { data: won, error: writeError } = await (row.updated_at ? write.eq('updated_at', row.updated_at) : write.is('updated_at', null)).select('key');
    if (writeError) throw writeError;
    if (won?.length) return;
  }
  throw new Error(`${key} busy`);
}

function parsed<T>(value: unknown, fallback: T): T {
  if (!value) return fallback;
  try { return (typeof value === 'string' ? JSON.parse(value) : value) as T; } catch { return fallback; }
}
