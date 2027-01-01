import type { SupabaseClient } from '@supabase/supabase-js';
import { wholeDate } from '@/lib/academy/import-form';
import { isU21 } from '@/lib/academy/u21';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { readJoiner } from '@/lib/join-flow/joiner';
import { readNativeMinVersion } from '@/lib/native/min-version';
import { appMailOn } from './app-mail';

/** Where the iPhone app is downloaded from. The setting's own check also lets itunes.apple.com through; a person is not sent there. */
const DOWNLOAD_HOSTS = ['testflight.apple.com', 'apps.apple.com'];

interface Person { approved: boolean | null; status: string | null; is_youth: boolean | null; role: string | null; extra_roles?: unknown; birth_date: string | null }

/**
 * The birth dates they gave before they had an account of their own, on the club's form (signup_requests) and on the academy's
 * (academy_candidates), and where each request came from. null when either could not be read.
 */
async function formAnswers(db: SupabaseClient, athleteId: string): Promise<{ given: Array<{ date: string; approved: boolean }>; fromApp: boolean } | null> {
  const [club, academy] = await Promise.all([
    db.from('signup_requests').select('intake, status, channel').eq('athlete_id', athleteId),
    db.from('academy_candidates').select('intake').eq('athlete_id', athleteId),
  ]);
  if (club.error || academy.error) return null;
  const requests = (club.data || []) as Array<{ intake: unknown; status: string | null; channel: string | null }>;
  const dates = [
    ...requests.map((r) => ({ date: readJoiner(r.intake)?.birthDate ?? null, approved: r.status === 'approved' })),
    ...((academy.data || []) as Array<{ intake: { birthDate?: unknown } | null }>).map((c) => ({ date: wholeDate(c.intake?.birthDate), approved: true })),
  ];
  return { given: dates.flatMap(({ date, approved }) => (date ? [{ date, approved }] : [])), fromApp: requests.some((r) => r.channel === 'app_ios') };
}

/**
 * The birth date they gave on the sign-up form, for the person alone. An account that was just approved may have none of its own, and this
 * never writes it there: inside, they see it filled in and save it themselves. Never from a club request nobody approved, and only
 * when their answers agree. `under21` counts every answer; a failed read answers true: they keep the website, which works for everybody.
 */
export async function askedBirthDate(db: SupabaseClient, athleteId: string): Promise<{ date: string | null; under21: boolean }> {
  try {
    const answers = await formAnswers(db, athleteId);
    if (!answers) return { date: null, under21: true };
    const dates = new Set(answers.given.filter((g) => g.approved).map((g) => g.date));
    return { date: dates.size === 1 ? [...dates][0] : null, under21: answers.given.some((g) => isUnder21({ birth_date: g.date })) };
  } catch { return { date: null, under21: true }; }
}

/**
 * The link to the iPhone app for one approved member (`approved_app_link`): the `updateUrl` of the app setting `native_min_version`,
 * the same link the app's own update button opens. undefined = say nothing: the switch is off, there is no such link, the person is
 * not approved or not in the club, they asked to join from the app and so have it, or they are known to be under 21: marked so, or by a birth date on the account or on either form. With no birth date
 * the link is given (2027-01-01): whoever asked before the form had one got the website's steps, and the same link is open to everybody on the site. Never throws: an approval never waits for it.
 */
export async function approvedAppLink(db: SupabaseClient, athleteId: string | null | undefined): Promise<string | undefined> {
  if (!athleteId || !(await appMailOn('approved_app_link', db))) return undefined;
  try {
    const link = (await readNativeMinVersion(db as never))?.updateUrl;
    if (!link || !DOWNLOAD_HOSTS.includes(new URL(link).hostname)) return undefined;
    const [{ data, error }, asked] = await Promise.all([
      db.from('athletes').select('approved, status, is_youth, role, extra_roles, birth_date').eq('id', athleteId).maybeSingle(),
      formAnswers(db, athleteId),
    ]);
    const person = data as Person | null;
    if (error || !asked || !person) return undefined;
    if (person.approved !== true || !['active', 'invited'].includes(person.status ?? '')) return undefined;
    if (person.is_youth !== false || isU21(person)) return undefined;
    if (asked.fromApp) return undefined;
    const born = [person.birth_date, ...asked.given.map((g) => g.date)].filter((d): d is string => !!d);
    return born.every((d) => !isUnder21({ birth_date: d })) ? link : undefined;
  } catch { return undefined; }
}
