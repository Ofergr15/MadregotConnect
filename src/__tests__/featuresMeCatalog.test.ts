import { describe, expect, it, vi } from 'vitest';
import { FEATURES, FEATURE_KEYS, SERVER_READ_FEATURES } from '@/lib/features/flags';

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
    expect(body.catalog).toHaveLength(FEATURE_KEYS.length);
    expect(cc).toBe('private, no-store');
  });

  it('an admin gets every FEATURES key with its label, default and adminOnly', async () => {
    const { body } = await call({ athleteId: 'ad1', isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'] });
    const catalog = body.catalog ?? [];
    expect(catalog).toHaveLength(Object.keys(FEATURES).length);
    expect(catalog.map((e) => e.key).sort()).toEqual([...FEATURE_KEYS].sort());
    for (const e of catalog) {
      const def = FEATURES[e.key as keyof typeof FEATURES];
      expect(e.label).toBe(def.label);
      expect(e.defaultEnabled).toBe(def.defaultEnabled);
      expect(e.adminOnly, e.key).toBe(e.key.startsWith('native_mgmt_') || ['coach_plan_deadline', 'send_approval_gate', 'watch_new_before_old', 'native_week_sun_sat', 'pain_answers_to_leaders', 'inquiries_access', 'waiting_names_guarded', 'native_club_tabs', 'native_pro_four_tabs', 'member_change_messages', 'native_event_delete', 'native_photos_auto_publish', 'academy_missed_streak', 'native_inquiries_card', 'routed_alerts_all_roles', 'pack_request_declined_push', 'native_event_cancel', 'native_watch_try_own', 'signin_ledger', 'staff_old_browser_refused', 'delete_sent_refused', 'native_photo_link', 'native_look_six', 'photo_folder_closes', 'watch_club_after_academy', 'watch_cancelled_off', 'watch_send_after_approval', 'watch_ran_by_content', 'watch_second_workout', 'native_second_workout_app', 'staff_new_device_step', 'signin_any_case', 'removed_reason_line', 'member_set_email', 'merge_moves_apple', 'self_delete_proven_address', 'self_delete_form_note', 'signin_neutral_answer', 'self_delete_everything', 'member_lifecycle', 'garmin_account_change', 'injury_staff_only', 'native_easy_week', 'pain_alert_management', 'pack_leader_welcome', 'saturday_plan_push', 'quality_morning_summary', 'feedback_quality_hour', 'important_workout_mark', 'signup_rejection_mail', 'run_chat_ai', 'apple_signin', 'native_apple_signin', 'deletion_left_open_notice', 'club_records_serve_old', 'club_result_approval', 'health_declaration', 'plan_kept_outside', 'plan_kept_outside_person'].includes(e.key));
    }
  });

  it('a staff member whose roles grant no scope gets no catalog', async () => {
    const { body } = await call({ athleteId: 's1', isStaff: true, isSuperUser: false, role: 'runner', roles: [] });
    expect(body.manage).toEqual([]);
    expect('catalog' in body).toBe(false);
  });
});
