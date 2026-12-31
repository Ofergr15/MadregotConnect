import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every file in supabase/migrations has its own three-digit number (docs/migrations.md).
 *
 * The Supabase CLI keys its history table (supabase_migrations.schema_migrations) on the number
 * alone, so two files with one number cannot both be recorded or pushed. And it orders versions
 * as text while this repo's migrationOrder() orders them as numbers: the two agree only while
 * every number has the same width.
 */
const DIR = path.join(__dirname, '../../supabase/migrations');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql'));

describe('supabase/migrations numbering', () => {
  it('names every file NNN_snake_case.sql', () => {
    expect(files.filter((f) => !/^\d{3}_[a-z0-9_]+\.sql$/.test(f))).toEqual([]);
  });

  it('uses each number once', () => {
    const byNumber = new Map<string, string[]>();
    for (const f of files) byNumber.set(f.slice(0, 3), [...(byNumber.get(f.slice(0, 3)) ?? []), f]);
    expect([...byNumber.values()].filter((names) => names.length > 1)).toEqual([]);
  });
});
