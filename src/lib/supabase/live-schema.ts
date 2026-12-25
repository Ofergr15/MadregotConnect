import * as Sentry from '@sentry/nextjs';
import expected from '@/lib/supabase/expected-schema.json';
import type { createServerClient } from '@/lib/supabase/server';

/**
 * Production's schema vs what the code expects (the daily schema check).
 *
 * Migrations are pasted into the Supabase SQL editor by hand and nothing records which
 * ones were (CLAUDE.md, "Adding a DB column"). Code that needs an unpasted one usually
 * falls back on purpose and keeps working, which is the right call for members and the
 * wrong one for whoever has to notice: the feature just stays quietly off, or degraded,
 * until somebody reports it. This answers "which migrations does main expect that
 * production doesn't have" once a day, from production itself.
 *
 * Two checks:
 *  1. **Missing tables and columns.** `expected-schema.json` is generated from
 *     supabase/schema.sql + every migration (expectedSchema.test.ts keeps it current), and
 *     records the migration file that introduced each table and column. It is compared
 *     with the tables and columns PostgREST serves to the service role (`/rest/v1/`, the
 *     same OpenAPI read the database-move checks use). Each gap is reported with the
 *     migration that would close it.
 *  2. **The public key reads no rows.** The anon key ships in the web bundle, so anyone
 *     has it. Every table should either refuse it or show it nothing. For each table one
 *     HEAD request with that key asks for a row count, so no row is ever transferred.
 *     A table that answers with rows above zero is reported.
 *
 * Output: one line in the cron log, one Sentry warning per kind when anything is found,
 * and the full result in app_settings `schema_check_last` (JSON) for the SQL editor.
 * It reads, and writes only that one settings row.
 */

export interface ExpectedSchema {
  tables: Record<string, { from: string; columns: Record<string, string> }>;
}

export interface SchemaGap {
  table: string;
  column?: string;
  migration: string;
}

export interface SchemaComparison {
  missingTables: SchemaGap[];
  missingColumns: SchemaGap[];
  /** Migration files with at least one gap, in apply order. */
  migrations: string[];
}

const migNum = (m: string) => {
  const n = /^(\d+)/.exec(m)?.[1];
  return n ? Number(n) : -1; // schema.sql sorts first
};
const byMigration = (a: SchemaGap, b: SchemaGap) =>
  migNum(a.migration) - migNum(b.migration) || a.migration.localeCompare(b.migration)
  || a.table.localeCompare(b.table) || (a.column ?? '').localeCompare(b.column ?? '');

/** Pure: what `expected` has that `live` (table → its columns) lacks. */
export function compareSchema(exp: ExpectedSchema, live: Map<string, Set<string>>): SchemaComparison {
  const missingTables: SchemaGap[] = [];
  const missingColumns: SchemaGap[] = [];
  for (const [table, t] of Object.entries(exp.tables)) {
    const cols = live.get(table);
    if (!cols) { missingTables.push({ table, migration: t.from }); continue; }
    for (const [column, migration] of Object.entries(t.columns)) {
      if (!cols.has(column)) missingColumns.push({ table, column, migration });
    }
  }
  missingTables.sort(byMigration);
  missingColumns.sort(byMigration);
  const migrations = [...new Set([...missingTables, ...missingColumns].sort(byMigration).map((g) => g.migration))];
  return { missingTables, missingColumns, migrations };
}

/** PostgREST's OpenAPI `definitions` → table name → column names. */
export function liveTablesFromOpenApi(spec: unknown): Map<string, Set<string>> {
  const defs = (spec as { definitions?: Record<string, { properties?: Record<string, unknown> }> } | null)?.definitions ?? {};
  return new Map(Object.entries(defs).map(([t, d]) => [t.toLowerCase(), new Set(Object.keys(d?.properties ?? {}).map((c) => c.toLowerCase()))]));
}

/** A count-carrying Content-Range (`0-0/12`, or a star then `/12`) gives 12; null when there is no count. */
export function countFromContentRange(v: string | null): number | null {
  const m = /\/(\d+)$/.exec(v?.trim() ?? '');
  return m ? Number(m[1]) : null;
}

export interface PublicKeyProbe {
  /** Tables where the public (anon) key was shown at least one row, with the count. */
  readable: Array<{ table: string; rows: number }>;
  checked: number;
  /** Tables not checked because the time budget ran out. */
  unchecked: number;
}

