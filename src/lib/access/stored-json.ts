import type { createServerClient } from '@/lib/supabase/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';

/**
 * One JSON value of app_settings, for a caller that changes it and writes the WHOLE value back.
 * Undefined = nothing is stored yet. A failed read, or a value that is not what `ok` expects,
 * throws: taken for "empty", the save would replace everybody else's entries with this one.
 */
export async function storedJson<T>(db: ReturnType<typeof createServerClient>, key: string, ok: (v: unknown) => v is T): Promise<T | undefined> {
  return (await storedRow(db, key, ok))?.value;
}

/** The same, with when the row was last written: what a save compares with, to lose to a newer one. Undefined = no row. */
export async function storedRow<T>(db: ReturnType<typeof createServerClient>, key: string, ok: (v: unknown) => v is T): Promise<{ value: T | undefined; updatedAt: string | null } | undefined> {
  const { data, error } = await db.from('app_settings').select('value, updated_at').eq('key', key).maybeSingle();
  if (error && !isSchemaMissing(error)) throw error;
  if (!data) return undefined;
  const { value: raw, updated_at } = data as { value?: string | null; updated_at?: string | null };
  const updatedAt = updated_at ?? null;
  if (!raw) return { value: undefined, updatedAt };
  let v: unknown;
  // The parser's own error is not passed on: it quotes the stored value.
  try { v = JSON.parse(raw); } catch { throw Object.assign(new Error(`app_settings ${key}: not JSON`), { code: 'bad_json' }); }
  if (!ok(v)) throw Object.assign(new Error(`app_settings ${key}: not the expected shape`), { code: 'bad_shape' });
  return { value: v, updatedAt };
}
