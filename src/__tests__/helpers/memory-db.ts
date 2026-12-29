/**
 * A small in-memory stand-in for the supabase-js query builder — enough of
 * PostgREST's surface for the watch routes and the plan matcher to run against
 * real rows in a test: select / insert / update / delete / upsert with eq, neq,
 * is, in, not-is, gte, lte, or (eq/is only), order, range, limit, single,
 * maybeSingle, and `!inner` embeds of a parent row by `<table>_id`/`athlete_id`.
 *
 * Unknown tables answer PGRST205 and unknown columns 42703, so "migration not
 * applied yet" can be modelled by leaving a table or column out of `schema`.
 * Every call is logged, so a test can assert exactly which queries ran.
 */

type Row = Record<string, any>;
type Filter = (row: Row) => boolean;

export interface MemoryDbOptions {
  /** table → allowed columns. A table absent here does not exist. */
  schema: Record<string, string[]>;
  /** table → column lists that must be unique together (NULLs never collide). */
  unique?: Record<string, string[][]>;
  /** Columns filled on insert when absent. */
  defaults?: Record<string, () => Row>;
  /** PostgREST's `db-max-rows`: no select returns more, whatever it asked for, and nothing says so. Off by default. */
  maxRows?: number;
  /** Answer `select(…, { count: 'exact' })` with the number of matching rows next to them, as PostgREST does. Off by default. */
  counts?: boolean;
  /** A query that fails: return its error (nothing is read or written), or null to let it run. */
  fail?: (q: QueryLog & { payload: Row | Row[] | null }) => { code?: string; message: string } | null | undefined;
  /** A query that takes time: it runs (or fails) when this settles. A promise that never settles is a database that hangs. */
  wait?: (q: QueryLog & { payload: Row | Row[] | null }) => Promise<unknown> | null | undefined;
}

export interface QueryLog {
  table: string;
  op: 'select' | 'insert' | 'update' | 'delete' | 'upsert';
  columns?: string;
  filters: string[];
}

/** A column, or one text key of a jsonb column (`source->>rev`, `intake->joiner->>via`). */
const cell = (r: Row, c: string) => (c.includes('->') ? c.split(/->>?/).reduce<any>((v, k) => v?.[k], r) ?? null : r[c]);

