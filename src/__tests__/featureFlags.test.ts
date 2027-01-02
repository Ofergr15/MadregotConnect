import { describe, expect, it } from 'vitest';
import { FEATURES, FEATURE_KEYS, allowedScopeTypes, coachesAthlete, isAdminOnlyFeature, isFeatureKey, mayToggle, resolveClubScope, resolveFeature, visibleToManager, type EnablementRow } from '@/lib/features/flags';

const row = (scope_type: EnablementRow['scope_type'], scope_id: string, enabled: boolean): EnablementRow =>
  ({ feature: 'feedback_pain', scope_type, scope_id, enabled, set_by: 'x', set_at: '2026-11-21T10:00:00Z' });
const dana = { id: 'a1', groupId: 'g1', role: 'runner', extraRoles: [], isAcademy: true };

describe('resolveFeature — most specific wins, off by default', () => {
  it('is off with no rows', () => {
    expect(resolveFeature('feedback_pain', [], dana)).toEqual({ enabled: false, source: null });
  });
  it('club on reaches everyone', () => {
    expect(resolveFeature('feedback_pain', [row('club', '*', true)], dana).enabled).toBe(true);
  });
  it('athlete off beats squad on beats club on', () => {
    const rows = [row('club', '*', true), row('squad', 'g1', true), row('athlete', 'a1', false)];
    const r = resolveFeature('feedback_pain', rows, dana);
    expect(r.enabled).toBe(false);
    expect(r.source?.scopeType).toBe('athlete');
  });
  it('squad beats academy beats role beats club', () => {
    expect(resolveFeature('feedback_pain', [row('academy', 'academy', true), row('squad', 'g1', false)], dana).enabled).toBe(false);
    expect(resolveFeature('feedback_pain', [row('role', 'runner', false), row('academy', 'academy', true)], dana).enabled).toBe(true);
    expect(resolveFeature('feedback_pain', [row('club', '*', false), row('role', 'runner', true)], dana).enabled).toBe(true);
  });
  it('rows for other athletes, squads or a non-academy runner do not apply', () => {
    const club = { ...dana, isAcademy: false };
    expect(resolveFeature('feedback_pain', [row('athlete', 'a2', true), row('squad', 'g2', true), row('academy', 'academy', true)], club).enabled).toBe(false);
  });
  it('two roles disagreeing: off wins', () => {
    const r = resolveFeature('feedback_pain', [row('role', 'runner', true), row('role', 'coach', false)], { ...dana, extraRoles: ['coach'] });
    expect(r.enabled).toBe(false);
  });
});

const admin = { athleteId: 'ad', role: 'admin', roles: ['admin'], isSuperUser: false };
const sup = { athleteId: 'su', role: 'runner', roles: ['runner'], isSuperUser: true };
const manager = { athleteId: 'm1', role: 'runner', roles: ['runner', 'academy_manager'], isSuperUser: false };
const clubCoach = { athleteId: 'c1', role: 'coach', roles: ['coach'], isSuperUser: false };
const acCoach = { athleteId: 'ac1', role: 'academy_coach', roles: ['academy_coach'], isSuperUser: false };
const runner = { athleteId: 'r9', role: 'runner', roles: ['runner'], isSuperUser: false };

const ath = (isAcademy: boolean, coachedByCaller: boolean) => ({ scopeType: 'athlete' as const, scopeId: 'a1', athlete: { isAcademy, coachedByCaller } });

