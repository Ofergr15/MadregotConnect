import type { SupabaseClient } from '@supabase/supabase-js';
import type { MayUse } from '@/lib/auth/member-password';
import { resolveFeature } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';

const BOTH = ['staff_password_reset', 'signin_password'] as const;

/** null = off for everybody, or not read. Else: is it on for this member? Both switches must be. */
export async function passwordLinkSwitch(db: SupabaseClient): Promise<MayUse | null> {
  const { rows, failed } = await readEnablementRows(BOTH, db);
  if (failed || !rows || !BOTH.every((f) => rows.some((r) => r.feature === f && r.enabled))) return null;
  return (member) => BOTH.every((f) => resolveFeature(f, rows, member).enabled);
}
