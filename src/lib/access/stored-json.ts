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

/** Stores `value` only if nobody wrote the row since `row` was read. False = somebody did, nothing is stored. */
export async function saveOver<T>(db: ReturnType<typeof createServerClient>, key: string, row: { updatedAt: string | null } | undefined, value: T): Promise<boolean> {
  // Always later than the one before it, or two saves in one millisecond would look like one.
  const next = { value: JSON.stringify(value), updated_at: new Date(Math.max(Date.now(), Date.parse(row?.updatedAt ?? '') + 1 || 0)).toISOString() };
  if (!row) {
    const { error } = await db.from('app_settings').insert({ key, ...next });
    if (error && error.code !== '23505') throw error;
    return !error;
  }
  const same = db.from('app_settings').update(next).eq('key', key);
  const { data, error } = await (row.updatedAt === null ? same.is('updated_at', null) : same.eq('updated_at', row.updatedAt)).select('key');
  if (error) throw error;
  return !!data?.length;
}

/** Runs `once` until it stored something (`{ out }`); null = somebody else wrote first, so it reads and tries again. */
export async function untilStored<T>(what: string, once: () => Promise<{ out: T } | null>): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const done = await once();
    if (done) return done.out;
  }
  throw new Error(`${what}: changed by others on every try`);
}
