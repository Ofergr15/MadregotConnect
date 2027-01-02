import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_DEFAULT_ON, CLUB_SCOPE_ID, DEFAULT_AUDIENCE, FEATURES, FEATURE_KEYS, PUBLIC_FEATURE_KEYS, type FeatureKey } from '@/lib/features/flags';
import { blockedFromApp, requiresApproval } from '@/lib/auth/approval-gate';
import { membershipFor } from '@/lib/auth/membership';

/**
 * S33: the iOS app turns some switches on BY ITSELF when this server does not name them (FeatureDefaults.on in
 * Core/FeatureFlags.swift of the private app repo), so nobody could turn them off. Naming them must change nobody's app
 * on the day it goes live, and `off` must really arrive.
 */

/** Copied from FeatureDefaults.on of app 2f18c3d8f, then of the morning app (v40 1d0eaebbe, v36 459210b79, v47 8d979625e), then v58 eb1849b20 v54 0a1c89745, v70 ecfe73c72, v71 15271e049, v75 9844e528a and v87 16299ccf6, and v180 250eaf593: the keys the server did not know. */
const ADDED_ON = [
  'native_mgmt_trends',
  'native_mgmt_money_v5',
  'native_weather_next',
  'native_tester_screen',
  'native_academy_rows',
  'native_person_rows',
  'native_academy_watch_flow',
  'native_club_plan_guard',
  'native_trainee_week_editor',
  'native_chat_people',
  'native_chat_photo_gallery',
  'native_trainee_charts',
  'native_trainee_reminder_time',
  'native_photo_albums',
  'native_mgmt_design_rest',
  'native_hebrew_default',
  'native_content_desk',
  'native_plan_fold',
  'native_clear_answers',
  'native_connect_v2',
  'native_garmin_page_style',
  'native_academy_manager_report',
  'native_academy_plan_note',
  'native_pain_scope_words',
  'native_unhandled_on_home',
  'native_waiting_to_send',
  'native_quiet_chat',
  'native_queue_last_week',
  'native_plan_remove_workout',
  'native_bold_text',
  'native_own_runs_no_plan',
  'native_plan_step_edit',
  'native_run_map_point',
  'native_undo_decline',
  'native_ask_unsent_week',
  'native_review_newer',
  'native_academy_same_day',
  'native_new_day_reread',
  'native_tabs_remembered',
  'native_pack_request_waiting',
  // From app c821f915b, these three and the last two.
  'native_academy_trainee_week_row',
  'native_coach_draft_delete',
  'native_trainee_limitation',
  'native_who_is_coming_names',
  'native_test_invite_times',
  'native_event_fields',
  'native_watch_earlier_plan',
  'native_academy_pack_move',
  'native_academy_packs_numbers',
  'native_plan_academy_levels',
  'native_feed_academy_levels',
  'native_plan_range',
  'native_send_waiting',
  'native_back_online_reads',
  // From app v249 and v252.
  'native_academy_connect_card',
  'native_help_no_strava_line',
  'native_shoes_hidden',
  'native_own_track',
  // The pack's button (P-45).
  'native_pack_one_door',
  'native_gordon_start',
  'native_strength_library',
  'native_decline_reasons',
  'native_plan_no_second_reading',
  'native_plan_file_dates',
  'native_plan_reading',
  'native_library_add_to_week',
  // From app v307.
  'native_run_calendar',
  'native_daily_summary_row',
  'native_plan_step_card',
  'native_plan_from_book',
  'native_draft_version',
  'native_trainee_records',
  // From the app of 27.12. It shows only while `injury_staff_only` is on, so it opens nothing by itself.
  'native_easy_week',
  // From the app of 28.12.
  'native_trainee_plan_import',
] as const;
/** Known to the server before S33 and also on by default in the app. */
const KNOWN_ON = ['native_registrations_v2', 'native_pack_requests', 'native_mgmt_lifecycle', 'native_chat_reactions', 'native_race_day_staff'];
/** native_send_anyone is held off here although newer app builds turn it on: older ones would open the page from before d13834232. */
const ADDED_OFF = ['native_week_sun_sat', 'native_weather_pace_hint', 'native_coach_week', 'native_coach_month', 'native_coach_month_doors', 'native_coach_week_summary', 'native_month_story', 'native_month_plan_vs_run', 'native_academy_move_staff', 'native_watch_older_version', 'native_academy_coach_bulk', 'native_send_anyone', 'native_notif_skip_week',
  'native_club_tabs', 'native_pro_four_tabs', 'native_mgmt_one_group', 'native_mgmt_two_tabs', 'native_polls_page', 'native_mgmt_applicant_card', 'native_feed_filter_simple', 'native_photo_link', 'native_look_six',
  // From app v307: one deletes for good, the other sends to the whole club.
  'native_event_delete', 'native_photos_auto_publish',
  'native_mgmt_club_management',
  'native_mgmt_access_map',
  'native_mgmt_org_overview',
  'native_feedback_words', 'native_week_text', 'native_connect_watch_card', 'native_settings_search', 'native_run_file', 'native_week_saved_at_once', 'native_my_week_text', 'native_plan_week_open', 'native_strava_in_use', 'native_attendance_kept', 'native_inbox_keeps_place', 'native_plan_ask_day', 'native_push_offer_existing', 'native_open_once', 'native_bell_window', 'native_pro_day_actions', 'native_run_page_more', 'native_deletion_ask_again', 'native_quality_session_editor_page',
  'native_feed_levels_staff', 'native_runner_card_week_row',
  'native_trainee_take_back',
  'native_plan_same_reading', 'native_plan_file_week',
  // From the app of 28.12.
  'native_packs_both', 'native_watch_send_words', 'native_watch_fix_send', 'native_watch_send_ready', 'native_first_week_connect', 'native_online_home_more', 'native_trainee_contact_more', 'native_trainee_menu_page', 'native_trainee_week_ways', 'native_one_share_sheet', 'native_share_simple', 'native_club_numbers', 'native_new_look', 'native_outside_switches', 'native_release_tester', 'native_feed_new', 'native_chat_look', 'native_library_r3', 'native_one_planner', 'native_run_lane', 'native_entry_tour', 'native_profile_setup', 'native_member_card_more', 'native_today_v28g', 'native_day_detail_r17', 'native_pro_subtabs_r4', 'native_postrun_sheet', 'native_postrun_v5', 'native_report_sheet_v28b', 'native_pain_followup_r8', 'native_comments_r8', 'native_feed_v13', 'native_share_run_r15', 'native_profile_u21', 'native_my_data', 'native_sleep_nights', 'native_teammate_r15', 'native_club_flagship', 'native_event_flagship', 'native_event_editor_r19', 'native_sponsors_r5', 'native_notifications_v4', 'native_connections_flagship', 'native_strava_connected_r2', 'native_connect_staff_hint', 'native_settings_r5', 'native_settings_hub_r20', 'native_settings_personal_read', 'native_settings_signout_sheet', 'native_help_about_r3', 'native_edge_states_r10', 'native_academy_home_order', 'native_coach_shell_r14', 'native_share_hidden_door', 'native_plan_detail', 'native_injured_pack', 'native_trainee_health_rows', 'native_messages_by_bell', 'native_messages_new', 'native_member_chat',
  // App 33, and the feed's pack card after it.
  'native_academy_one_programme', 'native_feed_pack_card',
  // Every runner's own races, with an emoji (31.12).
  'native_next_race'] as const;
