import { describe, expect, it } from 'vitest';
import { CLUB_SCOPE_ID, FEATURES, PUBLIC_FEATURE_KEYS, defaultReaches, resolveFeature } from '@/lib/features/flags';

/**
 * Every flag key the native iOS app reads (FeatureKey.allCases + CoachMgmtFlag raw values, b26-cand 28.11).
 * The native source lives in a private repo, so the list is copied here: when the app gains a key, add it
 * here AND to FEATURES. A key the server doesn't know is never returned by /api/features/me, so the app
 * silently keeps it off — that is how the stage-1 comment preview would have shipped dark (28.11).
 * 02.12: + native_academy_action_cards / _home_today / _move_in_band and native_celebrations (night set F branches).
 * 03.12: + native_feed_posts / _feed_composer / _week_open_run / _approve_handoff / _story_prefs (F2 gaps 1-5).
 * 03.12: + 13 keys from the native H1-H13 branches (week setup, mgmt search/quick jobs, release approval, entry queue,
 *        roles resend, feed likers/pinned social/scope/PR badge/run chat, week tomorrow RSVP/session headline).
 * 03.12: + native_run_intervals / native_profile_follows (native H14/H15).
 * 03.12: + 8 keys from the native I4/I5/I6 branches (runner challenges, run post caption, past week summary, teammate
 *        week plan, club leaderboards, composer story place, mgmt not synced, profile PR new 7d).
 * 04.12: + 17 keys from the native K / M branches (rep charts, what's-new unseen, watch alerts tip, team volume profile,
 *        week open today, coach card actions, feed map thumb, podium heights, week past-day tap, profile week ring,
 *        packs sparkline, feed pack today, week swipe, run best km, profile year card, pack week leaderboard, inbox swipe).
 * 04.12: + native_mgmt_today_session / _mgmt_pain_list / _notif_categories_v2 / _academy_next_workout (native M7-M10).
 * 05.12: + native_week_recap / _challenges_hub / _race_hub / _shoes / _staff_athlete / _attendance_day /
 *        _scheduled_composer (native O5-O11; O12 uses the existing native_store).
 * 05.12: + native_annual_story / _feed_delete_own_post / _run_plan_match (native P5b / P5a / P5c).
 * 10.12: + native_dark_mode (R13).
 * 10.12: + native_inbox_kudos / native_mgmt_waiting (native round 16; were missing from FEATURES).
 * 05.12: + native_club_podium (native r16 key, the K9 medal podium; was missing from FEATURES).
 * 11.12 (T96): + 22 keys from native-private o-integration-11 (b26ce8dd0), t75–t79 and t92 that FEATURES
 *        lacked (r18 academy x5, T48/T53/T57–T63, n0312, official results, workout share, mgmt surveys, rsvp ink,
 *        settings design, run status tone, inbox runs today, week type match). valencia_v4 / _v4_extras skipped (Valencia is over).
 * 11.12 (T108): + native_flag_catalog (the staged-rollout screen fed by the /api/features/me catalog).
 * 21.12 (rel-46): + native_offline_reconnect, native_race_day_staff, native_stories_admin, native_server_errors,
 *        native_plan_execution_server, native_signups_pipeline, native_teammate_profile_v2, native_social_notifications.
 * 13.12: + native_academy_online (native r-academy-online, the online academy track).
 * 13.12: + ai_week_suggest (native r-ai-suggest, the coach week-suggestion screen).
 * 13.12: + youth_u21 (native C11 r-u21-app, the youth shell for a u21 caller; owner: stays off).
 * 13.12 (owner F2): + joiners_in_progress (the joiners screen's in-progress list + remind, docs/native-contracts/joiners-in-progress.md).
 * 13.12 (owner F3): + notif_read_sync (mark all read synced across devices, docs/native-contracts/notifications-read-sync.md).
 * 15.12: + the 9 native r-chat-standard keys (native_chat_live / _unread_divider / _history / _reactions / _links /
 *        _photos_v2 / _app_badge, native_run_chat_scroll, native_chat_converge).
 * 15.12: + native_inbox_app_badge (IC-1 r-ic1-badge), native_offline_launch (IC-4 r-ic4-offline-launch).
 * 11.12 (T94b): + native_week_summary (weekly summary card, editor, share, club default, per-range push).
 * 19.12 (46 item 19): + week_km_unified, week_hero_v2, club_v2, dark_mode_v1, mgmt_money_admin_without_flag,
 *        native_feed_pencil_on_bar, native_feed_scope_pack_default, native_new_screen_states, native_roi_set.
 * 22.12: + 9 pending keys of native c2/n3-lifecycle (native_inapp_video, _chat_kit, _mgmt_v4_parity, _mgmt_lifecycle,
 *        _academy_week_shift, _pace_alerts_pref, _after_workout, _coach_publish, _photo_admin).
 * 21.12 (D-04): + native_week_boards_batch (screen 7's grid in one GET api/academy/week-boards).
 * 21.12 (R21): + native_profile_v5_more (profile v5 parity: week strip, joined line, the "עוד" block).
 * 21.12 (feed v5): + native_feed_v5 (the approved 4-feed: פיד header + segments, date headers, the v9 run card).
 * 23.12: + the 11 keys left in the app's pendingServer (FeatureKeyParityTests, r7j): native_mgmt_trends, native_mgmt_money_v5,
 *        native_weather_next, native_weather_pace_hint, native_multi_role, native_ai_summaries, ai_summaries_monthly,
 *        ai_summaries_story, native_white_papers, pro_white_papers_pdf, youth_photos.
 */
