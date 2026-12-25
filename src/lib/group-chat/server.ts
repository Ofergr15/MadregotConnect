import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { packThreadMembers, type Roster } from '@/lib/packs/thread-server';
import { packChannelId } from '@/lib/packs/server';
import { CHANNEL_TYPE, getStreamServerClient, upsertStreamUsersFromAthletes } from '@/lib/stream/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { rosterUnsure, visibleGroupIds } from './logic';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';

/**
 * The group's channel id. Reuses the b23 pack channel key on purpose: a pack chat that already
 * has history keeps it, and a club group gets the same shape (it is a `groups` row too).
 */
export const groupChannelId = packChannelId;

/** Who sits in the room (`{ ids, complete }`). Null = no such group. Members, leaders, active club coaches and the manager seat. */
export const groupChatMembers = packThreadMembers;

/** Who is in the Stream channel but no longer belongs (changed group, left the pack, removed coach). */
export function membersLeaving(current: readonly string[], wanted: readonly string[]): string[] {
  const keep = new Set(wanted);
  return [...new Set(current)].filter((id) => id && !keep.has(id));
}

const MEMBER_PAGE = 100;

/** Every member id Stream holds for the channel, paged. */
async function currentMemberIds(channel: ReturnType<StreamChat['channel']>): Promise<string[]> {
  const ids: string[] = [];
  for (let offset = 0; offset < 5000; offset += MEMBER_PAGE) {
    const { members } = await channel.queryMembers({}, [], { limit: MEMBER_PAGE, offset });
    for (const m of members || []) {
      const uid = m.user_id || m.user?.id;
      if (uid) ids.push(uid);
    }
    if (!members || members.length < MEMBER_PAGE) break;
  }
  return ids;
}

/**
 * Find-or-create the channel and make its membership exactly `roster.ids`: adds whoever belongs and
 * removes whoever no longer does (the client reads the channel straight from Stream, so a member
 * left in it keeps reading history and live messages). Same diff as `syncAcademyThreadCoaches`.
 * Idempotent; membership errors are logged, not thrown — the next open or move retries.
 * Removal runs only when `roster.complete` (every read behind it succeeded, or found no such
 * table/column): one failed read must never eject the staff (Q29-2). Adds always run.
 */
export async function ensureGroupChannel(
  stream: StreamChat, db: SupabaseClient, groupId: string, roster: Roster, createdBy: string | null,
) {
  const members = roster.ids;
  await upsertStreamUsersFromAthletes(stream, db, members);
  const id = groupChannelId(groupId);
  const channel = stream.channel(CHANNEL_TYPE, id, { members, created_by_id: createdBy || members[0] } as Record<string, unknown>);
  try { await channel.create(); } catch { /* exists */ }
  if (members.length) {
    try { await channel.addMembers(members); } catch (err) { console.warn('group chat: addMembers failed', err); }
  }
  let removed: string[] = [];
  if (!roster.complete) {
    console.warn('group chat: roster incomplete, skipping stale-member removal', id);
    return { channel, id, cid: `${CHANNEL_TYPE}:${id}`, removed };
  }
  try {
    const leaving = membersLeaving(await currentMemberIds(channel), members);
    if (leaving.length) { await channel.removeMembers(leaving); removed = leaving; }
  } catch (err) {
    console.warn('group chat: removing stale members failed', err);
  }
  return { channel, id, cid: `${CHANNEL_TYPE}:${id}`, removed };
}

/**
 * Re-sync the chats of the groups a membership change touched (a transfer's from + to group).
 * Never throws: the move is already committed, and the next open of the chat re-syncs anyway.
 */
export async function syncGroupChats(db: SupabaseClient, groupIds: Array<string | null | undefined>): Promise<void> {
  const ids = [...new Set(groupIds.filter((g): g is string => !!g))];
  if (!ids.length) return;
  let stream: StreamChat;
  try { stream = getStreamServerClient(); } catch { return; /* Stream not configured */ }
  for (const gid of ids) {
    try {
      const members = await groupChatMembers(db, gid);
      if (members) await ensureGroupChannel(stream, db, gid, members, null);
    } catch (err) {
      console.warn('group chat: membership sync failed', gid, err);
    }
  }
}

/**
 * Every group's roster (same read mayEnter uses), keyed by group id, and the groups whose roster can't say whether
 * this caller is in it (`unsure`): ask `ownGroups` about those. "Not read" is not "not a member".
 */
export async function groupRosters(db: SupabaseClient, groupIds: readonly string[], athleteId: string): Promise<{ rosters: Map<string, string[] | null>; unsure: string[] }> {
  const read = await Promise.all(groupIds.map(async (id) => ({ id, roster: await groupChatMembers(db, id).catch(() => undefined) })));
  return {
    rosters: new Map(read.map(({ id, roster }) => [id, roster?.ids ?? null])),
    unsure: read.filter(({ roster }) => rosterUnsure(roster, athleteId)).map(({ id }) => id),
  };
}

/**
 * Of these groups, the ones this member is in by their own rows: the rules of `packThreadMembers`, asked about one
 * person. So it never adds a chat that a full roster would not have. `complete`: every one of the reads succeeded, so
 * the rest are a real no.
 */
export async function ownGroups(db: SupabaseClient, athleteId: string, groupIds: readonly string[]): Promise<{ ids: string[]; complete: boolean }> {
  const [row, seat, led] = await Promise.all([
    db.from('athletes').select('group_id, status, role').eq('id', athleteId).maybeSingle(),
    db.from('athletes').select('extra_roles, is_super_user').eq('id', athleteId).maybeSingle(),
    db.from('pack_leaders').select('pack_id').eq('athlete_id', athleteId),
  ]);
  const me = row.data as { group_id?: string | null; status?: string | null; role?: string | null } | null;
  const extra = seat.data as { extra_roles?: string[] | null; is_super_user?: boolean | null } | null;
  const packs = new Set(((led.data || []) as Array<{ pack_id: string }>).map((r) => r.pack_id));
  const active = !!me && (me.status ?? 'active') === 'active';
  const everywhere = (active && ['coach', 'academy_coach'].includes(me?.role ?? ''))
    || me?.role === 'admin' || extra?.is_super_user === true || !!extra?.extra_roles?.includes('academy_manager');
  return {
    ids: groupIds.filter((id) => everywhere || packs.has(id) || (active && me?.group_id === id)),
    complete: [row, seat, led].every((r) => !r.error || isSchemaMissing(r.error)),
  };
}

/**
 * The group chats this caller sits in, with names: only groups whose roster holds them, for every
 * role. One place for the list GET /api/group-chat and GET …/unread both answer. `unsure`: see groupRosters.
 */
export async function visibleChatGroups(
  db: SupabaseClient, caller: Pick<VerifiedCaller, 'athleteId' | 'isStaff' | 'isSuperUser'>,
): Promise<{ error: { message: string } | null; groups: Array<{ id: string; name: string }>; unsure?: string[] }> {
  const { data: groups, error } = await db.from('groups').select('id, name');
  if (error) return { error, groups: [] };
  const all = (groups || []) as Array<{ id: string; name: string | null }>;
  const { rosters, unsure } = caller.athleteId ? await groupRosters(db, all.map((g) => g.id), caller.athleteId) : { rosters: new Map(), unsure: [] };
  const ids = visibleGroupIds(caller, all.map((g) => g.id), rosters);
  const name = new Map(all.map((g) => [g.id, g.name || g.id]));
  return { error: null, groups: ids.map((id) => ({ id, name: name.get(id) || id })), unsure };
}