const ADDED: readonly string[] = [...ADDED_ON, ...ADDED_OFF];

type Row = Record<string, unknown>;
type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; canApprove: boolean; role: string; roles: string[] };
const world: { rows: Row[] | 'missing' | 'error'; athlete: Row | null; caller: Caller; denied: Response | null } = {
  rows: [], athlete: null, caller: null as never, denied: null,
};
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: world.denied, caller: world.caller }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const tests: ((r: Row) => boolean)[] = [];
      const answer = () => {
        if (table === 'athletes') return { data: world.athlete, error: null };
        if (world.rows === 'missing') return { data: null, error: { code: '42P01', message: 'relation does not exist' } };
        if (world.rows === 'error') return { data: null, error: { code: '57014', message: 'timeout' } };
        return { data: world.rows.filter((r) => tests.every((t) => t(r))), error: null };
      };
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
        in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
        or: (cond: string) => { const me = cond.split('scope_id.eq.')[1]; tests.push((r) => r.scope_type !== 'athlete' || r.scope_id === me); return q; },
        maybeSingle: async () => answer(),
        then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, no),
      };
      return q;
    },
  }),
}));

const { GET } = await import('@/app/api/features/me/route');
const { GET: GET_PUBLIC } = await import('@/app/api/features/public/route');