const NATIVE_KEYS = [
  "academy_chat_send",
  "academy_coach",
  "academy_pack",
  "academy_pack_attendance",
  "academy_pack_chat",
  "academy_pack_leader",
  "academy_race_plan",
  "academy_read_nudge",
  "academy_register",
  "academy_trainee",
  "academy_week_moments",
  "ai_week_suggest",
  "apple_health",
  "apple_signin",
  "athlete_races",
  "birthday_year_card",
  "club_stats_monthly",
  "club_tab",
  "coach_late",
  "data_check",
  "data_sources",
  "feed_banner",
  "gateway_v4",
  "joiners_in_progress",
  "mgmt_home_v3",
  "native_academy_action_cards",
  "native_academy_bulk_band",
  "native_academy_feel",
  "native_academy_online",
  "native_academy_home_today",
  "native_academy_hub",
  "native_academy_move_in_band",
  "native_academy_next_workout",
  "native_academy_pack_capacity",
  "native_academy_undo_move",
  "native_academy_weekly_report",
  "native_academy_workout_talk",
  "native_account_delete",
  "native_annual_story",
  "native_apple_signin",
  "native_approve_handoff",
  "native_attendance_day",
  "native_benefits",
  "native_bug_report",
  "native_celebrations",
  "native_challenges_hub",
  "native_chat_app_badge",
  "native_chat_converge",
  "native_chat_group_edit",
  "native_chat_history",
  "native_chat_links",
  "native_chat_live",
  "native_chat_mute",
  "native_chat_photos",
  "native_chat_photos_v2",
  "native_chat_reactions",
  "native_chat_unread_divider",
  "native_club_leaderboards",
  "native_club_podium",
  "native_club_stories",
  "native_club_today",
  "native_club_updates",
  "native_coach_card_actions",
  "native_composer_story_place",
  "native_core_perks",
  "native_crash_reports",
  "native_dark_mode",
  "native_design_n0312",
  "native_entry_queue_search",
  "native_feed_comment_preview",
  "native_feed_composer",
  "native_feed_delete_own_post",
  "native_feed_likers",
  "native_feed_map_thumb",
  "native_feed_pack_today",
  "native_feed_posts",
  "native_feed_pr_badge",
  "native_feed_run_chat",
  "native_feed_scope",
  "native_feed_v5",
  "native_flag_catalog",
  "native_foreground_refresh",
  "native_inbox_app_badge",
  "native_inbox_fold_likes",
  "native_inbox_fold_runs",
  "native_inbox_kudos",
  "native_inbox_prefs",
  "native_inbox_runs_today",
  "native_inbox_swipe_actions",
  "native_keyboard_forms",
  "native_mentions",
  "native_messages_results",
  "native_metrickit",
  "native_mgmt_access",
  "native_mgmt_athletes",
  "native_mgmt_attendance",
  "native_mgmt_birthdays",
  "native_mgmt_coach_insights",
  "native_mgmt_coach_tools",
  "native_mgmt_content",
  "native_mgmt_control_room",
  "native_mgmt_data_check",
  "native_mgmt_day_session",
  "native_mgmt_entry_queue",
  "native_mgmt_finance",
  "native_mgmt_groups",
  "native_mgmt_leads",
  "native_mgmt_manager_home_v2",
  "native_mgmt_messages",
  "native_mgmt_not_synced",
  "native_mgmt_numbers",
  "native_mgmt_onboarding_funnel",
  "native_mgmt_pack_board",
  "native_mgmt_pack_moves",
  "native_mgmt_pack_stories",
  "native_mgmt_packs",
  "native_mgmt_pain",
  "native_mgmt_pain_list",
  "native_mgmt_people",
  "native_mgmt_plan_builder",
  "native_mgmt_plan_history",
  "native_mgmt_podium_admin",
  "native_mgmt_push_health",
  "native_mgmt_quick_actions",
  "native_mgmt_registrations",
  "native_mgmt_release_rehearsal",
  "native_mgmt_review",
  "native_mgmt_rewards",
  "native_mgmt_roles",
  "native_mgmt_scheduled",
  "native_mgmt_signup_tests",
  "native_mgmt_staff_week",
  "native_mgmt_surveys",
  "native_mgmt_team_volume",
  "native_mgmt_today_session",
  "native_mgmt_tool_search",
  "native_mgmt_training",
  "native_mgmt_u21_admin",
  "native_mgmt_users",
  "native_mgmt_waiting",
  "native_official_results",
  "native_notif_categories_v2",
  "native_official_results",
  "native_offline_launch",
  "native_offline_reconnect",
  "native_onboarding_setup",
  "native_pack_chat",
  "native_pack_runs",
  "native_pack_standings",
  "native_pack_week_leaderboard",
  "native_packs_sparkline",
  "native_past_week_summary",
  "native_photos",
  "native_pinned_social",
  "native_plan_execution_server",
  "native_plan_story",
  "native_podium_real_heights",
  "native_practice",
  "native_profile_attention",
  "native_profile_follows",
  "native_profile_pr_new_7d",
  "native_profile_record_ranks",
  "native_profile_setup_card",
  "native_profile_v5_more",
  "native_profile_week_ring",
  "native_profile_year_card",
  "native_push_links",
  "native_race_day_staff",
  "native_race_history",
  "native_race_hub",
  "native_release_approval",
  "native_resend_workout",
  "native_reviewer_polish",
  "native_roles_resend_push",
  "native_rsvp_ink",
  "native_run_best_km",
  "native_run_chat_polish",
  "native_run_chat_scroll",
  "native_run_intervals",
  "native_run_linked",
  "native_run_plan_match",
  "native_run_post_caption",
  "native_run_records",
  "native_run_rep_charts",
  "native_run_reps_target",
  "native_run_route",
  "native_run_share",
  "native_run_status_tone",
  "native_runner_challenges",
  "native_same_number",
  "native_scheduled_composer",
  "native_score_explain",
  "native_self_group_change",
  "native_server_errors",
  "native_settings_design",
  "native_share_v2",
  "native_shoes",
  "native_signups_pipeline",
  "native_social_notifications",
  "native_staff_athlete",
  "native_staff_pin",
  "native_store",
  "native_store_orders",
  "native_stories_admin",
  "native_story_prefs",
  "native_strava_signin",
  "native_surveys",
  "native_team_volume_profile",
  "native_teammate_profile_v2",
  "native_teammate_week_plan",
  "native_update_gate",
  "native_waiting_close",
  "native_waiting_money",
  "native_waiting_reports",
  "native_waiting_setup",
  "native_watch_alerts_tip",
  "native_watch_sent_status",
  "native_week_left",
  "native_week_open_run",
  "native_week_open_today",
  "native_week_past_day_direct",
  "native_week_recap",
  "native_week_session_headline",
  "native_week_setup_progress",
  "native_week_share",
  "native_week_summary",
  "native_week_swipe",
  "native_week_ten",
  "native_week_tomorrow_rsvp",
  "native_week_type_match",
  "native_week_where",
  "native_whats_new_unseen",
  "native_workout_share",
  "new_record_sheet",
  "notif_prefs",
  "notif_read_sync",
  "notif_settings_v2",
  "perf_cache_first",
  "perf_get_memo",
  "perf_server_shapes",
  "photos_social",
  "profile_badges",
  "profile_edit",
  "profile_trend",
  "program_files",
  "race_live_phone",
  "records_tab",
  "run_chat",
  "run_detail_v2",
  "run_together",
  "season_program",
  "signin_magic",
  "strength_training",
  "teammate_full",
  "u21_entry",
  "valencia_v3",
  "valencia_v4",
  "valencia_v4_extras",
  "week_summary",
  "wellness_strip",
  "youth_u21",
  // 19.12 (46 item 19)
  "week_km_unified",
  "week_hero_v2",
  "club_v2",
  "dark_mode_v1",
  "mgmt_money_admin_without_flag",
  "native_feed_pencil_on_bar",
  "native_feed_scope_pack_default",
  "native_new_screen_states",
  "native_roi_set",
  "native_inapp_video",
  "native_chat_kit",
  "native_mgmt_v4_parity",
  "native_mgmt_lifecycle",
  "native_academy_week_shift",
  "native_pace_alerts_pref",
  "native_after_workout",
  "native_coach_publish",
  "native_photo_admin",
  "native_pack_requests",
  "native_registrations_v2",
  "native_week_boards_batch",
  "native_mgmt_trends",
  "native_mgmt_money_v5",
  "native_weather_next",
  "native_weather_pace_hint",
  "native_multi_role",
  "native_ai_summaries",
  "native_white_papers",
  "ai_summaries_monthly",
  "ai_summaries_story",
  "pro_white_papers_pdf",
  "youth_photos",
] as const;


