import type { SupabaseClient } from '@supabase/supabase-js';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { groupChatMembers, type Room } from '@/lib/group-chat/server';
import { mayEnter, rosterUnsure } from '@/lib/group-chat/logic';
import { chatExclusions } from '@/lib/group-chat/mutes';
import { hasPackChat, withPackChat } from '@/lib/group-chat/switch';
import type { FeatureKey } from '@/lib/features/flags';
import { reportRouteError } from '@/lib/sentry/report-route-error';

/**
 * Q-097 (exposure narrowing, 16.12): ONE answer to "may this caller read this group's chat", for
 * every route that reads it — open, search, photos, read point. Before, only opening and sending
 * checked that the caller had LEFT the chat, and only the chat list applied the closed-world scope
 * (test account / U21 youth: `callerVisibility().scope`). So a member who left could still search
 * the room and fetch its photos, and a scoped caller could search a group they were never shown.
 *
 * The order is the response the caller gets: 404 the caller does not have the pack chat (its switch), 404 no such group, 403 not on the roster, 403 out of
 * scope, 403 `left`. Pure part exported for tests.
 */
export type ChatAccessDenial = { status: 404 | 403; code: 'not_found' | 'forbidden'; left?: true; reason: string };

export function decideChatAccess(input: {
  groupId: string;
  callerId: string | null;
  roster: readonly string[] | null;
  /** null = the caller has no closed-world scope (a real member or staff). */
  scopeGroupIds: ReadonlySet<string> | null;
  left: ReadonlySet<string>;
  /** The settings (left/muted) read failed: we can't tell whether the caller left, so deny. */
  settingsReadFailed?: boolean;
}): ChatAccessDenial | null {
  if (!input.roster) return { status: 404, code: 'not_found', reason: 'not found' };
  if (!mayEnter({ athleteId: input.callerId, isStaff: false, isSuperUser: false }, input.roster)) return { status: 403, code: 'forbidden', reason: 'forbidden' };
  if (input.scopeGroupIds && !input.scopeGroupIds.has(input.groupId)) return { status: 403, code: 'forbidden', reason: 'forbidden' };
  if (input.settingsReadFailed) return { status: 403, code: 'forbidden', reason: 'forbidden' };
  if (input.callerId && input.left.has(input.callerId)) return { status: 403, code: 'forbidden', left: true, reason: 'left this chat' };
  return null;
}

/**
 * The I/O around decideChatAccess. `left` is returned so a sender can keep leavers out of the room. `features`: the
 * switches that open the caller's screen, any one of them (default: the pack chat's own).
 */
export async function chatAccess(db: SupabaseClient, caller: VerifiedCaller, groupId: string, features?: readonly FeatureKey[]): Promise<
  | { denied: ChatAccessDenial; roster: null; left: Set<string> }
  | { denied: null; roster: Room; left: Set<string>; muted: Set<string> }
> {
  // Visibility doesn't need the roster: start it now so the two reads overlap.
  const visP = callerVisibility(db, caller);
  visP.catch(() => {}); // a denial below never awaits it; keep an early rejection from going unhandled
  if (caller.athleteId && !(await hasPackChat(db, caller.athleteId, features))) {
    return { denied: { status: 404, code: 'not_found', reason: 'not found' }, roster: null, left: new Set() };
  }
  const roster = await groupChatMembers(db, groupId);
  // The app words a 403 as "only for the pack's members": never for a member whose roster was not read.
  if (caller.athleteId && rosterUnsure(roster, caller.athleteId)) throw new Error(`chat roster not read: ${groupId}`);
  if (!roster || !mayEnter(caller, roster.ids)) {
    return { denied: decideChatAccess({ groupId, callerId: caller.athleteId ?? null, roster: roster?.ids ?? null, scopeGroupIds: null, left: new Set() })!, roster: null, left: new Set() };
  }
  const [vis, { left, muted, readFailed }] = await Promise.all([
    visP,
    chatExclusions(db, groupId, roster.ids),
  ]);
  if (readFailed) {
    reportRouteError('group-chat/access', new Error('chat settings read failed; denying (fail closed)'), { groupId }, 403);
  }
  const denied = decideChatAccess({
    groupId, callerId: caller.athleteId ?? null, roster: roster.ids, scopeGroupIds: vis.scope?.groupIds ?? null, left,
    settingsReadFailed: readFailed,
  });
  if (denied) return { denied, roster: null, left };
  // The people who can open it: nobody else is put in it, listed in it or pushed from it. Who is in it already stays (`stay`)
  // while they are of the pack: the older screen and this one are the same room, and one person's try must not empty it.
  const room: Room = { ...roster, stay: roster.ids.filter((id) => !left.has(id)) };
  return { denied: null, roster: await withPackChat(db, room), left, muted };
}

/** The JSON body a route answers a denial with (`left: true` lets the client offer "rejoin"). */
export function denialBody(d: ChatAccessDenial) {
  return { error: d.reason, code: d.code, ...(d.left ? { left: true } : {}) };
}