/** A text[] column is compared as PostgREST does it, with the literal `{a,b}`. */
/** A jsonb value as Postgres compares it: the order of the keys says nothing. */
const jsonText = (x: unknown): string => JSON.stringify(x, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const sameJson = (x: unknown, v: unknown) => {
  if (!x || typeof x !== 'object' || typeof v !== 'string' || !v.startsWith('{')) return false;
  try { return jsonText(x) === jsonText(JSON.parse(v)); } catch { return false; }
};
const same = (x: unknown, v: unknown) => x === v || (Array.isArray(x) && v === `{${x.join(',')}}`) || sameJson(x, v);

let seq = 0;
export const uid = () => {
  seq += 1;
  const hex = seq.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
};

export function createMemoryDb(opts: MemoryDbOptions) {
  const tables: Record<string, Row[]> = {};
  for (const t of Object.keys(opts.schema)) tables[t] = [];
  const log: QueryLog[] = [];

  const missingTable = (t: string) => ({ code: 'PGRST205', message: `Could not find the table 'public.${t}' in the schema cache` });
  const missingColumn = (t: string, c: string) => ({ code: '42703', message: `column ${t}.${c} does not exist` });

  function checkColumns(table: string, cols: string[]): { code: string; message: string } | null {
    const allowed = opts.schema[table];
    for (const c of cols) if (!allowed.includes(c)) return missingColumn(table, c);
    return null;
  }

  const GENERATED: Record<string, (row: Row) => unknown> = {
    has_garmin: (row) => row.garmin_auth != null,
    has_strava: (row) => row.strava_auth != null,
  };
  const GENERATED_FROM: Record<string, string> = { has_garmin: 'garmin_auth', has_strava: 'strava_auth' };

  /** Split a select list on its top-level commas: `a, b(c, d), e` → `a`, `b(c, d)`, `e`. */
  function splitTop(columns: string): string[] {
    const out: string[] = [];
    let depth = 0; let cur = '';
    for (const ch of columns) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out;
  }

  function project(table: string, row: Row, columns: string): Row {
    if (!columns || columns.trim() === '*') return { ...row };
    const out: Row = {};
    for (const raw of splitTop(columns).map((c) => c.trim().replace(/\s+\(/, '(')).filter(Boolean)) {
      // `alias:col->N`: the Nth element of a JSON array column (PostgREST's arrow).
      const arrow = /^(\w+):(\w+)->(\d+)$/.exec(raw);
      if (arrow) {
        const [, alias, col, n] = arrow;
        out[alias] = Array.isArray(row[col]) ? row[col][Number(n)] ?? null : null;
        continue;
      }
      // `alias:col->key`: one key of a JSON object column.
      const keyed = /^(\w+):(\w+)->([a-zA-Z_]\w*)$/.exec(raw);
      if (keyed) { out[keyed[1]] = row[keyed[2]]?.[keyed[3]] ?? null; continue; }
      // `alias:col`: a renamed column. has_garmin / has_strava (migration 165) are the
      // generated "is the credential set" columns, derived here from the credential.
      const alias = /^(\w+):(\w+)$/.exec(raw);
      if (alias) {
        const [, as, col] = alias;
        out[as] = GENERATED[col] ? GENERATED[col](row) : row[col] ?? null;
        continue;
      }
      if (GENERATED[raw]) { out[raw] = GENERATED[raw](row); continue; }
      // `parent!fk_col(...)` names the foreign-key column (PostgREST's FK hint); `!inner` keeps the default.
      const embed = /^(\w+)(?:!(\w+))?\(([^)]*)\)$/.exec(raw);
      if (embed) {
        const [, parent, hint, inner] = embed;
        const fk = row[hint && hint !== 'inner' ? hint : `${parent.replace(/s$/, '')}_id`];
        const parentRow = (tables[parent] || []).find((r) => r.id === fk);
        out[parent] = parentRow ? project(parent, parentRow, inner) : null;
        continue;
      }
      out[raw] = row[raw] ?? null;
    }
    return out;
  }

  function parseColumns(table: string, columns: string): string[] {
    return splitTop(columns)
      .map((c) => c.trim())
      .map((c) => c.replace(/^\w+:(\w+)->\w+$/, '$1'))
      .map((c) => c.replace(/^\w+:(\w+)$/, '$1'))
      .map((c) => GENERATED_FROM[c] ?? c)
      .filter((c) => c && c !== '*' && !/\(/.test(c));
  }

  function uniqueViolation(table: string, candidate: Row, ignore?: Row): boolean {
    for (const cols of opts.unique?.[table] || []) {
      if (cols.some((c) => candidate[c] == null)) continue;
      if (tables[table].some((r) => r !== ignore && cols.every((c) => r[c] === candidate[c]))) return true;
    }
    return false;
  }

  /** As PostgREST: every `*` becomes `%`, an escaped one too (`\*` = a literal percent). Then Postgres reads the escapes. */
  const ilikeRe = (pattern: string) => new RegExp('^' + pattern.replace(/\*/g, '%').replace(/\\(.)|[\s\S]/g, (m, escaped?: string) =>
    escaped === undefined && m === '%' ? '[\\s\\S]*' : escaped === undefined && m === '_' ? '[\\s\\S]' : (escaped ?? m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) + '$', 'i');

  class Builder implements PromiseLike<any> {
    private filters: Filter[] = [];
    private filterLog: string[] = [];
    private op: QueryLog['op'] = 'select';
    private columns = '*';
    private payload: Row | Row[] | null = null;
    private returning = false;
    private mode: 'many' | 'single' | 'maybe' = 'many';
    private orderBy: Array<{ col: string; asc: boolean }> = [];
    private rangeFrom = 0;
    private rangeTo = Infinity;
    private upsertConflict: string[] = [];
    private ignoreDuplicates = false;
    private countHead = false;
    private withCount = false;

    constructor(private table: string) {}

    select(columns = '*', o?: { count?: string; head?: boolean }) {
      if (this.op === 'select') this.columns = columns;
      else this.returning = true, (this.columns = columns);
      if (o?.head) this.countHead = true;
      if (o?.count && opts.counts) this.withCount = true;
      return this;
    }
    insert(payload: Row | Row[]) { this.op = 'insert'; this.payload = payload; return this; }
    update(payload: Row) { this.op = 'update'; this.payload = payload; return this; }
    delete() { this.op = 'delete'; return this; }
    upsert(payload: Row | Row[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) {
      this.op = 'upsert'; this.payload = payload;
      this.upsertConflict = (o?.onConflict || 'id').split(',').map((c) => c.trim());
      this.ignoreDuplicates = !!o?.ignoreDuplicates;
      return this;
    }
    private add(desc: string, f: Filter) { this.filters.push(f); this.filterLog.push(desc); return this; }
    eq(c: string, v: unknown) { return this.add(`${c}=eq.${v}`, (r) => same(cell(r, c), v)); }
    neq(c: string, v: unknown) { return this.add(`${c}=neq.${v}`, (r) => r[c] !== v); }
    is(c: string, v: unknown) { return this.add(`${c}=is.${v}`, (r) => (v === null ? cell(r, c) == null : cell(r, c) === v)); }
    like(c: string, pattern: string) {
      const re = new RegExp('^' + pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 's'); // % is a new line too, as in SQL
      return this.add(`${c}=like.${pattern}`, (r) => typeof r[c] === 'string' && re.test(r[c]));
    }
    ilike(c: string, pattern: string) {
      const re = ilikeRe(pattern);
      return this.add(`${c}=ilike.${pattern}`, (r) => typeof r[c] === 'string' && re.test(r[c]));
    }
    in(c: string, vs: unknown[]) { return this.add(`${c}=in.(${vs.join(',')})`, (r) => vs.includes(r[c])); }
    overlaps(c: string, vs: unknown[]) { return this.add(`${c}=ov.{${vs.join(',')}}`, (r) => Array.isArray(r[c]) && vs.some((v) => (r[c] as unknown[]).includes(v))); }
    contains(c: string, vs: unknown[] | Record<string, unknown[]>) {
      const holds = (at: unknown, all: unknown[]) => Array.isArray(at) && all.every((v) => at.includes(v));
      if (Array.isArray(vs)) return this.add(`${c}=cs.{${vs.join(',')}}`, (r) => holds(r[c], vs));
      // A jsonb column: every key given holds every value given.
      return this.add(`${c}=cs.${JSON.stringify(vs)}`, (r) => Object.entries(vs).every(([k, all]) => holds((r[c] as Record<string, unknown> | null)?.[k], all)));
    }
    gte(c: string, v: any) { return this.add(`${c}=gte.${v}`, (r) => r[c] != null && r[c] >= v); }
    lte(c: string, v: any) { return this.add(`${c}=lte.${v}`, (r) => r[c] != null && r[c] <= v); }
    gt(c: string, v: any) { return this.add(`${c}=gt.${v}`, (r) => r[c] != null && r[c] > v); }
    lt(c: string, v: any) { return this.add(`${c}=lt.${v}`, (r) => r[c] != null && r[c] < v); }
    not(c: string, op: string, v: unknown) {
      if (op === 'like') {
        const re = new RegExp('^' + String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 's'); // % is a new line too, as in SQL
        // As SQL: NOT (NULL LIKE 'x') is NULL, so such a row is left out.
        return this.add(`${c}=not.like.${v}`, (r) => typeof r[c] === 'string' && !re.test(r[c]));
      }
      if (op === 'in') {
        const vs = String(v).replace(/^\(|\)$/g, '').split(',').map((x) => x.replace(/^"|"$/g, ''));
        return this.add(`${c}=not.in.${v}`, (r) => r[c] != null && !vs.includes(String(r[c])));
      }
      if (op !== 'is') throw new Error(`memory-db: not.${op} unsupported`);
      return this.add(`${c}=not.is.${v}`, (r) => (v === null ? cell(r, c) != null : cell(r, c) !== v));
    }
    /** `.filter(col, 'eq', v)` — PostgREST's raw filter; an array column compares against a `{a,b}` literal. */
    filter(c: string, op: string, v: unknown) {
      if (op !== 'eq') throw new Error(`memory-db: filter ${op} unsupported`);
      return this.add(`${c}=eq.${v}`, (r) => (Array.isArray(r[c]) ? `{${(r[c] as unknown[]).join(',')}}` : String(r[c])) === String(v));
    }
    or(expr: string) {
      // Commas inside `in.(a,b)` are not separators: protect them before splitting.
      const parts = expr.replace(/\(([^)]*)\)/g, (_m, inner: string) => `(${inner.replace(/,/g, '|')})`).split(',').map((p) => {
        // One level of `and(a,b)`: every part of it must hold.
        if (!p.startsWith('and(')) return one(p);
        const all = p.slice(4, -1).split('|').map(one);
        return (r: Row) => all.every((f) => f(r));
      });
      return this.add(`or=(${expr})`, (r) => parts.some((f) => f(r)));

      function one(p: string): (r: Row) => boolean {
        const [c, op, ...rest] = p.split('.');
        const v = rest.join('.');
        if (op === 'eq') return (r: Row) => String(r[c]) === v;
        // SQL semantics: NULL <> 'x' is NULL (excluded) — callers pair it with `is.null` (lib/activities/kinds.ts RUNS_ONLY_OR).
        // An empty text[] or jsonb object is written `{}`.
        if (op === 'neq') return (r: Row) => r[c] != null && String(r[c]) !== v && !(v === '{}' && typeof r[c] === 'object' && !Object.keys(r[c]).length);
        if (op === 'is' && v === 'null') return (r: Row) => r[c] == null;
        if (op === 'not' && v === 'is.null') return (r: Row) => r[c] != null;
        if (op === 'ilike') {
          // lib/db/like: quoteFilterValue(escapeLike(address)): unquoted first, then the pattern.
          const re = ilikeRe(v.replace(/^"|"$/g, '').replace(/\\(.)/g, '$1'));
          return (r: Row) => typeof r[c] === 'string' && re.test(r[c] as string);
        }
        if (op === 'like') { const re = new RegExp('^' + v.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/_/g, '.') + '$'); return (r: Row) => typeof r[c] === 'string' && re.test(r[c] as string); }
        if (op === 'in') { const vs = v.replace(/^\(|\)$/g, '').split('|'); return (r: Row) => vs.includes(String(r[c])); }
        if (op === 'gte') return (r: Row) => r[c] != null && String(r[c]) >= v;
        throw new Error(`memory-db: or ${p} unsupported`);
      }
    }
    order(col: string, o?: { ascending?: boolean }) { this.orderBy.push({ col, asc: o?.ascending !== false }); return this; }
    range(from: number, to: number) { this.rangeFrom = from; this.rangeTo = to; return this; }
    limit(n: number) { this.rangeTo = this.rangeFrom + n - 1; return this; }
    returns() { return this; }
    single() { this.mode = 'single'; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }

    then<T1 = any, T2 = never>(ok?: ((v: any) => T1 | PromiseLike<T1>) | null, bad?: ((e: any) => T2 | PromiseLike<T2>) | null) {
      return Promise.resolve(opts.wait?.({ table: this.table, op: this.op, columns: this.columns, filters: this.filterLog, payload: this.payload }))
        .then(() => this.run()).then(ok, bad);
    }

    private run(): { data: any; error: any; count?: number } {
      log.push({ table: this.table, op: this.op, columns: this.columns, filters: this.filterLog });
      const failed = opts.fail?.({ table: this.table, op: this.op, columns: this.columns, filters: this.filterLog, payload: this.payload });
      if (failed) return { data: null, error: failed };
      if (!(this.table in tables)) return { data: null, error: missingTable(this.table) };
      const rows = tables[this.table];
      const match = (r: Row) => this.filters.every((f) => f(r));
      const colErr = checkColumns(this.table, parseColumns(this.table, this.columns));

      if (this.op === 'select') {
        if (colErr) return { data: null, error: colErr };
        let out = rows.filter(match);
        for (const { col, asc } of [...this.orderBy].reverse()) {
          out = [...out].sort((a, b) => (a[col] === b[col] ? 0 : (a[col] < b[col] ? -1 : 1) * (asc ? 1 : -1)));
        }
        const count = out.length;
        out = out.slice(this.rangeFrom, this.rangeTo === Infinity ? undefined : this.rangeTo + 1);
        if (opts.maxRows != null) out = out.slice(0, opts.maxRows);
        if (this.countHead) return { data: null, error: null, count };
        const shaped = this.shape(out.map((r) => project(this.table, r, this.columns)));
        return this.withCount ? { ...shaped, count } : shaped;
      }

      if (this.op === 'insert' || this.op === 'upsert') {
        const list = Array.isArray(this.payload) ? this.payload : [this.payload!];
        for (const r of list) {
          const e = checkColumns(this.table, Object.keys(r));
          if (e) return { data: null, error: e };
        }
        const written: Row[] = [];
        for (const r of list) {
          const row: Row = { id: uid(), created_at: new Date().toISOString(), ...(opts.defaults?.[this.table]?.() || {}), ...r };
          if (this.op === 'upsert') {
            const existing = rows.find((x) => this.upsertConflict.every((c) => x[c] === row[c]));
            if (existing) {
              if (!this.ignoreDuplicates) { Object.assign(existing, r); written.push(existing); }
              continue;
            }
          }
          if (uniqueViolation(this.table, row)) {
            return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint on ${this.table}` } };
          }
          rows.push(row);
          written.push(row);
        }
        if (!this.returning) return { data: null, error: null };
        return this.shape(written.map((r) => project(this.table, r, this.columns)));
      }

      if (this.op === 'update') {
        const e = checkColumns(this.table, Object.keys(this.payload as Row));
        if (e) return { data: null, error: e };
        const hit = rows.filter(match);
        for (const r of hit) {
          const next = { ...r, ...(this.payload as Row) };
          if (uniqueViolation(this.table, next, r)) {
            return { data: null, error: { code: '23505', message: `duplicate key on ${this.table}` } };
          }
          Object.assign(r, this.payload);
        }
        if (!this.returning) return { data: null, error: null };
        return this.shape(hit.map((r) => project(this.table, r, this.columns)));
      }

      // delete
      const keep = rows.filter((r) => !match(r));
      const gone = rows.filter((r) => match(r));
      const removed = gone.length;
      tables[this.table] = keep;
      // DELETE ... RETURNING, as PostgREST does when .select() follows .delete().
      if (this.returning) return { data: gone.map((r) => project(this.table, r, this.columns)), error: null, count: removed };
      return { data: null, error: null, count: removed };
    }

    private shape(out: Row[]) {
      if (this.mode === 'single') {
        if (out.length !== 1) return { data: null, error: { code: 'PGRST116', message: `expected 1 row, got ${out.length}` } };
        return { data: out[0], error: null };
      }
      if (this.mode === 'maybe') {
        if (out.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
        return { data: out[0] ?? null, error: null };
      }
      return { data: out, error: null };
    }
  }

  const client = { from: (table: string) => new Builder(table) };
  return { client: client as any, tables, log };
}
