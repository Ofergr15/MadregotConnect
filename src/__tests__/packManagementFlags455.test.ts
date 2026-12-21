import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FEATURES } from '@/lib/features/flags';
import { LEADER_STATUS_FEATURE } from '@/lib/packs/leader-status';

// 45.4 pack management (owner 19.12): migration 455 turns the four pack-management flags ON club-wide.
// Pin what it touches: exactly these keys, ON, idempotent upsert, an audit row, and never a pack chat
// key (Q-097 keeps chat off).
const dir = path.join(process.cwd(), 'supabase/migrations');
const FILE = '455_pack_management_flags_on.sql';
const sql = fs.readFileSync(path.join(dir, FILE), 'utf8');
const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const KEYS = ['pack_leader_status', 'native_academy_move_in_band', 'coach_packs_overview', 'pace_band_setting'] as const;

describe('migration 455: pack management flags on', () => {
  it('is the only 455 file', () => {
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('455_'))).toEqual([FILE]);
  });

  it('turns on exactly the four pack-management keys, all known to FEATURES', () => {
    const keys = [...code.matchAll(/\('([a-z0-9_]+)'\)/g)].map((m) => m[1]);
    expect(keys.sort()).toEqual([...KEYS].sort());
    for (const k of KEYS) expect(FEATURES).toHaveProperty(k);
    expect(KEYS).toContain(LEADER_STATUS_FEATURE);
  });

  it('upserts the club row to enabled = true, idempotently', () => {
    expect(code).toMatch(/INSERT INTO feature_enablements \(feature, scope_type, scope_id, enabled, set_by\)/);
    expect(code).toMatch(/SELECT feature, 'club', '\*', true, 'migration-455' FROM keys/);
    expect(code).toMatch(/ON CONFLICT \(feature, scope_type, scope_id\) DO UPDATE\s+SET enabled = true/);
    expect(code).toMatch(/WHERE feature_enablements\.enabled IS DISTINCT FROM true/);
    expect(code).toMatch(/INSERT INTO feature_enablement_audit/);
  });

  it('never deletes, never touches another scope, never a chat flag', () => {
    expect(code).not.toMatch(/\bDELETE\b|\bDROP\b|\bTRUNCATE\b|\bALTER\b/i);
    expect(code).not.toMatch(/chat/i);
    expect(code).not.toMatch(/'(athlete|squad|academy|role)'/);
  });
});
