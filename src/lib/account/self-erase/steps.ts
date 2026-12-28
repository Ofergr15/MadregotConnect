import { withCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase/paginate';

// The tools of ./index: every call here is bound to ONE person's id, is asked again once when it fails, writes what
// failed to `failed`, never throws, and does no harm when it is repeated. A table or a column that is not there yet
// holds nothing.

type Err = { code?: string; message?: string } | null;
type Answer = { data?: unknown; error: Err };
export type Row = Record<string, unknown>;
export type Query = ReturnType<ReturnType<SupabaseClient['from']>['update']>;

const missingTable = (e: Err) => !!e && (e.code === '42P01' || e.code === 'PGRST205');
const missingColumn = (e: Err) => !!e && (e.code === '42703' || e.code === 'PGRST204');
export const OUT_OF_TIME = 'everything: out of time';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** Ids per request: they travel in the address. */
const IDS = 100;

export const chunks = <T,>(xs: T[], n = IDS): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function twice(call: () => PromiseLike<unknown>): Promise<Answer> {
  const once = async (): Promise<Answer> => {
    try { return (await call()) as Answer; } catch (e) { return { error: { code: (e as Err)?.code, message: (e as Err)?.message || 'failed' } }; }
  };
  const first = await once();
  return first.error && !missingTable(first.error) && !missingColumn(first.error) ? once() : first;
}

export interface Eraser {
  db: SupabaseClient;
  /** The person. Always a whole id: `eraser` gives none without one. */
  id: string;
  failed: string[];
  /** Not theirs to repair and no reason to stop: said in the log. Fixed labels, never what is stored. */
  left: string[];
  /** The time is over: said once in `failed`, and nothing more is asked. */
  late(): boolean;
  /** Has the table this column? null = it could not be asked, and is in `failed`. */
  has(table: string, column: string): Promise<boolean | null>;
  /** One call. false = it failed, and is in `failed`. */
  run(what: string, call: () => PromiseLike<unknown>): Promise<boolean>;
  /** Every row where `key` is this person, of those that match one of `only` (PostgREST `or`; its columns have to be there). null = not read, and is in `failed`. */
  rows<T = { id: string }>(table: string, key: string, columns?: string, order?: string, only?: string): Promise<T[] | null>;
  /** Delete the rows of `table` where `key` is this person. */
  drop(table: string, key?: string): Promise<boolean>;
  /** Write `patch`, only the columns this database has, over the rows `narrow` leaves. It has to name this person, or rows found by them. */
  write(table: string, patch: Row, narrow: (q: Query) => Query): Promise<boolean>;
  /** The same, over every row of `table` where `key` is this person. */
  blank(table: string, key: string, patch: Row): Promise<boolean>;
  /** Remove every file directly in the folder `<folder>/` of a bucket. The folder is a whole id, never the bucket's root. */
  empty(bucket: string, folder: string): Promise<boolean>;
  /** The names of all folders in a bucket. Only read, to skip those that are not there. null = not known. */
  folders(bucket: string): Promise<Set<string> | null>;
}

/** null: `person` is not a whole id, so there is nobody to erase. */
export function eraser(db: SupabaseClient, person: string | null | undefined, until = Infinity): Eraser | null {
  if (!isId(person)) return null;
  const id = person.toLowerCase();
  const failed: string[] = [];
  const fail = (what: string, e: Err) => { failed.push(`${what}: ${withCode(e)}`); return false; };
  const absent = (e: Err) => missingTable(e) || missingColumn(e);

  const late = () => {
    if (Date.now() <= until) return false;
    if (!failed.includes(OUT_OF_TIME)) failed.push(OUT_OF_TIME);
    return true;
  };

  const run: Eraser['run'] = async (what, call) => {
    if (late()) return false;
    const { error } = await twice(call);
    return !error || absent(error) || fail(what, error);
  };
  const write: Eraser['write'] = async (table, patch, narrow) => {
    if (late()) return false;
    const update = (p: Row) => twice(() => narrow(db.from(table).update(p)));
    const { error } = await update(patch);
    if (!error || missingTable(error)) return true;
    if (!missingColumn(error)) return fail(table, error);
    let ok = true;
    for (const [column, value] of Object.entries(patch)) {
      const { error: e } = await update({ [column]: value });
      if (e && !absent(e)) ok = fail(`${table}.${column}`, e);
    }
    return ok;
  };
  return {
    db, id, failed, left: [], late, run,
    async has(table, column) {
      if (late()) return null;
      const { error } = await twice(() => db.from(table).select(column).eq('athlete_id', id).limit(0));
      if (!error) return true;
      if (absent(error)) return false;
      fail(`${table}.${column}`, error);
      return null;
    },
    async rows<T>(table: string, key: string, columns = 'id', order = 'id', only?: string) {
      if (late()) return null;
      const { data, error } = await twice(async () => ({
        data: await fetchAllRows<T>((from, to) => {
          const q = db.from(table).select(columns).eq(key, id);
          return (only ? q.or(only) : q).order(order).range(from, to) as never;
        }), error: null,
      }));
      if (!error) return data as T[];
      if (absent(error)) return [];
      fail(table, error);
      return null;
    },
    drop: (table, key = 'athlete_id') => run(table, () => db.from(table).delete().eq(key, id)),
    write, blank: (table, key, patch) => write(table, patch, (q) => q.eq(key, id)),
    async empty(bucket, folder) {
      const what = `storage ${bucket}`;
      if (!isId(folder)) return fail(what, { message: 'not a folder of one id' });
      if (!db.storage) return fail(what, { message: 'storage client unavailable' });
      const store = db.storage.from(bucket);
      for (let round = 0; round < 50; round++) {
        if (late()) return false;
        const { data, error } = await twice(() => store.list(folder, { limit: 1000 }));
        if (error) return /bucket not found/i.test(error.message ?? '') || fail(what, error);
        // A sub-folder comes back with `id: null`: it is not a file.
        const paths = ((data ?? []) as Array<{ name: string; id?: string | null }>)
          .filter((o) => o.id !== null && !!o.name && !o.name.includes('/')).map((o) => `${folder}/${o.name}`);
        if (!paths.length) return true;
        const { error: e } = await twice(() => store.remove(paths));
        if (e) return fail(what, e);
      }
      return fail(what, { message: 'too many files' });
    },
    async folders(bucket) {
      const out = new Set<string>();
      for (let page = 0; page < 100 && db.storage; page++) {
        if (late()) return null;
        const { data, error } = await twice(() => db.storage.from(bucket).list('', { limit: 1000, offset: page * 1000, sortBy: { column: 'name', order: 'asc' } }));
        if (error) return null;
        const names = (data ?? []) as Array<{ name: string }>;
        for (const { name } of names) out.add(name);
        if (names.length < 1000) return out;
      }
      return null;
    },
  };
}
