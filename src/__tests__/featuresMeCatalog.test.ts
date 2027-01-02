import { describe, expect, it, vi } from 'vitest';
import { CLOSED_FEATURES, FEATURES, FEATURE_KEYS, OFFERED_FEATURE_KEYS, SERVER_READ_FEATURES } from '@/lib/features/flags';

/**
 * T93: GET /api/features/me adds `catalog` (every FEATURES key with its label) for callers who
 * may manage flags, so the native staged-rollout screen can list them all. A runner gets no
 * catalog field at all.
 */
type Caller = { athleteId: string; isStaff: boolean; isSuperUser: boolean; role: string; roles: string[] };
let caller: Caller = { athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner', roles: [] };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/features/server', () => ({
  featureResolutions: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, { enabled: false }])),
}));

const { GET } = await import('@/app/api/features/me/route');

interface CatalogEntry { key: string; label: string; defaultEnabled: boolean; adminOnly: boolean }
interface Body { features: Record<string, boolean>; manage: string[]; catalog?: CatalogEntry[] }

async function call(c: Caller): Promise<{ body: Body; cc: string }> {
  caller = c;
  const r = await GET(new Request('https://x.test/api/features/me'));
  return { body: (await r.json()) as Body, cc: r.headers.get('cache-control') || '' };
}

