import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { categoriesFor, defaultsFor, GROUP_CHAT_CATEGORY, readTeammateRuns, readTeammateRunsPatch, groupChatEnabled, isMigrationMissing, isSplitCategory, mergeWithDefaults, splitChoices, type SavedPrefs } from '@/lib/notifications/prefs';
import { groupChatKindOn } from '@/lib/group-chat/notif-kind';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { isStaffRole } from '@/lib/constants';
import { isSupportedNotificationLocale } from '@/lib/notifications/locale';
import { mayActFor, resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { readReminderPatch, readReminderPref } from '@/lib/academy/morning-reminder';
import { TRAINEE_V2_FOR_ALL } from '@/lib/trainee/flag';
import { readQuietHours, readQuietPatch } from '@/lib/notifications/quiet-hours';
import { applyGroup, groupStates, isPrefGroup } from '@/lib/notifications/categories';
import { editorSwitchFor } from '@/lib/notifications/editor-switch';

export const dynamic = 'force-dynamic';

const PrefsBody = z.looseObject({
  athleteId: z.string().optional(),
  category: z.string().optional(),
  // d0112: one of the five preference groups — sets each of its categories (lib/notifications/categories.ts).
  group: z.string().optional(),
  enabled: z.boolean().optional(),
  language: z.string().optional(),
});
const PrefsPatchBody = z.looseObject({ athleteId: z.string().optional() });

/**
 * Self-or-staff, resolved from the verified session — the same gate
 * GET /api/notifications/inbox uses.
 *
 * Both handlers took the target athleteId straight from the request and trusted
 * it ("the athleteId is the caller's own id (stored in localStorage)" — which
 * describes what the app's own UI does, not what the endpoint enforced). Any
 * signed-in athlete could therefore read anyone's preferences, and, worse,
 * silence anyone's notifications: a single PUT with someone else's id and
 * `enabled: false` mutes their coach messages, and nothing in the app would
 * show them why they went quiet.
 */
async function gate(request: Request, athleteId: string): Promise<{ denied: Response | null; caller: VerifiedCaller }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };
  if (!mayActFor(caller, athleteId)) {
    return { denied: NextResponse.json({ error: 'forbidden' }, { status: 403 }), caller };
  }
  return { denied: null, caller };
}

/**
 * The picked runners as the screen draws them: id, name, avatar — club-visible fields only, and only
 * approved, non-test members (a test account must never surface here, either way round).
 */
async function pickedRunnerCards(supabase: ReturnType<typeof createServerClient>, ids: string[], owner: { athleteId: string; isStaff: boolean }) {
  if (ids.length === 0) return [] as Array<{ id: string; name: string; avatarUrl: string | null }>;
  // Y6: only runners the prefs' OWNER may see (no U21 youth for an adult, nobody but staff for a youth). Fails closed.
  const vis = await callerVisibility(supabase, owner);
  type Row = { id: string; name: string | null; avatar_url: string | null; is_test_account?: boolean | null; approved?: boolean | null };
  const full = await supabase.from('athletes').select('id, name, avatar_url, approved, is_test_account').in('id', ids);
  // Pre-201 (no is_test_account column): read without it rather than lose the whole list.
  const rows = (full.error
    ? (await supabase.from('athletes').select('id, name, avatar_url, approved').in('id', ids)).data
    : full.data) as Row[] | null ?? [];
  const byId = new Map(rows.filter((r) => !r.is_test_account && r.approved !== false).map((r) => [r.id, r]));
  return ids.flatMap((id) => { const r = vis.sees(id) ? byId.get(id) : undefined; return r ? [{ id, name: r.name || '', avatarUrl: r.avatar_url }] : []; });
}

/**
 * What the screen shows: the saved map over the defaults, with the S21 switches (`photos`, `week_summary`) as they really
 * act — the member's own choice, else the category each came out of. An older server has no such keys: no key = no row.
 */
