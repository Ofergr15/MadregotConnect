import * as Sentry from '@sentry/nextjs';
import type { createServerClient } from '@/lib/supabase/server';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { isMember } from '@/lib/groups/pack-manage-right';
import { appBuilds } from './app-build';
import { pushReach } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelToday } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;

/**
 * The numbers on the owner's monitoring screen, which lives outside the app and outside this server so that it still
 * answers when they are down. It reads Sentry, so the tick leaves the numbers there as one log line every 5 minutes.
 *
 * ONLY COUNTS. No name, id, address or date of anybody, and nothing a count of one could say about a person beyond that
 * somebody signed up. A new field here goes to an outside service: it must stay a number.
 */
export const COUNTS_LINE = 'club_counts';

export interface ClubCounts {
  members: number;
  /** Opened the app or the website for the first time today (Israel). */
  joined_today: number;
  active_today: number;
  active_week: number;
  never_opened: number;
  garmin: number;
  push: number;
  /** Sign-up forms sent today, whatever became of them. */
  signups_today: number;
  signups_waiting: number;
  /** Members by the build of the iPhone app they opened last (app-build.ts): "64:12,57:3". Only digits and dots. */
  app_versions: string;
}

interface Member {
  id: string; status: string | null; approved: boolean | null;
  first_seen_at: string | null; last_seen_at: string | null; garmin: boolean | null;
}

const DAY = 86_400_000;
/** Throws when any part was not read: a number that is quietly too small would be read as people leaving. */
export async function clubCounts(db: Db, now = new Date()): Promise<ClubCounts> {
  const today = israelToday(now);
  const isToday = (iso: string | null) => !!iso && israelToday(new Date(iso)) === today;
  const [rows, tests, builds, forms, waiting] = await Promise.all([
    fetchAllRows<Member>((from, to) => db.from('athletes')
      .select('id, status, approved, first_seen_at, last_seen_at, garmin:has_garmin').eq('coach_id', COACH_ID).order('id').range(from, to)),
    testAccountIds(db, { orThrow: true }),
    appBuilds(db, now),
    fetchAllRows<{ created_at: string }>((from, to) => db.from('signup_requests')
      .select('created_at').gte('created_at', new Date(now.getTime() - DAY - 3_600_000).toISOString()).order('id').range(from, to)),
    fetchAllRows<{ id: string }>((from, to) => db.from('signup_requests').select('id').eq('status', 'pending').order('id').range(from, to)),
  ]);
  const members = rows.filter((m) => isMember(m) && !tests.has(m.id));
  const ids = new Set(members.map((m) => m.id));
  const reach = await pushReach([...ids]);
  if (!reach) throw new Error('push devices were not read');

  const versions = new Map<string, number>();
  for (const [id, build] of builds) if (ids.has(id)) versions.set(build, (versions.get(build) ?? 0) + 1);

  return {
    members: members.length,
    joined_today: members.filter((m) => isToday(m.first_seen_at)).length,
    active_today: members.filter((m) => isToday(m.last_seen_at)).length,
    active_week: members.filter((m) => m.last_seen_at && now.getTime() - Date.parse(m.last_seen_at) < 7 * DAY).length,
    never_opened: members.filter((m) => !m.last_seen_at).length,
    garmin: members.filter((m) => m.garmin).length,
    push: members.filter((m) => (reach.get(m.id)?.devices ?? 0) > 0).length,
    signups_today: forms.filter((f) => isToday(f.created_at)).length,
    signups_waiting: waiting.length,
    app_versions: [...versions].sort((a, b) => b[0].localeCompare(a[0], 'en', { numeric: true })).slice(0, 8).map(([v, n]) => `${v}:${n}`).join(','),
  };
}

/** One line for the screen. Never throws and never fails the tick: with no line the screen says the numbers are old. */
export async function reportClubCounts(db: Db): Promise<void> {
  try {
    // In the line's own text: Sentry refuses to search by an attribute that it has never been sent.
    Sentry.logger.info(`${COUNTS_LINE} ${JSON.stringify(await clubCounts(db))}`);
    await Sentry.flush(2000);
  } catch (err) {
    console.error('[monitor] club counts not read:', errorCode(err));
  }
}
