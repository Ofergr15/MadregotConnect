import type { createServerClient } from '@/lib/supabase/server';
import { heldRoles } from '@/lib/auth/roles';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { resolveFeature } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { isFixtureEmail } from '@/lib/notifications/feedback-recipients';
import { qualitySummaryCopy } from '@/lib/notifications/catalog';
import { notifyAthletes, type NotifyAthleteOptions, type NotifyResult } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { teamSummary } from './team-summary';

/**
 * Items 159-161, `quality_morning_summary`: at 08:00, on the morning after a day with a marked workout, ONE push to the club's
 * coaches and managers: how many ran and how many answered so far. The numbers and what is withheld are ./team-summary.ts's,
 * the page's own; effort and pain stay on the page, a push is read on a lock screen.
 *
 *  - Only to who can open the page it leads to: `quality_summary_page` must be on for them too. Off for everybody = nothing is read.
 *  - The day is taken in `app_settings` (`key` is the primary key) BEFORE the push: two ticks together send once. Who surely
 *    got nothing (no phone took it and no inbox row was written) is tried once more at once; when that is everybody, the day is
 *    given back for the next tick. A push whose answer is not known is not sent again. With nothing to say (no mark, nobody ran, no group that may be shown, nobody to
 *    tell) it is taken too, and the weeks are not read again that hour.
 *  - Any read that fails throws before that: nothing is sent, the tick logs it, and five minutes later it is tried again.
 */

type Db = ReturnType<typeof createServerClient>;
const FEATURE = 'quality_morning_summary' as const;
const PAGE = 'quality_summary_page' as const;
export const QUALITY_SUMMARY_HOUR = 8;
/** `app_settings`: who gets it. 'all' (no row) = the club's coaches and its managers; or 'coaches', or 'managers'. */
export const SUMMARY_TO_KEY = 'quality_summary_to';
export const summaryKey = (sentOn: string) => `${FEATURE}:${sentOn}`;
export const qualitySummaryUrl = (date: string) => `/dashboard/staff/daily-summary?date=${date}`;

interface Person { id: string; approved: boolean | null; email: string | null; role: string | null; extra_roles: string[] | null; is_super_user: boolean | null; is_academy: boolean | null; group_id: string | null }

/** False: another run of the job has it. */
async function takeDay(db: Db, today: string, now: Date): Promise<boolean> {
  const at = now.toISOString();
  const { error } = await db.from('app_settings').insert({ key: summaryKey(today), value: at, updated_at: at });
  if (error && error.code !== '23505') throw error;
  return !error;
}

/** Nobody got it: the next tick may try again. Only this run's own row. */
async function giveBack(db: Db, today: string, now: Date): Promise<void> {
  const { error } = await db.from('app_settings').delete().eq('key', summaryKey(today)).eq('value', now.toISOString());
  if (error) throw error;
}

/** Surely nothing reached them: no phone took it, no answer is open (`unsure`, or `delivered` not known), and no inbox row. */
const gotNothing = (r: PromiseSettledResult<NotifyResult>) =>
  r.status === 'rejected' || (r.value.lost === true && r.value.delivered === 0 && !r.value.unsure);

/** From 08:00 to 09:00. Returns how many were told. Throws when a read fails: then nobody is told anything. */
export async function runQualityMorningSummary(db: Db, now: Date): Promise<number> {
  if (israelNow(now).hour !== QUALITY_SUMMARY_HOUR) return 0;
  const { rows, failed } = await readEnablementRows([FEATURE, PAGE], db as never);
  if (failed) { noteSwallowed('quality-session.morning-summary.switch', new Error('the switch was not read')); return 0; } // five minutes later again
  if (![FEATURE, PAGE].every((f) => rows?.some((r) => r.feature === f && r.enabled))) return 0;

  const today = israelToday(now);
  const { data: kept, error: keptError } = await db.from('app_settings').select('key, value').in('key', [summaryKey(today), SUMMARY_TO_KEY]);
  if (keptError) throw keptError;
  const settings = new Map(((kept || []) as Array<{ key: string; value: string }>).map((r) => [r.key, r.value]));
  if (settings.has(summaryKey(today))) return 0;

  const date = addDaysToDateStr(today, -1);
  const { days: [day] } = await teamSummary(db, date, date, { now });
  if (!day?.total?.ran) { await takeDay(db, today, now); return 0; }

  const [people, youth] = await Promise.all([
    fetchAllRows<Person>((from, to) => db.from('athletes').select('id, approved, email, role, extra_roles, is_super_user, is_academy, group_id').eq('status', 'active').order('id').range(from, to) as never),
    youthAthleteIds(db as never),
  ]);
  if (youth.failed) throw new Error('who is under 21 was not read');
  const to = settings.get(SUMMARY_TO_KEY);
  const facts = (p: Person) => ({ id: p.id, groupId: p.group_id, role: p.role, extraRoles: p.extra_roles ?? [], isAcademy: !!p.is_academy });
  const told = people.filter((p) => {
    if (p.approved === false || isFixtureEmail(p.email) || youth.ids.has(p.id)) return false;
    const roles = heldRoles(p.role, p.extra_roles);
    const manager = roles.includes('admin') || p.is_super_user === true || p.email === SUPER_USER_EMAIL;
    if (!((to !== 'coaches' && manager) || (to !== 'managers' && roles.includes('coach')))) return false;
    return [FEATURE, PAGE].every((f) => resolveFeature(f, rows ?? [], facts(p)).enabled);
  });

  if (!(await takeDay(db, today, now)) || !told.length) return 0;
  const list = told.map((p): NotifyAthleteOptions => ({
    athleteId: p.id, kind: 'quality_summary', category: 'management', tag: summaryKey(today), url: qualitySummaryUrl(date),
    copy: (locale) => qualitySummaryCopy(locale, day),
  }));
  const send = async (some: NotifyAthleteOptions[]) => {
    const results = await notifyAthletes(some);
    return some.filter((_, i) => gotNothing(results[i]));
  };
  let lost = await send(list);
  if (lost.length) lost = await send(lost);
  if (lost.length) noteSwallowed('quality-session.morning-summary', new Error(`${lost.length} of ${list.length} were not sent`));
  if (lost.length === list.length) await giveBack(db, today, now);
  return list.length - lost.length;
}
