import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';

/**
 * R16 (12-21): `invalid input value for enum plan_status: "published"` filled the prod
 * Postgres log at every app launch. A value that is not in a Postgres enum does not just
 * match nothing: Postgres rejects the WHOLE query (22P02), so `.in('status', [...ok, bad])`
 * returns no rows at all, and an insert/update with it fails.
 *
 * This reads the enums from the SQL files (CREATE TYPE ... AS ENUM + ALTER TYPE ... ADD VALUE)
 * and every literal status filter/write on the three enum-typed columns in src/, and fails on
 * any value the enum does not have.
 */
const ROOT = join(__dirname, '..', '..');
const sql = [join(ROOT, 'supabase', 'schema.sql'), ...readdirSync(join(ROOT, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql')).map((f) => join(ROOT, 'supabase', 'migrations', f))]
  .map((f) => readFileSync(f, 'utf8')).join('\n');

function enumValues(name: string): Set<string> {
  const out = new Set<string>();
  const create = new RegExp(`CREATE TYPE ${name} AS ENUM \\(([^)]*)\\)`, 'g');
  for (const m of sql.matchAll(create)) for (const v of m[1].matchAll(/'([^']+)'/g)) out.add(v[1]);
  for (const m of sql.matchAll(new RegExp(`ALTER TYPE ${name} ADD VALUE(?: IF NOT EXISTS)? '([^']+)'`, 'g'))) out.add(m[1]);
  return out;
}
// table → the enum its `status` column is (supabase/schema.sql).
const ENUM_OF: Record<string, string> = { weekly_plans: 'plan_status', athletes: 'athlete_status', workout_deliveries: 'delivery_status' };

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === '__tests__' ? [] : files(p);
    return /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) ? [p] : [];
  });
}

function findings(): string[] {
  const bad: string[] = [];
  for (const file of files(join(ROOT, 'src'))) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\.from\(\s*['"](weekly_plans|athletes|workout_deliveries)['"]\s*\)/g)) {
      const table = m[1];
      const allowed = enumValues(ENUM_OF[table]);
      const start = (m.index ?? 0) + m[0].length;
      let end = src.indexOf(';', start);
      const nextFrom = src.indexOf('.from(', start);
      if (nextFrom !== -1 && (end === -1 || nextFrom < end)) end = nextFrom;
      const chunk = src.slice(start, end === -1 ? start + 800 : end);
      const values: string[] = [];
      for (const f of chunk.matchAll(/\.(?:eq|neq|in|not|filter)\(\s*['"]status['"]\s*,\s*([^)]*)\)/g)) {
        for (const v of f[1].matchAll(/['"]([A-Za-z_]+)['"]/g)) if (!['in', 'eq', 'is'].includes(v[1])) values.push(v[1]);
      }
      // A write: `status: '…'` at the top level of the row (not onboarding_status).
      for (const w of chunk.matchAll(/(?<![\w.])status\s*:\s*'([a-z_]+)'/g)) values.push(w[1]);
      const line = src.slice(0, m.index).split('\n').length;
      for (const v of values) if (!allowed.has(v)) bad.push(`${relative(ROOT, file)}:${line} ${table}.status '${v}'`);
    }
  }
  return bad;
}

describe('Postgres enum values in status filters and writes (R16)', () => {
  it('reads the enums from the SQL', () => {
    expect([...enumValues('plan_status')].sort()).toEqual(['draft', 'partial', 'pushed']);
    expect(enumValues('athlete_status').has('removed')).toBe(true);
    expect([...enumValues('delivery_status')].sort()).toEqual(['failed', 'pending', 'success']);
  });

  it('PLAN_STATUSES holds only plan_status values', () => {
    const allowed = enumValues('plan_status');
    expect(PLAN_STATUSES.filter((s) => !allowed.has(s))).toEqual([]);
  });

  it('no literal status filter or write uses a value its enum does not have', () => {
    expect(findings()).toEqual([]);
  }, 60_000); // reads all of src/
});
