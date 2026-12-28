import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { addressProven } from '@/lib/join-flow/joiner';

/** The switch and what it needs. */
export const ACCOUNT_FIRST_KEYS = ['join_account_first', 'native_join_flow', 'signup_rejection_mail'] as const;

/**
 * One account however a person comes in (`join_account_first`, off by default). Only the club-wide row counts, and only together with
 * `native_join_flow`. Not read = off. Never throws. The account itself: lib/join-flow/account.
 */
export async function accountFirstOn(db: SupabaseClient): Promise<boolean> {
  return await accountFirstState(db) === 'on';
}

/** The same, for whoever must not take "not read" for "off". No table = off. */
export async function accountFirstState(db: SupabaseClient): Promise<'on' | 'off' | 'unread'> {
  try {
    const { rows, failed } = await readClubEnablementRows(ACCOUNT_FIRST_KEYS, db);
    return failed ? 'unread' : rows && resolveClubScope('join_account_first', rows) ? 'on' : 'off';
  } catch { return 'unread'; }
}

/** Was the address of this request proven by a code, or by Apple? Throws when not read. */
export async function requestProven(db: SupabaseClient, requestId: string): Promise<boolean> {
  const { data, error } = await db.from('signup_requests').select('email, intake').eq('id', requestId).maybeSingle();
  if (error) throw error;
  const row = data as { email: string; intake: unknown } | null;
  return !!row && addressProven(row.intake, row.email);
}
