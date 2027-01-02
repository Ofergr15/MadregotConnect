import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRowsParallel } from '@/lib/supabase/paginate';
import { COACH_ID } from '@/lib/constants';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { countsInTotals } from '@/lib/activities/period-totals';
import { withoutTwins } from '@/lib/academy/twins';
import { trackOf } from '@/lib/academy/online';
import { TRACK_RULE_COLS, trackByRule, trackFromFormOn, type TrackRow } from '@/lib/academy/track-rule';
import { pendingAthleteIds } from '@/lib/auth/pending-athletes';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { clubHiddenIds } from '@/lib/youth/world';
import { leaderboardOptOutIds } from '@/lib/records/opt-out';
import { activityLocalDateStr, addDaysToDateStr, resolveGroup } from '@/lib/utils';
import { buildBoard, columnOf, type BoardBase, type BoardMember, type PeriodRange } from './numbers-board';
import { runsOnceOn } from './runs-once';

interface AthleteRow extends TrackRow { id: string; name: string | null; avatar_url: string | null; groups: { name: string | null } | null }
interface RunRow {
  id: string; athlete_id: string; activity_type: string | null; distance: number; duration: number; start_time: string; source: string | null;
}

/**
 * The board of one period, the same for every viewer: the roster of the club board (GET /api/groups/leaderboard),
 * without test accounts, U21 and runners who wait for approval. A failed read throws, never a smaller club.
 */
export async function loadClubBoard(range: PeriodRange): Promise<BoardBase> {
  const db = createServerClient({ revalidateSeconds: 60 });
  const [hidden, pending, once, byForm] = await Promise.all([
    clubHiddenIds(db, testAccountIds(db)), pendingAthleteIds(db), runsOnceOn(db), trackFromFormOn(db),
  ]);
  const { data, error } = await db
    .from('athletes')
    .select(`id, name, avatar_url, is_academy, academy_track${byForm ? `, ${TRACK_RULE_COLS}` : ''}, groups!group_id(name)`)
    .eq('coach_id', COACH_ID)
    .eq('status', 'active');
  if (error) throw error;
  const athletes = ((data || []) as unknown as AthleteRow[]).filter((a) => !hidden.has(a.id) && !pending.has(a.id));
  const ids = athletes.map((a) => a.id);
  if (!ids.length) return buildBoard(range, [], []);

  const [optedOut, rows] = await Promise.all([
    leaderboardOptOutIds(db, ids),
    fetchAllRowsParallel<RunRow>((from, to) => db
      .from('athlete_activities')
      .select('id, athlete_id, activity_type, distance, duration, start_time, source').or(RUNS_ONLY_OR)
      .in('athlete_id', ids)
      .gte('start_time', range.before?.from ?? range.from)
      .lt('start_time', addDaysToDateStr(range.to, 1))
      .order('start_time', { ascending: true }).order('id')
      .range(from, to)
      .returns<RunRow[]>(), 3),
  ]);
  const counted = rows.filter(countsInTotals);
  const members: BoardMember[] = athletes.map((a) => ({
    id: a.id,
    // Nobody chose a track yet = TEAMS, like the academy's other screens (trackOf).
    column: columnOf({
      academy: a.is_academy === true,
      online: (byForm ? trackByRule(a) : trackOf(a.academy_track)) === 'online',
      packIndex: resolveGroup(a.groups?.name).index,
    }),
    optedOut: optedOut.has(a.id),
    name: a.name,
    avatarUrl: a.avatar_url,
  }));
  return buildBoard(range, members, (once ? withoutTwins(counted) : counted)
    .map((r) => ({ athleteId: r.athlete_id, day: activityLocalDateStr(r.start_time), meters: r.distance })));
}
