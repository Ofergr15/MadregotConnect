import type { FeatureKey, Resolution } from '@/lib/features/flags';

/**
 * Switches whose screens are whole only from a given build of the iPhone app. A row for MANY people (club, academy, role, pack) is told to the
 * app only from that build on, so it can be turned on once and each person gets the screens when they update; an older build stays as it is.
 * In build 57 `native_new_look` stops the bell and the settings of the profile, which is why this exists.
 * A person's own row is not touched: it was given by hand, to somebody whose build is known.
 */
const FROM_64: readonly FeatureKey[] = [
  // Members.
  'native_new_look', 'native_profile_one_page', 'native_settings_personal_read', 'native_club_numbers', 'native_feed_new', 'native_today_v28g',
  'native_day_detail_r17', 'native_postrun_sheet', 'native_postrun_v5', 'native_report_sheet_v28b', 'native_pain_followup_r8', 'native_comments_r8',
  'native_run_record_line', 'native_run_page_more', 'native_run_file', 'native_run_kind_from_plan', 'native_training_log', 'native_week_vs_plan',
  'native_month_story', 'runner_month_story', 'native_settings_search', 'native_settings_signout_sheet', 'native_help_about_r3',
  'native_edge_states_r10', 'native_my_week_text', 'native_event_calendar', 'native_strava_connected_r2', 'native_connect_staff_hint',
  'native_older_garmin_runs', 'native_connect_both_line', 'native_profile_setup', 'native_week_tab_homes', 'native_second_workout_app',
  'native_chat_bubbles', 'native_chat_look', 'native_messages_by_bell', 'native_messages_new', 'native_member_chat', 'native_next_race',
  'native_birthday_video', 'native_bell_window', 'native_open_once', 'native_week_saved_at_once', 'native_inbox_keeps_place', 'week_km_unified',
  'native_inapp_video',
  // The new management area, the one planner and the book: staff.
  'native_mgmt_two_tabs', 'native_mgmt_applicant_card', 'native_polls_page', 'native_one_planner', 'native_send_anyone', 'group_weeks',
  'native_one_workout_book', 'native_library_r3', 'workout_book_history', 'workout_book_tidy', 'packs_both', 'academy_open_packs',
];
export const MIN_APP_BUILD: ReadonlyMap<FeatureKey, number> = new Map(FROM_64.map((k) => [k, 64]));

/** The app says its build in the user agent it sends anyway ("Madregot/64 CFNetwork/…"). null = not the app (the website, a job); 0 = an app that does not say. */
export function callingAppBuild(userAgent: string | null | undefined): number | null {
  const ua = userAgent ?? '';
  const build = /^Madregot\w*\/(\d{1,6})(?:\.[\d.]*)?(?:\s|$)/.exec(ua)?.[1];
  if (build) return Number(build);
  return /\bCFNetwork\//.test(ua) ? 0 : null;
}

/** Is this switch held back for this build? Only a row for many people is. */
export function heldForBuild(feature: FeatureKey, source: Resolution['source'] | undefined, build: number | null): boolean {
  if (build === null || !source || source.scopeType === 'athlete') return false;
  const min = MIN_APP_BUILD.get(feature);
  return min !== undefined && build < min;
}