/** Owner 22.12: staff screens the app shows by default; the row is their kill switch. Everything else defaults off. */
const DEFAULT_ON: readonly string[] = [
  'native_mgmt_lifecycle', 'native_pack_requests', 'native_registrations_v2',
  // T-13, only for the people their routes answer (DEFAULT_AUDIENCE, t13SwitchDefaults.test.ts).
  'native_mgmt_v4_parity', 'native_mgmt_registrations', 'native_mgmt_onboarding_funnel', 'native_mgmt_numbers', 'native_mgmt_control_room',
  // 23.12: kill switches of screens the app already shows by default (its FeatureDefaults).
  'native_mgmt_trends', 'native_mgmt_money_v5', 'native_weather_next',
];

describe('native feature keys are all known to the server', () => {
  it('every native key is in FEATURES', () => {
    const missing = NATIVE_KEYS.filter((k) => !(k in FEATURES));
    expect(missing).toEqual([]);
  });
  it('every native key is off by default, but the default-on staff screens', () => {
    const on = NATIVE_KEYS.filter((k) => (FEATURES as Record<string, { defaultEnabled: boolean }>)[k]?.defaultEnabled);
    expect([...on].sort()).toEqual([...DEFAULT_ON].sort());
  });
});

describe('youth_u21 (X2, owner 13.12: stays off)', () => {
  it('is in FEATURES, default off, and not readable signed out', async () => {
    const { PUBLIC_FEATURE_KEYS } = await import('@/lib/features/flags');
    expect((FEATURES as Record<string, { defaultEnabled: boolean }>).youth_u21).toMatchObject({ defaultEnabled: false });
    expect(PUBLIC_FEATURE_KEYS).not.toContain('youth_u21');
  });
});