type Fetch = typeof fetch;

async function pool<T>(items: T[], n: number, deadline: number, fn: (x: T) => Promise<void>): Promise<number> {
  let i = 0; let done = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length && Date.now() < deadline) { const k = i++; await fn(items[k]); done++; }
  }));
  return done;
}

/** One HEAD per table with the anon key, asking only for the count. */
export async function probePublicKey(
  base: string, anonKey: string, tables: string[], opts: { fetchImpl?: Fetch; budgetMs?: number; concurrency?: number } = {},
): Promise<PublicKeyProbe> {
  const f = opts.fetchImpl ?? fetch;
  const deadline = Date.now() + (opts.budgetMs ?? 20_000);
  const readable: PublicKeyProbe['readable'] = [];
  const checked = await pool(tables, opts.concurrency ?? 8, deadline, async (table) => {
    try {
      const res = await f(`${base}/rest/v1/${encodeURIComponent(table)}?select=*`, {
        method: 'HEAD',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, Prefer: 'count=exact' },
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return; // refused: the expected answer
      const rows = countFromContentRange(res.headers.get('content-range'));
      if (rows && rows > 0) readable.push({ table, rows });
    } catch { /* unreachable for one table: not evidence either way */ }
  });
  readable.sort((a, b) => a.table.localeCompare(b.table));
  return { readable, checked, unchecked: tables.length - checked };
}

export interface SchemaCheckResult extends SchemaComparison {
  at: string;
  liveTables: number;
  publicKey: PublicKeyProbe | null;
  error?: string;
}

export const SCHEMA_CHECK_KEY = 'schema_check_last';

type Db = Pick<ReturnType<typeof createServerClient>, 'from'>;

/** The whole daily check. Never throws: a failure is the result's `error`. */
export async function runSchemaCheck(db: Db, opts: { fetchImpl?: Fetch; env?: Record<string, string | undefined>; now?: Date; budgetMs?: number } = {}): Promise<SchemaCheckResult> {
  const env = opts.env ?? process.env;
  const f = opts.fetchImpl ?? fetch;
  const at = (opts.now ?? new Date()).toISOString();
  const base = env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const empty: SchemaCheckResult = { at, liveTables: 0, missingTables: [], missingColumns: [], migrations: [], publicKey: null };
  if (!base || !serviceKey) return { ...empty, error: 'supabase env not set' };

  let result: SchemaCheckResult;
  try {
    const res = await f(`${base}/rest/v1/`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Accept: 'application/openapi+json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ...empty, error: `openapi read failed (${res.status})` };
    const live = liveTablesFromOpenApi(await res.json());
    const cmp = compareSchema(expected as ExpectedSchema, live);
    const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const publicKey = anon ? await probePublicKey(base, anon, [...live.keys()].sort(), { fetchImpl: f, budgetMs: opts.budgetMs }) : null;
    result = { at, liveTables: live.size, ...cmp, publicKey };
  } catch (e) {
    return { ...empty, error: e instanceof Error ? e.message : 'schema check failed' };
  }

  console.log(`[schema-check] live=${result.liveTables} missingTables=${result.missingTables.length} missingColumns=${result.missingColumns.length} migrations=${result.migrations.join(',') || '-'} publicKeyReadable=${result.publicKey?.readable.length ?? 'n/a'} unchecked=${result.publicKey?.unchecked ?? 'n/a'}`);
  try {
    if (result.migrations.length) {
      Sentry.captureMessage(`Production is missing ${result.migrations.length} migration(s) main expects`, {
        level: 'warning',
        tags: { schema_check: 'missing' },
        extra: { migrations: result.migrations },
        fingerprint: ['schema-check', 'missing'],
      });
    }
    if (result.publicKey?.readable.length) {
      Sentry.captureMessage(`The public key can read rows in ${result.publicKey.readable.length} table(s)`, {
        level: 'error',
        tags: { schema_check: 'public_key_readable' },
        extra: { tables: result.publicKey.readable.map((r) => r.table) },
        fingerprint: ['schema-check', 'public-key'],
      });
    }
  } catch { /* reporting must not fail the check */ }

  try {
    await db.from('app_settings').upsert({ key: SCHEMA_CHECK_KEY, value: JSON.stringify(result), updated_at: at }, { onConflict: 'key' });
  } catch { /* the log line and Sentry already have it */ }
  return result;
}
