/**
 * Item 142: which messages are a send to a GROUP, and wait for the owner's yes while `send_approval_gate` is on.
 *
 * Only an exempt kind goes without asking. A key that is on no list is a group send too: a new sender is held until
 * somebody puts it on a list (sendApprovalKinds.test.ts fails before that).
 */

/**
 * THE ONE LIST THE OWNER DECIDES ON. Each answer is one word: 'held' = waits for his yes, 'exempt' = goes at once.
 * The first three are kinds. `one_person:` = a group kind that this time is for one person (toOnePerson, send-approval.ts).
 */
export const OWNER_ASKED: Record<string, 'held' | 'exempt'> = {
  race_live: 'held', // live race messages, to whoever follows; useless when late, so 'exempt' is suggested
  feed_post: 'held', // a member's own post, to their pack; 'exempt' is suggested (then a post by staff goes at once too)
  post_workout_prompt: 'exempt', // "how was the workout", to one runner after their own run
  'one_person:own_week': 'held', // one trainee's own week, published or changed
  'one_person:read_nudge': 'held', // "you did not read it yet", to one person
};

export const GROUP_KINDS: readonly string[] = [
  'plan_published', 'plan_changed', 'plan_ready', 'custom', 'survey', 'survey_reminder', 'survey_reminder_all', 'survey_reminder_answered', 'training_before', 'day_session', 'day_session_late',
  'event_new', 'event_tomorrow', 'event_registration_closing', 'event_cancelled', 'club_update', 'club_story', 'cheer', 'perk_new',
  'photos_import', 'session_photos', 'podium_round', 'podium_reminder',
  'academy_week_moment', 'academy_read_nudge', 'academy_move_in_nudge', 'academy_test_request',
  // A push that names no kind is known by its category (lib/push-deliveries).
  'news', 'program', 'coach', 'workouts', 'teammates', 'teammate_runs', 'events', 'management', 'sharing', 'photos', 'group_chat', 'other',
];

export const EXEMPT_KINDS: readonly string[] = [
  // Automatic, about one thing one person did.
  'like', 'kudos', 'comment', 'mention', 'follow', 'coach_kudos', 'coach_comment', 'kudos_activity', 'club_update_mention', 'photos_tagged',
  // A conversation. A staff message to a pack's chat is held by its sender (`groupSend`, lib/group-chat/push-server.ts).
  'group_chat_message', 'group_chat_mention', 'youth_message', 'member_message', 'coach_message', 'feedback_reply', 'feedback_answer', 'academy_message', 'academy_feedback',
  'pain_reply', 'workout_share', 'workout_share_response',
  // One runner's own training and watch. A send to many leaves `plan_pushed` and `watch_sync` unsaid (watchMessageHeld, send-approval.ts).
  'plan_pushed', 'watch_disconnected', 'watch_evening', 'watch_sync', 'workout_detected', 'activity_sync_editor', 'shoe_limit',
  'connect_source', 'day_session_watch', 'workout_delivery_failed', 'academy_morning', 'pain_followup',
  // One runner's own numbers. The Saturday recap goes out as 'achievements' (cron/tick RECAP_PHONE_KIND).
  'badge', 'record', 'weekly_recap', 'weekly_report', 'week_summary', 'birthday_year', 'annual_story', 'race_official_result_self', 'achievements',
  // Members among themselves.
  'meetup_posted', 'meetup_request', 'meetup_joined', 'meetup_accepted', 'meetup_promoted', 'meetup_message', 'meetup_time_changed', 'meetup_cancelled',
  'meetup_reminder', 'meetup_soon',
  // One person's account, pack, money, academy.
  'approval', 'account-linked', 'email_added', 'sign_in_changed', 'role_granted', 'story_editor', 'pack_moved', 'pack_welcome', 'pack_join', 'core_welcome', 'entry_nudge',
  'setup_snapshot', 'payment_reminder', 'review_resolved', 'podium_update',
  'academy_joined', 'academy_removed', 'academy_coach_assigned', 'academy_coach_added', 'academy_coach_role_removed', 'academy_trainee_assigned',
  'academy_trainee_joined', 'academy_trainee_removed', 'academy_band_set', 'academy_band_missing', 'academy_band_missing_no_coach', 'academy_pace_update',
  'academy_plan_saved', 'academy_missed_week', 'academy_missed_streak', 'academy_link_broken', 'academy_questions_answered', 'academy_goal_set',
  'academy_goal_changed', 'academy_goal_result', 'academy_test_invite', 'academy_test_before', 'academy_test_after', 'academy_test_confirmed',
  'academy_test_other_time', 'academy_test_submitted', 'academy_test_approved', 'academy_test_rejected', 'academy_test_analysis', 'academy_applicant',
  'ask_coach_leader', 'ask_coach_unhandled', 'missed_streak_leader',
  // To the staff.
  'signup_request', 'feedback_alert', 'quality_session', 'quality_summary', 'session_folder', 'session_folder_failed', 'sync_stalled', 'program_week_missing', 'plan_deadline',
  'plan_lock_release', 'plan_parse_done', 'plan_parse_failed', 'plan_timed_stopped', 'week_setup_done', 'content_draft', 'race_official_result',
  'champions_pending', 'result_approval', 'group_change_request', 'account_delete_request', 'problem_report', 'content_report', 'availability_change',
  'pain_report', 'pain_no_checkin', 'store_order', 'podium_approval', 'podium_locked', 'video_budget', 'push_approval', 'push_health', 'push_test',
  'move_check', 'patrick', 'send_approval',
  // It passed the gate before the night put it off (lib/push.ts quiet hours).
  'quiet_deferred',
];

const EXEMPT = new Set(EXEMPT_KINDS);

/** `kinds`: every name this send has. One exempt name is enough. */
export const isGroupSend = (...kinds: Array<string | null | undefined>): boolean => !kinds.some((k) => !!k && (EXEMPT.has(k) || OWNER_ASKED[k] === 'exempt'));
