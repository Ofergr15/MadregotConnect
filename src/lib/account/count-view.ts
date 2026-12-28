import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The database as the deletion code sees it when it is only asked what it WOULD change (./deletion-finish).
 *
 * No write goes out. Each one becomes a count of the rows it would have changed, with the same conditions, so what is counted is
 * what would be deleted: there is no second list of tables to keep in step. A file "removed" is hidden from the next look.
 *
 * Every read asks for the exact number of rows too: an answer with fewer rows than there are is an ERROR here, never "that is all".
 *
 * Only what those functions use is let through. Anything else (insert, upsert, rpc, the logins) throws.
 */
type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { code?: string; message: string } | null; count?: number | null };
type Step = [method: string, args: unknown[]];
/** A query of supabase-js, called by the name of the method. */
type Chain = PromiseLike<Answer> & Record<string, (...args: unknown[]) => Chain>;
type Listed = { name: string; id?: string | null };
type Bucket = {
  list(folder: string, o: Row): Promise<{ data: Listed[] | null; error: { message: string } | null }>;
  remove(paths: string[]): Promise<{ data: unknown; error: { message: string } | null }>;
};
type Raw = { from(table: string): Chain; storage: { from(bucket: string): Bucket } };

const CHAIN = new Set(['eq', 'neq', 'is', 'in', 'not', 'or', 'like', 'ilike', 'gt', 'gte', 'lt', 'lte', 'order', 'range', 'limit', 'maybeSingle', 'select']);
const FILES = 1000;
const fault = (code: string, message: string): Answer => ({ data: null, error: { code, message } });
const apply = (start: Chain, steps: Step[]): Chain => steps.reduce((q, [method, args]) => q[method](...args), start);

/** Sends it. By name, because `await` on a Chain has two `then`s to choose from. */
const send = (q: PromiseLike<Answer>): Promise<Answer> => Promise.resolve(q);

/** Fewer rows than there are? `count` is how many match, before the window of the query. */
function short(rows: number, count: number, steps: Step[]): boolean {
  const range = steps.find(([m]) => m === 'range')?.[1] as [number, number] | undefined;
  const limit = steps.find(([m]) => m === 'limit')?.[1]?.[0] as number | undefined;
  const from = range ? range[0] : 0;
  const window = Math.min(range ? range[1] - range[0] + 1 : Infinity, limit ?? Infinity);
  return rows < Math.min(Math.max(0, count - from), window);
}

async function read(db: Raw, table: string, columns: unknown, steps: Step[]): Promise<Answer> {
  const r = await send(apply(db.from(table).select(columns ?? '*', { count: 'exact' }), steps));
  const from = (steps.find(([m]) => m === 'range')?.[1]?.[0] as number | undefined) ?? 0;
  // A page that starts after the last row: there is nothing more.
  if (r.error?.code === 'PGRST103' && from > 0) return { data: [], error: null };
  if (r.error || steps.some(([m]) => m === 'maybeSingle')) return r;
  if (typeof r.count !== 'number' || !Array.isArray(r.data)) return fault('no_count', 'read without a count');
  return short(r.data.length, r.count, steps) ? fault('short_read', 'short read') : r;
}

