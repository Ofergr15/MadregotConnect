import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';

export type AppMailFeature = 'signup_received_mail_app' | 'signup_approved_mail_app' | 'approved_app_link';

/** The club-wide row of one of these switches. Not read = off, so the mail is as before. Never throws. */
export async function appMailOn(feature: AppMailFeature, db: SupabaseClient): Promise<boolean> {
  try {
    const { rows } = await readClubEnablementRows([feature], db as never);
    return !!rows && resolveClubScope(feature, rows);
  } catch { return false; }
}

/**
 * How the approval mail speaks to somebody whose request came from the app (`signup_approved_mail_app`, or `approved_app_link`: once the
 * iPhone app is open to members, they must not be told to put the website on the home screen): `apple` = their Apple ID is
 * on the account, so that is how they come in. undefined = the mail as before: the switch is off, the request came another way, or
 * it could not be read. Never throws, so an approval never waits for it.
 */
export async function appApprovalMail(db: SupabaseClient, requestId: string | null | undefined, athleteId: string | null | undefined): Promise<{ apple: boolean } | undefined> {
  if (!requestId || !(await appMailOn('signup_approved_mail_app', db) || await appMailOn('approved_app_link', db))) return undefined;
  try {
    const { data, error } = await db.from('signup_requests').select('channel').eq('id', requestId).maybeSingle();
    if (error || (data as { channel?: string | null } | null)?.channel !== 'app_ios') return undefined;
    if (!athleteId) return { apple: false };
    const { data: who } = await db.from('athletes').select('apple_sub').eq('id', athleteId).maybeSingle();
    return { apple: !!(who as { apple_sub?: string | null } | null)?.apple_sub };
  } catch { return undefined; }
}
