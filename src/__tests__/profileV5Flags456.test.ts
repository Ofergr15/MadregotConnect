import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FEATURES } from '@/lib/features/flags';

// Migration 456 (owner 19.12): profile_v5 (approved screens ship ON) and native_error_card_screenshot (12:12
// decision) ON club-wide. Pin what it touches: exactly these keys, ON, idempotent upsert, an audit row.
const dir = path.join(process.cwd(), 'supabase/migrations');
const FILE = '456_profile_v5_flags_on.sql';
const sql = fs.readFileSync(path.join(dir, FILE), 'utf8');
const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const KEYS = ['profile_v5', 'native_error_card_screenshot'] as const;

describe('migration 456: profile v5 + error-card screenshot flags on', () => {
  it('is the only 456 file', () => {
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('456_'))).toEqual([FILE]);
  });

  it('turns on exactly the two keys, both known to FEATURES and default off in code', () => {
    const keys = [...code.matchAll(/\('([a-z0-9_]+)'\)/g)].map((m) => m[1]);
    expect(keys.sort()).toEqual([...KEYS].sort());
    for (const k of KEYS) {
      expect(FEATURES).toHaveProperty(k);
      expect(FEATURES[k].defaultEnabled).toBe(false);
    }
  });

  it('upserts the club row to enabled = true, idempotently, with an audit row', () => {
    expect(code).toMatch(/INSERT INTO feature_enablements \(feature, scope_type, scope_id, enabled, set_by\)/);
    expect(code).toMatch(/SELECT feature, 'club', '\*', true, 'migration-456' FROM keys/);
    expect(code).toMatch(/ON CONFLICT \(feature, scope_type, scope_id\) DO UPDATE\s+SET enabled = true/);
    expect(code).toMatch(/WHERE feature_enablements\.enabled IS DISTINCT FROM true/);
    expect(code).toMatch(/INSERT INTO feature_enablement_audit/);
  });

  it('never deletes and never touches another scope', () => {
    expect(code).not.toMatch(/\bDELETE\b|\bDROP\b|\bTRUNCATE\b|\bALTER\b/i);
    expect(code).not.toMatch(/'(athlete|squad|academy|role)'/);
  });
});
