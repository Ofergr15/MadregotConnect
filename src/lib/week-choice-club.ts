import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { DEFAULT_WEEK, PLAN_WEEK, type WeekChoice } from '@/lib/week-choice';

/**
 * The week for a count that no request asks for (a badge after a sync, the AI coach's tool) or whose callers never
 * say which week they want (an event's 8-week average): the club's own switch, `native_week_sun_sat`. With its club
 * row on, the app and the website count Sunday to Saturday, so these do too. Off, or not read = the Monday week.
 *
 * A route a screen asks for km takes `weekChoiceOf(request)` and not this: an installed app that does not send
 * `week=plan` writes Monday to Sunday over the answer.
 */
export async function clubWeekChoice(db: ReturnType<typeof createServerClient>): Promise<WeekChoice> {
  return (await clubSwitchOn('native_week_sun_sat', db)) ? PLAN_WEEK : DEFAULT_WEEK;
}