const person = (role: string, extra: string[] = [], more: Partial<Caller> = {}): Caller => ({
  athleteId: 'a1', isStaff: role !== 'runner' || extra.some((r) => r !== 'core_runner'), isSuperUser: false, canApprove: false, role, roles: [role, ...extra], ...more,
});
const PEOPLE: Record<string, Caller> = {
  runner: person('runner'),
  'core runner': person('runner', ['core_runner']),
  'pack coach': person('coach'),
  'academy coach': person('academy_coach'),
  'academy manager': person('runner', ['academy_manager']),
  approver: person('coach', [], { canApprove: true }),
  admin: person('admin'),
  owner: person('admin', [], { isSuperUser: true, canApprove: true }),
  'staff with no athlete row': person('coach', [], { athleteId: null }),
};
function sit(c: Caller, isAcademy = false) {
  world.caller = c;
  world.athlete = c.athleteId ? { id: c.athleteId, group_id: 'g1', role: c.role, extra_roles: c.roles.slice(1), is_academy: isAcademy } : null;
}
const off = (feature: string, scope_type = 'club', scope_id: string = CLUB_SCOPE_ID): Row => ({ feature, scope_type, scope_id, enabled: false, set_by: 'o', set_at: 't' });

async function me(): Promise<Record<string, boolean>> {
  const r = await GET(new Request('https://x.test/api/features/me'));
  return ((await r.json()) as { features: Record<string, boolean> }).features;
}

/** What an app build makes of an answer: FeatureDefaults.filled, then FeatureSet.parse (only keys it knows, only `true`). */
function appReads(features: Record<string, boolean>, knows: readonly string[], defaultOn: readonly string[]): string[] {
  const filled: Record<string, boolean> = { ...features };
  for (const k of defaultOn) if (!(k in filled)) filled[k] = true;
  return knows.filter((k) => filled[k] === true).sort();
}
const APP_KNOWS: readonly string[] = FEATURE_KEYS;
const APP_ON: readonly string[] = [...ADDED_ON, ...KNOWN_ON];
const without = (f: Record<string, boolean>) => Object.fromEntries(Object.entries(f).filter(([k]) => !ADDED.includes(k)));

beforeEach(() => { world.rows = []; world.denied = null; sit(PEOPLE.runner); });

describe('S33: the catalog says what the app says', () => {
  it('every added row has the default of the app', () => {
    for (const k of ADDED_ON) expect(FEATURES[k].defaultEnabled, k).toBe(true);
    for (const k of ADDED_OFF) expect(FEATURES[k].defaultEnabled, k).toBe(false);
    expect(FEATURES.native_garmin_accepts_new.defaultEnabled).toBe(false);
    // Turned round and public: `true` HIDES the grey U21 option before sign-up, so off is the app's own default.
    expect(FEATURES.native_u21_soon_hidden.defaultEnabled).toBe(false);
    expect(PUBLIC_FEATURE_KEYS).toContain('native_u21_soon_hidden');
  });
  it('APP_DEFAULT_ON is exactly the added default-on rows, with no audience (the app has none)', () => {
    expect([...APP_DEFAULT_ON].sort()).toEqual([...ADDED_ON].sort());
    for (const k of APP_DEFAULT_ON) expect(DEFAULT_AUDIENCE[k], k).toBeUndefined();
  });
});