describe('mayToggle — who may toggle what', () => {
  it('admin and super user: every scope below the club', () => {
    for (const c of [admin, sup]) {
      for (const t of [ath(false, false), { scopeType: 'squad' as const, scopeId: 'g1' }, { scopeType: 'role' as const, scopeId: 'runner' },
        { scopeType: 'academy' as const, scopeId: 'academy' }]) {
        expect(mayToggle(c, t)).toBe(true);
      }
    }
  });
  it('owner 12.12: the club row and his own row are the super user\'s alone', () => {
    expect(mayToggle(sup, { scopeType: 'club', scopeId: '*' })).toBe(true);
    expect(mayToggle(admin, { scopeType: 'club', scopeId: '*' })).toBe(false);
    expect(mayToggle(sup, { scopeType: 'athlete', scopeId: sup.athleteId!, athlete: { isAcademy: false, coachedByCaller: false } })).toBe(true);
    expect(mayToggle(admin, { scopeType: 'athlete', scopeId: admin.athleteId!, athlete: { isAcademy: false, coachedByCaller: false } })).toBe(false);
  });
  it('academy manager: any academy trainee and the whole academy; not club runners, squads, roles, club', () => {
    expect(mayToggle(manager, ath(true, false))).toBe(true);
    expect(mayToggle(manager, { scopeType: 'academy', scopeId: 'academy' })).toBe(true);
    expect(mayToggle(manager, ath(false, false))).toBe(false);
    expect(mayToggle(manager, { scopeType: 'squad', scopeId: 'g1' })).toBe(false);
    expect(mayToggle(manager, { scopeType: 'club', scopeId: '*' })).toBe(false);
  });
  it('coach: only athletes they coach, never wider scopes', () => {
    expect(mayToggle(clubCoach, ath(false, true))).toBe(true);
    expect(mayToggle(clubCoach, ath(true, false))).toBe(false);
    expect(mayToggle(acCoach, ath(true, true))).toBe(true);
    expect(mayToggle(acCoach, ath(true, false))).toBe(false);
    expect(mayToggle(clubCoach, { scopeType: 'academy', scopeId: 'academy' })).toBe(false);
    expect(mayToggle(clubCoach, { scopeType: 'club', scopeId: '*' })).toBe(false);
  });
  it('a runner may toggle nothing, not even themself', () => {
    expect(mayToggle(runner, ath(false, true))).toBe(false);
    expect(mayToggle(runner, { scopeType: 'athlete', scopeId: 'r9', athlete: { isAcademy: false, coachedByCaller: false } })).toBe(false);
    expect(allowedScopeTypes(runner)).toEqual([]);
  });
  it('management-screen keys (native_mgmt_*) are admin-only, whatever the scope', () => {
    const mgmt = (t: ReturnType<typeof ath>) => ({ ...t, feature: 'native_mgmt_access' });
    expect(mayToggle(clubCoach, mgmt(ath(false, true)))).toBe(false);
    expect(mayToggle(acCoach, mgmt(ath(true, true)))).toBe(false);
    expect(mayToggle(manager, mgmt(ath(true, false)))).toBe(false);
    expect(mayToggle(manager, { scopeType: 'academy', scopeId: 'academy', feature: 'native_mgmt_people' })).toBe(false);
    expect(mayToggle(admin, mgmt(ath(false, false)))).toBe(true);
    expect(mayToggle(sup, { scopeType: 'club', scopeId: '*', feature: 'native_mgmt_users' })).toBe(true);
    // a runner feature keeps the coach's per-runner reach
    expect(mayToggle(clubCoach, { ...ath(false, true), feature: 'history' })).toBe(true);
    expect(isAdminOnlyFeature('native_mgmt_users')).toBe(true);
    expect(isAdminOnlyFeature('feedback_pain')).toBe(false);
    expect(isAdminOnlyFeature(undefined)).toBe(false);
  });
  it('native_week_sun_sat is admin-only: one runner on another week than the rest would see other km than their coach', () => {
    const week = (t: ReturnType<typeof ath>) => ({ ...t, feature: 'native_week_sun_sat' });
    expect(isAdminOnlyFeature('native_week_sun_sat')).toBe(true);
    expect(mayToggle(clubCoach, week(ath(false, true)))).toBe(false);
    expect(mayToggle(acCoach, week(ath(true, true)))).toBe(false);
    expect(mayToggle(manager, week(ath(true, false)))).toBe(false);
    expect(mayToggle(manager, { scopeType: 'academy', scopeId: 'academy', feature: 'native_week_sun_sat' })).toBe(false);
    expect(mayToggle(admin, { scopeType: 'club', scopeId: '*', feature: 'native_week_sun_sat' })).toBe(false);
    expect(mayToggle(sup, { scopeType: 'club', scopeId: '*', feature: 'native_week_sun_sat' })).toBe(true);
  });
  it.each(['academy_coach_match', 'wellness_west_nights', 'birth_date_first_jan_check', 'score_one_truth', 'plan_ready_one_message', 'club_week_club_staff_only', 'shared_address_room', 'shelter_button', 'shelter_alert_read', 'native_academy_one_programme', 'native_feed_pack_card', 'pack_pace_view', 'manager_share_run', 'u21_contact_only', 'signup_mail_follows_routing', 'signup_pending_words', 'packs_both', 'native_packs_both', 'academy_open_packs', 'academy_sees_club_injured', 'academy_one_programme', 'injured_pack', 'native_injured_pack', 'usage_view', 'super_user_roles', 'super_user_all_roles', 'pack_manage_right', 'academy_manages_club_packs', 'native_watch_fix_send', 'native_watch_send_ready', 'workout_book_no_duplicates', 'workout_book_tidy', 'book_club_to_trainee', 'missed_streak_leaders', 'no_run_alert_handled', 'club_week_copy_checked', 'native_today_screen', 'send_approval_gate', 'native_trainee_contact_more', 'native_trainee_menu_page', 'native_trainee_health_rows', 'easy_week_club', 'chat_reports_in_list', 'removed_member_chat_closes', 'coach_garmin_link_broken', 'academy_report_no_plan', 'academy_report_sunday_week', 'cancelled_run_tell_rest', 'told_by_last_message', 'club_sponsors', 'club_sponsor_benefits', 'file_library', 'match_at_publish', 'own_week_takes_run', 'match_by_hour', 'month_no_club_week', 'native_club_tabs', 'native_pro_four_tabs', 'native_white_papers', 'pro_white_papers_pdf', 'member_change_messages', 'coach_runs_without_plan', 'native_runs_without_plan', 'native_academy_planning_look', 'native_week_tab_homes', 'coach_cover', 'native_event_delete', 'native_photos_auto_publish', 'routed_alerts_all_roles', 'pack_request_declined_push', 'pack_move_true_words', 'event_update_true_words', 'volume_by_run_day', 'native_event_cancel', 'native_watch_try_own', 'signin_ledger', 'staff_old_browser_refused', 'native_photo_link', 'native_look_six', 'photo_folder_closes', 'watch_send_after_approval', 'watch_ran_by_content', 'watch_second_workout', 'day_session_second', 'native_day_session_second', 'native_second_workout_app', 'native_club_second_workout', 'staff_new_device_step', 'signin_any_case', 'removed_reason_line', 'member_set_email', 'merge_moves_apple', 'self_delete_proven_address', 'self_delete_form_note', 'signin_neutral_answer', 'signin_password', 'join_account_first', 'staff_password_reset', 'staff_shared_password_closed', 'self_delete_everything', 'member_lifecycle', 'garmin_account_change', 'injury_staff_only', 'native_easy_week', 'pain_alert_management', 'pack_leader_welcome', 'pack_chat_joined_line', 'publish_cut_giveback', 'saturday_plan_push', 'quality_morning_summary', 'feedback_quality_hour', 'important_workout_mark', 'signup_rejection_mail', 'run_chat_ai', 'apple_signin', 'native_apple_signin', 'deletion_left_open_notice', 'deletion_finish', 'club_records_serve_old', 'club_result_approval', 'only_me_everywhere', 'health_declaration', 'health_declaration_reminders', 'plan_kept_outside', 'analytics_id_only', 'coach_plan_deadline', 'native_chat_reports_list', 'chat_reports_mail_ends', 'native_prep_week_dates', 'native_next_race', 'signup_received_mail_app', 'signup_approved_mail_app', 'approved_app_link', 'native_join_mail_check', 'native_join_sent_before', 'pack_chat_hourly_right', 'native_coach_pro', 'native_pack_vs_plan', 'native_opening_film', 'native_trainee_pro', 'native_share_simple', 'native_club_numbers', 'native_new_look', 'native_outside_switches', 'native_release_tester', 'native_feed_new', 'native_chat_look', 'native_library_r3', 'group_weeks', 'native_one_planner', 'native_run_lane', 'native_entry_tour', 'native_profile_setup', 'native_member_card_more', 'native_today_v28g', 'native_day_detail_r17', 'native_pro_subtabs_r4', 'native_postrun_sheet', 'native_postrun_v5', 'native_report_sheet_v28b', 'native_pain_followup_r8', 'native_comments_r8', 'native_feed_v13', 'native_share_run_r15', 'native_profile_u21', 'native_my_data', 'native_sleep_nights', 'native_teammate_r15', 'native_club_flagship', 'native_event_flagship', 'native_event_editor_r19', 'native_sponsors_r5', 'native_notifications_v4', 'native_connections_flagship', 'native_strava_connected_r2', 'native_connect_staff_hint', 'native_settings_r5', 'native_settings_hub_r20', 'native_settings_personal_read', 'native_settings_signout_sheet', 'native_help_about_r3', 'native_edge_states_r10', 'native_academy_home_order', 'native_coach_shell_r14', 'web_signup_v3'])('%s is admin-only: the owner opens it, not a coach for a runner', (feature) => {
    expect(isAdminOnlyFeature(feature)).toBe(true);
    for (const who of [clubCoach, acCoach, manager]) expect(mayToggle(who, { ...ath(true, true), feature })).toBe(false);
    expect(mayToggle(manager, { scopeType: 'academy', scopeId: 'academy', feature })).toBe(false);
    expect(mayToggle(admin, { ...ath(false, false), feature })).toBe(true);
    expect(mayToggle(sup, { scopeType: 'club', scopeId: '*', feature })).toBe(true);
  });
  it.each(['inquiries_access', 'watch_club_after_academy', 'watch_cancelled_off', 'plan_kept_outside_person', 'easy_week_club_person'] as const)('%s is a list of people: only an athlete row counts or can be written, by an admin', (f) => {
    const me = { id: 'a1', groupId: 'g1', role: 'admin', extraRoles: ['coach'], isAcademy: true };
    const row = (scope_type: EnablementRow['scope_type'], scope_id: string): EnablementRow => ({ feature: f, scope_type, scope_id, enabled: true });
    const wide = [row('squad', 'g1'), row('academy', 'academy'), row('role', 'admin'), row('role', 'coach'), row('club', '*')];
    expect(resolveFeature(f, wide, me)).toEqual({ enabled: false, source: null });
    expect(resolveClubScope(f, wide)).toBe(false);
    expect(resolveFeature(f, [...wide, row('athlete', 'a1')], me).enabled).toBe(true);
    for (const who of [sup, admin, manager, clubCoach]) for (const r of wide) {
      expect(mayToggle(who, { scopeType: r.scope_type, scopeId: r.scope_id, feature: f })).toBe(false);
    }
    expect(mayToggle(admin, { ...ath(false, false), feature: f })).toBe(true);
    for (const who of [clubCoach, acCoach, manager]) expect(mayToggle(who, { ...ath(true, true), feature: f })).toBe(false);
  });
  it('native_mgmt_users exists and is off by default (product decision pending)', () => {
    expect(isFeatureKey('native_mgmt_users')).toBe(true);
    expect(FEATURES.native_mgmt_users.defaultEnabled).toBe(false);
  });
  it('the academy scope id is fixed', () => {
    expect(mayToggle(manager, { scopeType: 'academy', scopeId: 'other' })).toBe(false);
  });
  it('allowed scopes per role', () => {
    expect(allowedScopeTypes(admin)).toEqual(['athlete', 'squad', 'academy', 'role']);
    expect(allowedScopeTypes(sup)).toHaveLength(5);
    expect(allowedScopeTypes(manager)).toEqual(['athlete', 'academy']);
    expect(allowedScopeTypes(clubCoach)).toEqual(['athlete']);
  });
});

describe('coachesAthlete / visibleToManager', () => {
  it('club coach coaches club runners and linked trainees; academy coach only linked', () => {
    expect(coachesAthlete(clubCoach, { isAcademy: false, academyCoachIds: [] })).toBe(true);
    expect(coachesAthlete(clubCoach, { isAcademy: true, academyCoachIds: [] })).toBe(false);
    expect(coachesAthlete(clubCoach, { isAcademy: true, academyCoachIds: ['c1'] })).toBe(true);
    expect(coachesAthlete(acCoach, { isAcademy: false, academyCoachIds: [] })).toBe(false);
  });
  it('manager lists academy trainees only', () => {
    expect(visibleToManager(manager, { isAcademy: true, academyCoachIds: [] })).toBe(true);
    expect(visibleToManager(manager, { isAcademy: false, academyCoachIds: [] })).toBe(false);
  });
});

describe('week_health (native השבוע בריאות layout)', () => {
  it('is a known key and off with no rows', () => {
    expect(FEATURE_KEYS).toContain('week_health');
    expect(resolveFeature('week_health', [], { id: 'a1', groupId: 'g1', role: 'runner', isAcademy: false }).enabled).toBe(false);
  });
});
