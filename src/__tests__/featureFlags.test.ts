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
  it.each(['coach_plan_deadline', 'send_approval_gate', 'native_club_tabs', 'native_pro_four_tabs', 'member_change_messages', 'native_event_delete', 'native_photos_auto_publish', 'routed_alerts_all_roles', 'pack_request_declined_push', 'native_event_cancel', 'native_watch_try_own', 'signin_ledger', 'staff_old_browser_refused', 'native_photo_link', 'native_look_six', 'photo_folder_closes', 'watch_send_after_approval', 'watch_ran_by_content', 'watch_second_workout', 'native_second_workout_app', 'staff_new_device_step', 'signin_any_case', 'removed_reason_line', 'member_set_email', 'merge_moves_apple', 'self_delete_proven_address', 'self_delete_form_note', 'signin_neutral_answer', 'self_delete_everything', 'member_lifecycle', 'garmin_account_change', 'injury_staff_only', 'native_easy_week', 'pain_alert_management', 'pack_leader_welcome', 'saturday_plan_push', 'quality_morning_summary', 'feedback_quality_hour', 'important_workout_mark', 'signup_rejection_mail', 'run_chat_ai', 'apple_signin', 'native_apple_signin', 'deletion_left_open_notice', 'club_records_serve_old', 'club_result_approval', 'health_declaration', 'plan_kept_outside'])('%s is admin-only: the owner opens it, not a coach for a runner', (feature) => {
    expect(isAdminOnlyFeature(feature)).toBe(true);
    for (const who of [clubCoach, acCoach, manager]) expect(mayToggle(who, { ...ath(true, true), feature })).toBe(false);
    expect(mayToggle(manager, { scopeType: 'academy', scopeId: 'academy', feature })).toBe(false);
    expect(mayToggle(admin, { ...ath(false, false), feature })).toBe(true);
    expect(mayToggle(sup, { scopeType: 'club', scopeId: '*', feature })).toBe(true);
  });
  it.each(['inquiries_access', 'watch_club_after_academy', 'watch_cancelled_off', 'plan_kept_outside_person'] as const)('%s is a list of people: only an athlete row counts or can be written, by an admin', (f) => {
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