function shownPrefs(saved: unknown, isStaff: boolean, role: string | null | undefined) {
  const map = saved as SavedPrefs | null | undefined;
  return { ...mergeWithDefaults(map, isStaff), ...splitChoices(map as Record<string, unknown> | null | undefined, isStaff, role) };
}

/**
 * S2: while group_chat_notif_kind is on, the prefs carry the effective `group_chat` switch too —
 * the saved one, else the member's `teammates` (prefs.ts isPushCategoryMuted). Off = untouched.
 */
function withGroupChat<T extends object>(
  prefs: T, saved: unknown, isStaff: boolean, role: string | null | undefined, on: boolean,
): T {
  if (!on) return prefs;
  return { ...prefs, [GROUP_CHAT_CATEGORY]: groupChatEnabled(saved as Record<string, unknown> | null, isStaff, role) };
}

// GET /api/athletes/notification-prefs?athleteId=… → { prefs, isStaff, morningReminder, quietHours, teammateRuns, pickedRunners, groups, editorSwitch }
//
// `groups` (d0112, additive): the five preference groups' state, on / off / mixed, derived from `prefs`
// (lib/notifications/categories.ts). Nothing renders it yet.
//
// `morningReminder` is the EFFECTIVE setting (academy/morning-reminder.ts readReminderPref):
// the saved one, else the default once TRAINEE_V2_FOR_ALL is on — what the cron will do.
export async function GET(request: Request) {
  try {
    const athleteId = new URL(request.url).searchParams.get('athleteId');
    if (!athleteId) return NextResponse.json({ prefs: defaultsFor(false), isStaff: false });
    const { denied, caller } = await gate(request, athleteId);
    if (denied) return denied;
    const supabase = createServerClient();
    // `role` because an untouched category's baseline depends on it — staff
    // default OUT of the social channel (see STAFF_QUIET_CATEGORIES), so a coach
    // who has never opened this screen must see that switch already off rather
    // than on-but-silently-not-sending.
    const { data, error } = await supabase
      .from('athletes').select('role, notification_prefs').eq('id', athleteId).maybeSingle();
    if (error) {
      if (isMigrationMissing(error)) return NextResponse.json({ prefs: defaultsFor(false), isStaff: false });
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }
    const isStaff = isStaffRole(data?.role);
    const prefs = withGroupChat(
      shownPrefs(data?.notification_prefs, isStaff, data?.role),
      data?.notification_prefs, isStaff, data?.role, await groupChatKindOn(supabase),
    );
    const teammateRuns = readTeammateRuns(data?.notification_prefs, isStaff, data?.role);
    return NextResponse.json({
      prefs, isStaff,
      morningReminder: readReminderPref(data?.notification_prefs, TRAINEE_V2_FOR_ALL),
      quietHours: readQuietHours(data?.notification_prefs),
      teammateRuns,
      pickedRunners: await pickedRunnerCards(supabase, teammateRuns.picked, { athleteId, isStaff }),
      groups: groupStates(data?.notification_prefs as SavedPrefs | undefined, isStaff),
      // B27: the morning push, the photo folder and content drafts answer to `management` here. The app draws that switch for
      // somebody who is sent them without being staff only when it is told so (editor-switch.ts); no key = no row.
      // Answered to the person themselves, for their own screen.
      editorSwitch: caller.athleteId === athleteId ? await editorSwitchFor(supabase, athleteId, data?.role) : undefined,
    });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// PUT /api/athletes/notification-prefs { athleteId, category, enabled }
//                                    or { athleteId, language: 'he' | 'en' }
//                                    or { athleteId, group, enabled } (d0112: every category of that group)
// Owner-or-staff, enforced by `gate` above. Merges the single change into the
// saved map. Degrades gracefully (501) if the column isn't migrated yet.
//
// `language` shares this column with the category booleans deliberately — see
// src/lib/notifications/locale.ts for why the notification language cannot live
// in the NEXT_LOCALE cookie the UI uses (no cookie exists inside the cron and
// sync jobs that send almost every push).
export async function PUT(request: Request) {
  try {
    const parsed = await parseJsonBody(request, PrefsBody);
    if (!parsed.ok) return parsed.response;
    const { athleteId, category, enabled, language, group } = parsed.data;
    // Correlates with the client's logClient('notif-toggle-attempt', {actionId})
    // beacon — `vercel logs --search <actionId>` ties both sides together.
    console.log('[notification-prefs PUT]', request.headers.get('x-action-id'), { athleteId, category, enabled, language });
    const isLanguageChange = language !== undefined;
    const isGroupChange = !isLanguageChange && group !== undefined;
    // S2: `group_chat` is a valid category only while group_chat_notif_kind is on (off = 400, as before).
    const groupChatOn = !isLanguageChange && !isGroupChange && category === GROUP_CHAT_CATEGORY ? await groupChatKindOn() : false;
    // S21: `photos` and `week_summary` are always valid; what is saved is the member's own choice.
    const isSplit = isSplitCategory(category);
    if (!athleteId || (isGroupChange ? !isPrefGroup(group) : isLanguageChange
      ? !isSupportedNotificationLocale(language)
      : !isSplit && !(categoriesFor({ groupChatKind: groupChatOn }) as readonly string[]).includes(category ?? ''))) {
      return NextResponse.json(
        { error: 'athleteId and either a valid category or a supported language required' },
        { status: 400 },
      );
    }
    const { denied } = await gate(request, athleteId);
    if (denied) return denied;
    const supabase = createServerClient();
    // Read current, merge, write back (small JSON; no concurrent-writer concern per user).
    const cur = await supabase.from('athletes').select('role, notification_prefs').eq('id', athleteId).maybeSingle();
    if (isMigrationMissing(cur.error)) {
      return NextResponse.json({ error: 'notification_prefs not migrated (run migration 038)' }, { status: 501 });
    }
    if (cur.error) throw cur.error;
    const saved = (cur.data?.notification_prefs || {}) as Record<string, unknown>;
    const next = isGroupChange && isPrefGroup(group)
      // Only that group's categories change; every other key is kept as it was (categories.ts applyGroup).
      ? applyGroup(saved, group, !!enabled)
      : {
        ...saved,
        // `language` is already known to be exactly 'he' or 'en' — the guard above
        // is the strict check, so nothing needs normalizing on the way in.
        ...(isLanguageChange ? { language } : { [category as string]: !!enabled }),
      };
    const { error } = await supabase.from('athletes').update({ notification_prefs: next }).eq('id', athleteId);
    if (error) {
      if (isMigrationMissing(error)) {
        return NextResponse.json({ error: 'notification_prefs not migrated (run migration 038)' }, { status: 501 });
      }
      throw error;
    }
    const isStaff = isStaffRole(cur.data?.role);
    const showGroupChat = groupChatOn || (await groupChatKindOn(supabase));
    return NextResponse.json({
      prefs: withGroupChat(shownPrefs(next, isStaff, cur.data?.role), next, isStaff, cur.data?.role, showGroupChat),
      isStaff,
      groups: groupStates(next as SavedPrefs, isStaff),
    });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// The morning reminder's two fields (trainee-experience-v2 screen 9), in their own body so
// neither the category toggles nor the language can be clobbered by them, nor they by
// those. Validated by academy/morning-reminder.ts readReminderPatch (time snapped to the
// 5-minute grid, anything else a 400), merged with every other key kept as it was.
// PATCH /api/athletes/notification-prefs { athleteId, morningReminder: { enabled?, time? } }
export async function PATCH(request: Request) {
  try {
    const parsed = await parseJsonBody(request, PrefsPatchBody);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;
    const athleteId = body && typeof body.athleteId === 'string' ? body.athleteId : '';
    // { athleteId, quietHours: { enabled, from, to } } — its own body, like the reminder.
    const quiet = body && 'quietHours' in body ? readQuietPatch(body.quietHours) : undefined;
    // { athleteId, teammateRuns: { scope: 'all'|'picked'|'off', picked: athleteId[] } } — its own body, like the reminder.
    if (body && 'teammateRuns' in body) {
      const runs = readTeammateRunsPatch(body.teammateRuns);
      if (!athleteId || !runs) return NextResponse.json({ error: "teammateRuns { scope: 'all'|'picked'|'off', picked: string[] } required", code: 'bad_request' }, { status: 400 });
      const { denied } = await gate(request, athleteId);
      if (denied) return denied;
      const supabase = createServerClient();
      const cur = await supabase.from('athletes').select('role, notification_prefs').eq('id', athleteId).maybeSingle();
      if (isMigrationMissing(cur.error)) return NextResponse.json({ error: 'notification_prefs not migrated (run migration 038)' }, { status: 501 });
      if (cur.error) throw cur.error;
      // Only real members can be picked, and never yourself: unknown ids are dropped, not stored.
      const known = await pickedRunnerCards(supabase, runs.picked.filter((id) => id !== athleteId), { athleteId, isStaff: isStaffRole(cur.data?.role) });
      const next = { ...((cur.data?.notification_prefs || {}) as SavedPrefs), teammateRuns: { scope: runs.scope, picked: known.map((r) => r.id) } };
      const { error } = await supabase.from('athletes').update({ notification_prefs: next }).eq('id', athleteId);
      if (error) throw error;
      return NextResponse.json({ prefs: shownPrefs(next, isStaffRole(cur.data?.role), cur.data?.role), teammateRuns: next.teammateRuns, pickedRunners: known });
    }
    const patch = quiet === undefined ? readReminderPatch(body) : null;
    if (athleteId && quiet) {
      const { denied } = await gate(request, athleteId);
      if (denied) return denied;
      const supabase = createServerClient();
      const cur = await supabase.from('athletes').select('role, notification_prefs').eq('id', athleteId).maybeSingle();
      if (isMigrationMissing(cur.error)) return NextResponse.json({ error: 'notification_prefs not migrated (run migration 038)' }, { status: 501 });
      if (cur.error) throw cur.error;
      const next = { ...((cur.data?.notification_prefs || {}) as SavedPrefs), quietHours: quiet };
      const { error } = await supabase.from('athletes').update({ notification_prefs: next }).eq('id', athleteId);
      if (error) throw error;
      return NextResponse.json({ prefs: shownPrefs(next, isStaffRole(cur.data?.role), cur.data?.role), quietHours: quiet });
    }
    if (quiet === null) return NextResponse.json({ error: 'quietHours { enabled: boolean, from: "HH:MM", to: "HH:MM" } required' }, { status: 400 });
    if (!athleteId || !patch) {
      return NextResponse.json({ error: 'athleteId and morningReminder { enabled: boolean, time: "HH:MM" } required' }, { status: 400 });
    }
    const { denied } = await gate(request, athleteId);
    if (denied) return denied;
    const supabase = createServerClient();
    const cur = await supabase.from('athletes').select('role, notification_prefs').eq('id', athleteId).maybeSingle();
    if (isMigrationMissing(cur.error)) {
      return NextResponse.json({ error: 'notification_prefs not migrated (run migration 038)' }, { status: 501 });
    }
    if (cur.error) throw cur.error;
    const saved = (cur.data?.notification_prefs || {}) as SavedPrefs;
    // From what the cron does today, so a time-only change keeps the reminder as it was.
    const morningReminder = { ...readReminderPref(saved, TRAINEE_V2_FOR_ALL), ...patch };
    const next = { ...saved, morningReminder };
    const { error } = await supabase.from('athletes').update({ notification_prefs: next }).eq('id', athleteId);
    if (error) {
      if (isMigrationMissing(error)) {
        return NextResponse.json({ error: 'notification_prefs not migrated (run migration 038)' }, { status: 501 });
      }
      throw error;
    }
    const isStaff = isStaffRole(cur.data?.role);
    return NextResponse.json({ prefs: shownPrefs(next, isStaff, cur.data?.role), isStaff, morningReminder });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
