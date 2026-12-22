import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applySql, migrationOrder, type SchemaModel } from '@/lib/supabase/migration-schema';

/**
 * src/lib/supabase/expected-schema.json is what the daily schema check
 * (lib/supabase/live-schema.ts) compares production against: every table and column
 * after schema.sql + every migration, each tagged with the file that introduced it.
 *
 * This test rebuilds it from the SQL files and fails when the committed copy is stale.
 * To refresh it after adding a migration:
 *
 *   UPDATE_EXPECTED_SCHEMA=1 npx vitest run src/__tests__/expectedSchema.test.ts
 */
const ROOT = process.cwd();
const OUT = path.join(ROOT, 'src/lib/supabase/expected-schema.json');

type Expected = { tables: Record<string, { from: string; columns: Record<string, string> }> };

const DROP_TABLE = /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
const stripComments = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');

function buildExpected(): Expected {
  const dir = path.join(ROOT, 'supabase/migrations');
  const files: Array<[string, string]> = [
    ['schema.sql', fs.readFileSync(path.join(ROOT, 'supabase/schema.sql'), 'utf8')],
    ...migrationOrder(fs.readdirSync(dir)).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')] as [string, string]),
  ];
  const model: SchemaModel = { tables: new Map(), enums: new Map() };
  const tables: Expected['tables'] = {};
  for (const [file, sql] of files) {
    for (const m of stripComments(sql).matchAll(DROP_TABLE)) {
      const t = m[1].toLowerCase();
      model.tables.delete(t);
      delete tables[t];
    }
    applySql(model, sql);
    for (const [t, cols] of model.tables) {
      const entry = (tables[t] ??= { from: file, columns: {} });
      for (const c of cols) entry.columns[c] ??= file;
      for (const c of Object.keys(entry.columns)) if (!cols.has(c)) delete entry.columns[c]; // dropped or renamed
    }
  }
  const sorted: Expected['tables'] = {};
  for (const t of Object.keys(tables).sort()) {
    sorted[t] = { from: tables[t].from, columns: Object.fromEntries(Object.keys(tables[t].columns).sort().map((c) => [c, tables[t].columns[c]])) };
  }
  return { tables: sorted };
}

describe('expected-schema.json', () => {
  const built = buildExpected();

  it('is current with supabase/schema.sql + migrations', () => {
    const text = `${JSON.stringify(built, null, 1)}\n`;
    if (process.env.UPDATE_EXPECTED_SCHEMA === '1') fs.writeFileSync(OUT, text);
    expect(fs.readFileSync(OUT, 'utf8'), 'run: UPDATE_EXPECTED_SCHEMA=1 npx vitest run src/__tests__/expectedSchema.test.ts').toBe(text);
  });

  it('tags a column with the migration that added it, not the table’s first file', () => {
    // athletes predates the migrations; is_youth arrived in 414.
    expect(built.tables.athletes.from).toBe('schema.sql');
    expect(built.tables.athletes.columns.is_youth).toMatch(/^414_/);
  });

  it('forgets a table that a later migration drops', () => {
    const dropped = new Set<string>();
    const dir = path.join(ROOT, 'supabase/migrations');
    for (const f of fs.readdirSync(dir)) {
      for (const m of stripComments(fs.readFileSync(path.join(dir, f), 'utf8')).matchAll(DROP_TABLE)) dropped.add(m[1].toLowerCase());
    }
    for (const t of dropped) {
      // Either gone, or re-created after the drop (then `from` is the re-creating file).
      if (built.tables[t]) expect(built.tables[t].from).not.toBe('schema.sql');
    }
  });
});
