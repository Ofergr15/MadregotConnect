/**
 * The tables of the pack's evening map (migration 469): which evening it is, and everything that deletes from them. Small on
 * purpose: leaving the club, the nightly job and "only me" need this and not the map (server.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { israelDateTime, israelLocalToIso } from '@/lib/survey-reminders';
import { addDaysToDateStr } from '@/lib/utils';

type Db = SupabaseClient;

export const LINES_TABLE = 'evening_map_lines';
export const SQUARES_TABLE = 'evening_map_squares';
export const PEOPLE_TABLE = 'evening_map_people';

export const FROM_HOUR = 16;
/** Israel time. The map is made once an evening, of what the server has by then. */
export const PUBLISH_AT = '21:30';
const SQUARE_DAYS = 90;

/** `publishAt`: the moment whose runs are on it. */
export interface Evening { date: string; publishAt: string; asOf: string; showUntil: string }

/** "2026-12-29T21:30:00+02:00": Israel's clock with its distance from UTC that day. */
function stamp(iso: string): string {
  const { date, time } = israelDateTime(iso);
  const hours = Math.round((Date.parse(`${date}T${time}:00Z`) - Date.parse(iso)) / 3_600_000);
  return `${date}T${time}:00+${String(hours).padStart(2, '0')}:00`;
}

/** From 16:00 in Israel this evening; before that, last evening. */
export function eveningAt(now: Date): Evening {
  const { date: today, time } = israelDateTime(now.toISOString());
  const date = Number(time.slice(0, 2)) >= FROM_HOUR ? today : addDaysToDateStr(today, -1);
  const publishAt = israelLocalToIso(date, PUBLISH_AT)!;
  return { date, publishAt, asOf: stamp(publishAt), showUntil: stamp(israelLocalToIso(addDaysToDateStr(date, 1), `${FROM_HOUR}:00`)!) };
}

/** Deletes lines. Never throws: they are left out of every answer anyway, and purgeEveningMap takes what stayed. */
export async function forget(db: Db, column: 'activity_id' | 'athlete_id', ids: string[], table: string = LINES_TABLE): Promise<void> {
  try {
    const { error } = await db.from(table).delete().in(column, ids);
    if (error && !isMissingTable(error)) throw error;
  } catch (err) {
    noteSwallowed('evening-map.forget', err);
  }
}

/** The runner marked this run "only me". (A deleted run takes its line along by itself: ON DELETE CASCADE.) */
export const forgetEveningRun = (db: Db, activityId: string) => forget(db, 'activity_id', [activityId]);

/** They left the club or deleted their account: the row in `athletes` stays, so nothing cascades. That they were
 * on tonight's map stays marked until the night (PEOPLE_TABLE, no place in it), or they could enter a second one. */
export async function forgetEveningMember(db: Db, athleteId: string): Promise<void> {
  await Promise.all([forget(db, 'athlete_id', [athleteId]), forget(db, 'athlete_id', [athleteId], SQUARES_TABLE)]);
}

/** By age, every night (api/cron/retention): lines of earlier evenings, squares nobody used for 90 days. */
export async function purgeEveningMap(db: Db, now = new Date()): Promise<{ failed: string[] }> {
  const { date } = eveningAt(now);
  const failed: string[] = [];
  for (const [table, column, before] of [[LINES_TABLE, 'evening', date], [PEOPLE_TABLE, 'evening', date], [SQUARES_TABLE, 'used_on', addDaysToDateStr(date, -SQUARE_DAYS)]] as const) {
    try {
      const { error } = await db.from(table).delete().lt(column, before);
      if (error && !isMissingTable(error)) failed.push(`${table}: ${error.code ?? 'error'}`);
    } catch {
      failed.push(`${table}: error`);
    }
  }
  return { failed };
}
