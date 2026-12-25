import { activityLocalDateStr } from '@/lib/utils';
import { academyBoardUrl } from './deep-links';

type Db = { from: (table: string) => any };

/**
 * Where a coach's reply to a post-run report lands (launch N22). The club's feedback page
 * (`/dashboard/feedback?activity=`) carries club RSVP and nutrition and is not in an
 * academy trainee's nav; an academy member lands on their board, on that run's day.
 * Best-effort: any failed read keeps the club link.
 *
 * `feedback=<workout_feedback.id>` rides on every shape: a report about no run had nothing
 * in its url that named it, so the app could not open its thread. An extra parameter only —
 * the web pages and the released apps read `activity` / `open` and ignore it.
 */
export async function feedbackReplyUrl(
  supabase: Db,
  athleteId: string,
  garminActivityId: number | string | null | undefined,
  feedbackId: string,
): Promise<string> {
  const named = (url: string) => `${url}${url.includes('?') ? '&' : '?'}feedback=${encodeURIComponent(feedbackId)}`;
  const club = named(garminActivityId ? `/dashboard/feedback?activity=${garminActivityId}` : '/dashboard');
  try {
    const { data: me } = await supabase.from('athletes').select('is_academy').eq('id', athleteId).maybeSingle();
    if (!(me as { is_academy?: boolean } | null)?.is_academy) return club;
    let open: string | null = null;
    if (garminActivityId) {
      const { data: act } = await supabase
        .from('athlete_activities')
        .select('start_time')
        .eq('athlete_id', athleteId)
        .eq('garmin_activity_id', garminActivityId)
        .maybeSingle();
      const start = (act as { start_time?: string } | null)?.start_time;
      if (start) open = activityLocalDateStr(start);
    }
    return named(academyBoardUrl({ open }));
  } catch {
    return club;
  }
}

/**
 * The Program page on the week a watch push is about (plan_pushed), so next week's plan sent early does not open this
 * week. `week` = that plan week's Sunday, YYYY-MM-DD. The web page has always read it; apps that don't read it match on
 * the path only and open the program as before.
 */
export function programWeekUrl(weekStartDate: string): string {
  return `/dashboard/program?week=${encodeURIComponent(weekStartDate)}`;
}

/** A member: the Program page on that week. An academy member: the board on the first day the push carried (plan_pushed). */
export function planPushedUrl(isAcademy: boolean | null | undefined, weekStartDate: string, days: number[]): string {
  if (!isAcademy) return programWeekUrl(weekStartDate);
  const first = days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b)[0];
  if (first == null) return academyBoardUrl();
  const d = new Date(`${weekStartDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + first);
  return academyBoardUrl({ open: d.toISOString().slice(0, 10) });
}
