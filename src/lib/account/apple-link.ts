import { withCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';

const absent = (e: { code?: string } | null) => ['42P01', 'PGRST205', '42703', 'PGRST204'].includes(e?.code ?? '');

/**
 * Take the Apple ID off a member's own row and their own join requests. On a removed row it answers "account closed" to that
 * person for good (lib/auth/apple-signin), and nobody else can hold it: without it they can ask to join again.
 *
 * Only for a deletion the member did in the app, whatever the switches: a member the staff removed keeps it, that is reversible.
 * Somebody the staff had removed BEFORE they deleted the account keeps it too (forgetOwnAppleLink).
 * Apple is NOT told: revoking the link at Apple needs a key the club does not have here. Repeatable; an empty id does nothing.
 * Never throws; what a table answered is for the log.
 */
export async function forgetAppleLink(db: SupabaseClient, athleteId: string): Promise<string[]> {
  if (!athleteId) return ['apple link: no athlete'];
  const failed: string[] = [];
  for (const [table, key] of [['athletes', 'id'], ['signup_requests', 'athlete_id']] as const) {
    let error: { code?: string; message?: string } | null = null;
    for (let n = 0; n < 2; n++) {
      try { ({ error } = await db.from(table).update({ apple_sub: null }).eq(key, athleteId).not('apple_sub', 'is', null)); } catch (e) { error = { message: (e as Error)?.message }; }
      if (!error || absent(error)) break;
    }
    if (error && !absent(error)) failed.push(`apple link ${table}: ${withCode(error)}`);
  }
  return failed;
}

/** `app_settings` key: their own deletion could not take the Apple ID off yet. */
export const appleLeftKey = (athleteId: string) => `account_delete_apple:${athleteId}`;

/**
 * forgetAppleLink, unless the row was already `removed` when this deletion started: that was the staff, and it stays.
 * On a second try the row is `removed` by the first one. So a first try that fails here leaves a note, and only with
 * that note is a removed row looked at again.
 */
export async function forgetOwnAppleLink(db: SupabaseClient, athleteId: string, statusBefore: string | null | undefined): Promise<string[]> {
  const key = appleLeftKey(athleteId);
  let noted = false;
  if (statusBefore === 'removed') {
    const { data, error } = await db.from('app_settings').select('key').eq('key', key).maybeSingle();
    if (error && !absent(error)) return [`apple link: not known whose removal it was: ${withCode(error)}`];
    if (!data) return [];
    noted = true;
  }
  const failed = await forgetAppleLink(db, athleteId);
  if (failed.length && !noted) {
    const { error } = await db.from('app_settings').upsert({ key, value: '1', updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) failed.push(`apple link: a second try will not find it: ${withCode(error)}`);
  }
  if (!failed.length && noted) await db.from('app_settings').delete().eq('key', key);
  return failed;
}