/** Values that can stand in an `or=(…)` as they are. */
const PLAIN = /^[^,()"\\]{0,80}$/;
/**
 * "At least one of these columns is not yet what it is about to become", so that a second count finds nothing. Null = can't be
 * said in a filter (a long text): the code that writes such a value has compared it already.
 */
export function differs(patch: Row): string | null {
  const parts: string[] = [];
  for (const [column, value] of Object.entries(patch)) {
    if (value === null) { parts.push(`${column}.not.is.null`); continue; }
    const empty = typeof value === 'object' && Object.keys(value as object).length === 0;
    const text = empty ? '{}' : String(value); // an empty text[] and an empty jsonb object are both written {}
    if ((typeof value === 'object' && !empty) || !PLAIN.test(text)) return null;
    parts.push(`${column}.neq.${text}`, `${column}.is.null`);
  }
  return parts.join(',');
}

export interface View {
  db: SupabaseClient;
  /** What the writes so far would have changed, by table or bucket. */
  counts: Record<string, number>;
}

export function countView(client: SupabaseClient): View {
  const db = client as unknown as Raw;
  const counts: Record<string, number> = {};
  const add = (what: string, n: number) => { if (n) counts[what] = (counts[what] ?? 0) + n; };

  async function countWrite(table: string, op: 'update' | 'delete', patch: Row, steps: Step[]): Promise<Answer> {
    const back = steps.find(([m]) => m === 'select');
    const where = steps.filter(([m]) => m !== 'select');
    const key = where.find(([m]) => m === 'eq' || m === 'in')?.[1]?.[0];
    if (typeof key !== 'string') return fault('no_owner', 'a write that names nobody');
    const changed = op === 'update' ? differs(patch) : null;
    // The columns it writes are asked for by name, so one that is not there answers as it would to the write.
    const columns = back ? back[1][0] : op === 'update' ? Object.keys(patch).join(',') : key;
    let q = apply(db.from(table).select(columns ?? '*', { count: 'exact' }), where);
    if (changed) q = q.or(changed);
    const r = await send(back ? q : q.limit(1));
    if (r.error) return r;
    if (typeof r.count !== 'number' || !Array.isArray(r.data)) return fault('no_count', 'read without a count');
    if (back && r.data.length < r.count) return fault('short_read', 'short read');
    add(table, r.count);
    return { data: back ? r.data : null, error: null };
  }

  function query(run: (steps: Step[]) => Promise<Answer>): Chain {
    const steps: Step[] = [];
    const chain: Chain = new Proxy({} as Chain, {
      get(_t, name) {
        if (name === 'then') return (ok: (a: Answer) => unknown, bad: (e: unknown) => unknown) => run(steps).then(ok, bad);
        if (typeof name !== 'string' || !CHAIN.has(name)) throw new Error(`not allowed here: ${String(name)}`);
        return (...args: unknown[]) => { steps.push([name, args]); return chain; };
      },
    });
    return chain;
  }

  const from = (table: string) => ({
    select: (columns?: string) => query((steps) => read(db, table, columns, steps)),
    update: (patch: Row) => query((steps) => countWrite(table, 'update', patch, steps)),
    delete: () => query((steps) => countWrite(table, 'delete', {}, steps)),
  });

  const hidden = new Set<string>();
  /** Every entry of a folder. It ends at an empty page, not at one that is not full. */
  async function all(bucket: string, folder: string, search?: string) {
    const out: Listed[] = [];
    for (let page = 0; page < 500; page++) {
      const { data, error } = await db.storage.from(bucket).list(folder, { limit: FILES, offset: out.length, sortBy: { column: 'name', order: 'asc' }, ...(search ? { search } : {}) });
      if (error) return { data: null, error };
      if (!data) return { data: null, error: { message: 'short read' } };
      if (!data.length) return { data: out, error: null };
      out.push(...data);
    }
    return { data: null, error: { message: 'too many files' } };
  }
  const storage = {
    from: (bucket: string) => ({
      async list(folder: string, o: { limit?: number; offset?: number; search?: string } = {}) {
        const r = await all(bucket, folder, o.search);
        if (r.error || !r.data) return r;
        const left = r.data.filter((f) => !hidden.has(`${bucket}/${folder ? `${folder}/` : ''}${f.name}`));
        const start = o.offset ?? 0;
        return { data: left.slice(start, start + (o.limit ?? FILES)), error: null };
      },
      async remove(paths: string[]) {
        for (const p of paths) hidden.add(`${bucket}/${p}`);
        add(`files ${bucket}`, paths.length);
        return { data: [], error: null };
      },
    }),
  };
  return { db: { from, storage } as unknown as SupabaseClient, counts };
}
