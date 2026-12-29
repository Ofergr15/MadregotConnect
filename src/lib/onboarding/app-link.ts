import type { SupabaseClient } from '@supabase/supabase-js';
import { isU21 } from '@/lib/academy/u21';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { readJoiner } from '@/lib/join-flow/joiner';
import { readNativeMinVersion } from '@/lib/native/min-version';
import { appMailOn } from './app-mail';

/** Where the iPhone app is downloaded from. The setting's own check also lets itunes.apple.com through; a person is not sent there. */
const DOWNLOAD_HOSTS = ['testflight.apple.com', 'apps.apple.com'];

interface Person { approved: boolean | null; status: string | null; is_youth: boolean | null; role: string | null; extra_roles?: unknown; birth_date: string | null }

/**
 * The link to the iPhone app for one approved adult (`approved_app_link`): the `updateUrl` of the app setting `native_min_version`,
 * the same link the app's own update button opens. undefined = say nothing: the switch is off, there is no such link, the person is
 * not approved or not in the club, they asked to join from the app and so have it, or they are not surely 21 or more. The birth date is the one on the account or the one they wrote
 * when they asked to join; with none it is not known, and not known is not an adult. Never throws: an approval never waits for it.
 */
export async function approvedAppLink(db: SupabaseClient, athleteId: string | null | undefined): Promise<string | undefined> {
  if (!athleteId || !(await appMailOn('approved_app_link', db))) return undefined;
  try {
    const link = (await readNativeMinVersion(db as never))?.updateUrl;
    if (!link || !DOWNLOAD_HOSTS.includes(new URL(link).hostname)) return undefined;
    const [{ data, error }, asked] = await Promise.all([
      db.from('athletes').select('approved, status, is_youth, role, extra_roles, birth_date').eq('id', athleteId).maybeSingle(),
      db.from('signup_requests').select('intake, channel').eq('athlete_id', athleteId),
    ]);
    const person = data as Person | null;
    if (error || asked.error || !person) return undefined;
    if (person.approved !== true || !['active', 'invited'].includes(person.status ?? '')) return undefined;
    if (person.is_youth !== false || isU21(person)) return undefined;
    const requests = (asked.data || []) as Array<{ intake: unknown; channel: string | null }>;
    if (requests.some((r) => r.channel === 'app_ios')) return undefined;
    const born = [person.birth_date, ...requests.map((r) => readJoiner(r.intake)?.birthDate)].filter((d): d is string => !!d);
    return born.length && born.every((d) => !isUnder21({ birth_date: d })) ? link : undefined;
  } catch { return undefined; }
}
