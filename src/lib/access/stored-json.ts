import type { createServerClient } from '@/lib/supabase/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';

/**
 * One JSON value of app_settings, for a caller that changes it and writes the WHOLE value back.
 * Undefined = nothing is stored yet. A failed read, or a value that is not what `ok` expects,
 * throws: taken for "empty", the save would replace everybody else's entries with this one.
 */
export async function storedJson<T>(db: ReturnType<typeof createServerClient>, key: string, ok: (v: unknown) => v is T): Promise<T | undefined> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
  if (error && !isSchemaMissing(error)) throw error;
  const raw = (data as { value?: string | null } | null)?.value;
  if (!raw) return undefined;
  const v: unknown = JSON.parse(raw);
  if (!ok(v)) throw new Error(`app_settings ${key}: not the expected shape`);
  return v;
}