describe('23.12 kill switches (the app shows these by default)', () => {
  // The app fills a key the server does not name with its own default (FeatureDefaults.on), for every signed-in caller.
  // The row must give the same answer, so adding it changes nothing until somebody writes an enablement row.
  const ON = ['native_mgmt_trends', 'native_mgmt_money_v5', 'native_weather_next'] as const;
  const runner = { isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };

  it.each(ON)('%s answers "on" to everyone by default, as the app does, and a club row turns it off', (key) => {
    expect(resolveFeature(key, [], { id: 'a1', role: 'runner' }).enabled).toBe(true);
    expect(defaultReaches(key, runner)).toBe(true);
    const off = [{ feature: key, scope_type: 'club' as const, scope_id: CLUB_SCOPE_ID, enabled: false }];
    expect(resolveFeature(key, off, { id: 'a1', role: 'runner' }).enabled).toBe(false);
  });

  it('none of the new keys is readable signed out', () => {
    for (const k of [...ON, 'native_weather_pace_hint', 'native_multi_role', 'native_ai_summaries', 'ai_summaries_monthly',
      'ai_summaries_story', 'native_white_papers', 'pro_white_papers_pdf', 'youth_photos'] as const) {
      expect(PUBLIC_FEATURE_KEYS, k).not.toContain(k);
    }
  });
});