describe('S33: on the day it goes live nobody\'s app changes', () => {
  for (const [who, c] of Object.entries(PEOPLE)) {
    for (const academy of [false, true]) {
      it(`${who}${academy ? ', academy' : ''}: the app reads the same with and without the new rows`, async () => {
        sit(c, academy);
        const now = await me();
        for (const k of ADDED_ON) expect(now[k], k).toBe(true);
        for (const k of ADDED_OFF) expect(now[k], k).toBe(false);
        expect(appReads(now, APP_KNOWS, APP_ON)).toEqual(appReads(without(now), APP_KNOWS, APP_ON));
      });
    }
  }
  it('the same when a read fails: no table, a database error, or no athlete row', async () => {
    const cases: (() => void)[] = [
      () => { world.rows = 'missing'; }, () => { world.rows = 'error'; }, () => { world.athlete = null; },
    ];
    for (const breakIt of cases) {
      world.rows = []; sit(PEOPLE.runner); breakIt();
      const now = await me();
      for (const k of ADDED_ON) expect(now[k], k).toBe(true);
      for (const k of ADDED_OFF) expect(now[k], k).toBe(false);
      expect(appReads(now, APP_KNOWS, APP_ON)).toEqual(appReads(without(now), APP_KNOWS, APP_ON));
    }
  });
  it('a build that does not know the new names ignores them', async () => {
    const old = FEATURE_KEYS.filter((k) => !ADDED.includes(k));
    const now = await me();
    expect(appReads(now, old, KNOWN_ON)).toEqual(appReads(without(now), old, KNOWN_ON));
  });
  it('waiting for approval: features/me stays closed, and the public answer names none of the new rows', async () => {
    const membership = membershipFor({ status: 'invited', approved: false });
    expect(requiresApproval('/api/features/me')).toBe(true);
    expect(blockedFromApp({ membership, athleteStatus: 'invited' })).toBe('pending_approval');
    world.denied = new Response(JSON.stringify({ error: 'pending_approval' }), { status: 403 });
    const r = await GET(new Request('https://x.test/api/features/me'));
    expect(r.status).toBe(403);
    expect('features' in (await r.json())).toBe(false);
    const pub = ((await (await GET_PUBLIC()).json()) as { features: Record<string, boolean> }).features;
    expect(Object.keys(pub).sort()).toEqual([...PUBLIC_FEATURE_KEYS].sort());
    expect(Object.keys(pub).filter((k) => ADDED.includes(k))).toEqual([]);
    expect(pub.native_garmin_accepts_new).toBe(false);
  });
});

describe('S33: off really reaches the app', () => {
  it.each([...ADDED_ON])('%s: a club row turns it off for every role, and only it', async (k) => {
    world.rows = [off(k)];
    for (const [who, c] of Object.entries(PEOPLE)) {
      if (!c.athleteId) continue;
      sit(c);
      const now = await me();
      expect(now[k], who).toBe(false);
      const reads = appReads(now, APP_KNOWS, APP_ON);
      expect(reads, who).not.toContain(k);
      for (const other of ADDED_ON) if (other !== k) expect(reads, `${who} ${other}`).toContain(other);
    }
  });
  it('one person off: only that person', async () => {
    world.rows = [off('native_plan_fold', 'athlete', 'a1')];
    expect((await me()).native_plan_fold).toBe(false);
    sit({ ...PEOPLE.runner, athleteId: 'a2' });
    expect((await me()).native_plan_fold).toBe(true);
  });
  it('native_week_sun_sat goes on with a club row', async () => {
    world.rows = [{ ...off('native_week_sun_sat'), enabled: true }];
    expect((await me()).native_week_sun_sat).toBe(true);
  });
  it('every added name is a key the switch screen may write', () => {
    for (const k of ADDED) expect(FEATURE_KEYS as readonly string[]).toContain(k as FeatureKey);
  });
});