describe('GET /api/features/me catalog', () => {
  it('a regular runner gets no catalog field', async () => {
    const { body, cc } = await call({ athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner', roles: [] });
    expect(body.manage).toEqual([]);
    expect('catalog' in body).toBe(false);
    expect(Object.keys(body.features)).toEqual(FEATURE_KEYS.filter((k) => !SERVER_READ_FEATURES.includes(k)));
    expect(cc).toBe('private, no-store');
  });

  it('a coach with a manage list gets the full catalog', async () => {
    const { body, cc } = await call({ athleteId: 'c1', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] });
    expect(body.manage.length).toBeGreaterThan(0);
    expect(body.catalog).toHaveLength(OFFERED_FEATURE_KEYS.length);
    expect(cc).toBe('private, no-store');
  });

  it('an admin gets every FEATURES key with its label, default and adminOnly', async () => {
    const { body } = await call({ athleteId: 'ad1', isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'] });
    const catalog = body.catalog ?? [];
    expect(catalog).toHaveLength(Object.keys(FEATURES).length - CLOSED_FEATURES.length);
    expect(catalog.map((e) => e.key).sort()).toEqual([...OFFERED_FEATURE_KEYS].sort());
    for (const e of catalog) {
      const def = FEATURES[e.key as keyof typeof FEATURES];
      expect(e.label).toBe(def.label);
      expect(e.defaultEnabled).toBe(def.defaultEnabled);
      expect(e.adminOnly, e.key).toBe(e.key.startsWith('native_mgmt_') || ['academy_coach_match', 'wellness_west_nights', 'birth_date_first_jan_check', 'score_one_truth', 'plan_ready_one_message', 'club_week_club_staff_only', 'shared_address_room', 'shelter_button', 'shelter_alert_read', 'native_academy_one_programme', 'native_feed_pack_card', 'pack_pace_view', 'manager_share_run', 'u21_contact_only', 'signup_mail_follows_routing', 'signup_pending_words', 'packs_both', 'native_packs_both', 'academy_open_packs', 'academy_sees_club_injured', 'academy_one_programme', 'injured_pack', 'native_injured_pack', 'usage_view', 'super_user_roles', 'super_user_all_roles', 'pack_manage_right', 'academy_manages_club_packs', 'native_watch_fix_send', 'native_watch_send_ready', 'watch_changed_days_only', 'academy_resend_apple', 'resend_published_only', 'workout_book_no_duplicates', 'workout_book_tidy', 'book_club_to_trainee', 'missed_streak_leaders', 'no_run_alert_handled', 'club_week_copy_checked', 'native_today_screen', 'native_trainee_contact_more', 'native_trainee_menu_page', 'native_trainee_health_rows', 'easy_week_club', 'easy_week_club_person', 'chat_reports_in_list', 'removed_member_chat_closes', 'coach_garmin_link_broken', 'academy_report_no_plan', 'academy_report_sunday_week', 'cancelled_run_tell_rest', 'told_by_last_message', 'match_at_publish', 'own_week_takes_run', 'match_by_hour', 'month_no_club_week', 'file_library', 'club_sponsors', 'club_sponsor_benefits', 'watch_new_before_old', 'native_week_sun_sat', 'pain_answers_to_leaders', 'inquiries_access', 'waiting_names_guarded', 'native_club_tabs', 'native_pro_four_tabs', 'native_white_papers', 'pro_white_papers_pdf', 'member_change_messages', 'coach_runs_without_plan', 'native_runs_without_plan', 'native_academy_planning_look', 'native_week_tab_homes', 'coach_cover', 'native_event_delete', 'native_photos_auto_publish', 'academy_missed_streak', 'native_inquiries_card', 'routed_alerts_all_roles', 'pack_request_declined_push', 'pack_move_true_words', 'event_update_true_words', 'volume_by_run_day', 'native_event_cancel', 'native_watch_try_own', 'signin_ledger', 'staff_old_browser_refused', 'delete_sent_refused', 'native_photo_link', 'native_look_six', 'photo_folder_closes', 'watch_club_after_academy', 'watch_cancelled_off', 'watch_send_after_approval', 'watch_ran_by_content', 'watch_second_workout', 'day_session_second', 'native_day_session_second', 'native_second_workout_app', 'native_club_second_workout', 'staff_new_device_step', 'signin_any_case', 'removed_reason_line', 'member_set_email', 'merge_moves_apple', 'self_delete_proven_address', 'self_delete_form_note', 'signin_neutral_answer', 'signin_password', 'join_account_first', 'staff_password_reset', 'staff_shared_password_closed', 'self_delete_everything', 'member_lifecycle', 'garmin_account_change', 'injury_staff_only', 'native_easy_week', 'pain_alert_management', 'pack_leader_welcome', 'pack_chat_joined_line', 'publish_cut_giveback', 'saturday_plan_push', 'quality_morning_summary', 'feedback_quality_hour', 'important_workout_mark', 'signup_rejection_mail', 'run_chat_ai', 'apple_signin', 'native_apple_signin', 'deletion_left_open_notice', 'deletion_finish', 'native_deletion_ask_again', 'club_records_serve_old', 'club_result_approval', 'only_me_everywhere', 'health_declaration', 'health_declaration_reminders', 'plan_kept_outside', 'plan_kept_outside_person', 'analytics_id_only', 'coach_plan_deadline', 'send_approval_gate', 'native_chat_reports_list', 'chat_reports_mail_ends', 'native_prep_week_dates', 'native_next_race', 'signup_received_mail_app', 'signup_approved_mail_app', 'approved_app_link', 'native_join_mail_check', 'native_join_sent_before', 'pack_chat_hourly_right', 'native_coach_pro', 'native_pack_vs_plan', 'native_opening_film', 'native_trainee_pro', 'native_share_simple', 'native_club_numbers', 'native_new_look', 'native_outside_switches', 'native_release_tester', 'native_feed_new', 'native_chat_look', 'native_library_r3', 'group_weeks', 'native_one_planner', 'native_run_lane', 'native_entry_tour', 'native_profile_setup', 'native_member_card_more', 'native_today_v28g', 'native_day_detail_r17', 'native_pro_subtabs_r4', 'native_postrun_sheet', 'native_postrun_v5', 'native_report_sheet_v28b', 'native_pain_followup_r8', 'native_comments_r8', 'native_feed_v13', 'native_share_run_r15', 'native_profile_u21', 'native_my_data', 'native_sleep_nights', 'native_teammate_r15', 'native_club_flagship', 'native_event_flagship', 'native_event_editor_r19', 'native_sponsors_r5', 'native_notifications_v4', 'native_connections_flagship', 'native_strava_connected_r2', 'native_connect_staff_hint', 'native_settings_r5', 'native_settings_hub_r20', 'native_settings_personal_read', 'native_settings_signout_sheet', 'native_help_about_r3', 'native_edge_states_r10', 'native_academy_home_order', 'native_coach_shell_r14', 'web_signup_v3'].includes(e.key));
    }
  });

  it('a closed switch is not offered to anybody, and is answered off', async () => {
    const { body } = await call({ athleteId: 'ad1', isStaff: true, isSuperUser: true, role: 'admin', roles: ['admin'] });
    expect([...CLOSED_FEATURES]).toEqual(['native_run_plan_match', 'native_run_reps_target', 'native_run_intervals', 'native_run_linked', 'native_run_records']);
    for (const k of CLOSED_FEATURES) {
      expect(body.features[k]).toBe(false);
      expect((body.catalog ?? []).some((e) => e.key === k)).toBe(false);
    }
  });

  it('a staff member whose roles grant no scope gets no catalog', async () => {
    const { body } = await call({ athleteId: 's1', isStaff: true, isSuperUser: false, role: 'runner', roles: [] });
    expect(body.manage).toEqual([]);
    expect('catalog' in body).toBe(false);
  });
});
