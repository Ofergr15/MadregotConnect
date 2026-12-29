import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { packThreadMembers, type Roster } from '@/lib/packs/thread-server';
import { packChannelId } from '@/lib/packs/server';
import { chatYouthIds, sharedYouthRead } from '@/lib/youth/chat';
import { chatExclusions } from './mutes';
import { withPackChat } from './switch';
import { CHANNEL_TYPE, getStreamServerClient, upsertStreamUsersFromAthletes } from '@/lib/stream/server';
import { closedAmong, isClosedRow } from '@/lib/auth/closed-row';
import { chatClosesOn } from '@/lib/stream/closes-switch';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { recentlySynced, rosterUnsure, visibleGroupIds } from './logic';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * The group's channel id. Reuses the b23 pack channel key on purpose: a pack chat that already
 * has history keeps it, and a club group gets the same shape (it is a `groups` row too).
 */
export const groupChannelId = packChannelId;

/** Who sits in the room (`{ ids, complete }`). Null = no such group. Members, leaders, active club coaches and the manager seat; nobody under 21. */
export const groupChatMembers = packThreadMembers;

/**
 * Who opened a room, for Stream: the club's server and not the first member who came in, so nobody of the room is its owner
 * there. Not a member, and nobody can sign in as it. A room that exists already keeps the owner it has. Not written at Stream: no chat
 * stops for it, a new room has its first member as the owner, and the next room that is checked tries again.
 */
export const ROOM_OWNER = 'madregot-club';
const ownerWritten = new WeakSet<StreamChat>();
/** Is the owner there to be named. */
async function writeRoomOwner(stream: StreamChat): Promise<boolean> {
  if (ownerWritten.has(stream)) return true;
  try {
    await stream.upsertUser({ id: ROOM_OWNER, name: 'מדרגות', role: 'user' });
  } catch (err) {
    console.warn('group chat: the owner of the rooms was not written', errorCode(err));
    return false;
  }
  ownerWritten.add(stream);
  return true;
}

/** Who is in the Stream channel but no longer belongs (changed group, left the pack, removed coach). */
export function membersLeaving(current: readonly string[], wanted: readonly string[]): string[] {
  const keep = new Set(wanted);
  return [...new Set(current)].filter((id) => id && !keep.has(id));
}

const MEMBER_PAGE = 100;
/** Stream takes at most this many people in one call. */
const AT_ONCE = 100;
const inParts = (ids: readonly string[]): string[][] => Array.from({ length: Math.ceil(ids.length / AT_ONCE) }, (_, i) => ids.slice(i * AT_ONCE, (i + 1) * AT_ONCE));

/**
 * Of these people, who is in the club today: only they are put in a room. Behind no switch, and it takes nobody out (that is
 * `removed_member_chat_closes`). Null = not read: nobody is put in this time.
 */
export async function whoIsInTheClub(db: SupabaseClient, athleteIds: readonly string[]): Promise<Set<string> | null> {
  const here = new Set<string>();
  try {
    for (const part of inParts([...new Set(athleteIds)].filter(Boolean))) {
      const { data, error } = await db.from('athletes').select('id, email, status').in('id', part);
      if (error || !data) return null;
      for (const row of data as Array<{ id: string; email: string | null; status: string | null }>) if (!isClosedRow(row)) here.add(String(row.id));
    }
  } catch {
    return null;
  }
  return here;
}

/** `ids` are put in the room. `stay`: who may also remain in it if they are there already (default: nobody else). */
export type Room = Roster & { stay?: string[] };

/** Every member id Stream holds for the channel, paged. */
export async function currentMemberIds(channel: ReturnType<StreamChat['channel']>): Promise<string[]> {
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
 * Find-or-create the channel, add `roster.ids` and take out whoever is in neither `ids` nor `stay`: adds whoever belongs and
 * removes whoever no longer does (the client reads the channel straight from Stream, so a member
 * left in it keeps reading history and live messages). Same diff as `syncAcademyThreadCoaches`.
 * Idempotent; membership errors are logged, not thrown — the next open or move retries.
 * Removal runs only when `roster.complete` (every read behind it succeeded, or found no such
 * table/column): one failed read must never eject the staff (Q29-2). Adds always run.
 * `clean`: nobody is in the room who should not be. False when that was not checked, or a removal failed.
 * `gone`: who is on the roster and was removed from the club. `waiting`: who was not put in by `whoIsInTheClub`; if they are in the room, they stay.
 */
export async function ensureGroupChannel(
  stream: StreamChat, db: SupabaseClient, groupId: string, roster: Room, createdBy: string | null,
) {
  // A removed manager still holds the role on the row: not put in, and not left in either. Nobody is named while `removed_member_chat_closes` is off.
  const gone = new Set<string>();
  for (const part of inParts([...new Set(roster.ids)])) {
    for (const m of (await upsertStreamUsersFromAthletes(stream, db, part)) ?? []) gone.add(m);
  }
  // Who may only stay is looked up and not written to Stream: people under 21 can be among them.
  const added = new Set(roster.ids);
  const stay = [...new Set(roster.stay ?? [])].filter((m) => !added.has(m));
  if (stay.length && (await chatClosesOn(db))) {
    for (const part of inParts(stay)) for (const m of await closedAmong(db, part)) gone.add(m);
  }
  const club = await whoIsInTheClub(db, roster.ids);
  if (!club) console.warn('group chat: who is in the club was not read, nobody is put in', groupId);
  const members = roster.ids.filter((m) => !gone.has(m) && club?.has(m));
  const waiting = roster.ids.filter((m) => !gone.has(m) && !club?.has(m));
  const id = groupChannelId(groupId);
  const opener = createdBy === ROOM_OWNER && members.length && !(await writeRoomOwner(stream)) ? null : createdBy;
  const channel = stream.channel(CHANNEL_TYPE, id, { members: members.slice(0, AT_ONCE), created_by_id: opener || members[0] } as Record<string, unknown>);
  if (members.length) {
    try { await channel.create(); } catch { /* exists */ }
    for (const part of inParts(members)) {
      try { await channel.addMembers(part); } catch (err) { console.warn('group chat: addMembers failed', errorCode(err)); }
    }
  }
  const removed: string[] = [];
  if (!roster.complete) {
    console.warn('group chat: roster incomplete, skipping stale-member removal', id);
    return { channel, id, cid: `${CHANNEL_TYPE}:${id}`, removed, clean: false, gone: [...gone], waiting };
  }
  let clean = !!club;
  try {
    const leaving = membersLeaving(await currentMemberIds(channel), [...members, ...waiting, ...(roster.stay ?? []).filter((m) => !gone.has(m))]);
    for (const part of inParts(leaving)) { await channel.removeMembers(part); removed.push(...part); }
  } catch (err) {
    clean = false;
    console.warn('group chat: removing stale members failed', errorCode(err));
  }
  // Whoever is out now may belong again in a minute (their birth date is saved): the next open checks the room.
  if (removed.length || !clean) recentlySynced.forget(groupId);
  return { channel, id, cid: `${CHANNEL_TYPE}:${id}`, removed, clean, gone: [...gone], waiting };
}

/**
 * Re-sync the chats of these groups. Never throws. The pack chat's switch decides only who is ADDED: somebody of the pack
 * who is in the room already stays in it. True = every one of the rooms was checked, and nobody is in it who should not be.
 *
 * `moved`: a pack move of this person (the from + to group), and it works with the switches off too. They come into the
 * new room and go out of the old one. Only who is not of the pack goes out: who is out for their age, or left the chat, is
 * not put in, and is taken out only when the chat itself is opened. Nobody of the pack has a switch: the whole roster is
 * added, as it always was; somebody has: only those who do, and the person who moved.
 */
export async function syncGroupChats(db: SupabaseClient, groupIds: Array<string | null | undefined>, opts: { createdBy?: string | null; moved?: string } = {}): Promise<boolean> {
  const ids = [...new Set(groupIds.filter((g): g is string => !!g))];
  if (!ids.length) return true;
  let clean = true;
  let stream: StreamChat;
  try { stream = getStreamServerClient(); } catch { return false; /* Stream not configured */ }
  for (const gid of ids) {
    try {
      const roster = await groupChatMembers(db, gid);
      if (!roster) { clean = false; continue; }
      // Who left the chat stays out of it. Not known who left: no sync, or it would put them back.
      const { left, readFailed } = await chatExclusions(db, gid, roster.ids);
      if (readFailed) { console.warn('group chat: who left was not read, sync skipped', gid); clean = false; continue; }
      const stay = roster.ids.filter((id) => !left.has(id));
      const room: Room = await withPackChat(db, { ...roster, ids: stay, stay });
      const inUse = room.ids.length > 0;
      if (opts.moved) {
        const having = new Set(room.ids);
        room.ids = having.size ? stay.filter((id) => having.has(id) || id === opts.moved) : stay;
        room.stay = [...roster.ids, ...roster.young];
      }
      if (!(await ensureGroupChannel(stream, db, gid, room, inUse ? ROOM_OWNER : opts.createdBy ?? null)).clean) clean = false;
    } catch (err) {
      clean = false;
      console.warn('group chat: membership sync failed', gid, errorCode(err));
    }
  }
  return clean;
}

/**
 * Every group's roster (same read mayEnter uses), keyed by group id, and the groups whose roster can't say whether
 * this caller is in it (`unsure`): ask `ownGroups` about those. "Not read" is not "not a member".
 */
export async function groupRosters(db: SupabaseClient, groupIds: readonly string[], athleteId: string): Promise<{ rosters: Map<string, string[] | null>; unsure: string[] }> {
  const youth = sharedYouthRead(db);
  const read = await Promise.all(groupIds.map(async (id) => ({ id, roster: await groupChatMembers(db, id, { youth }).catch(() => undefined) })));
  return {
    rosters: new Map(read.map(({ id, roster }) => [id, roster?.ids ?? null])),
    unsure: read.filter(({ roster }) => rosterUnsure(roster, athleteId)).map(({ id }) => id),
  };
}

/**
 * Of these groups, the ones this member is in by their own rows: the rules of `packThreadMembers`, asked about one
 * person. So it never adds a chat that a full roster would not have. `complete`: every one of the reads succeeded, so
 * the rest are a real no. Under 21: none. Whether they are was not read: none, and not `complete`.
 */
export async function ownGroups(db: SupabaseClient, athleteId: string, groupIds: readonly string[]): Promise<{ ids: string[]; complete: boolean }> {
  const [row, seat, led, youth] = await Promise.all([
    db.from('athletes').select('group_id, status, role').eq('id', athleteId).maybeSingle(),
    db.from('athletes').select('extra_roles, is_super_user').eq('id', athleteId).maybeSingle(),
    db.from('pack_leaders').select('pack_id').eq('athlete_id', athleteId),
    chatYouthIds(db).catch(() => null),
  ]);
  if (!youth) return { ids: [], complete: false };
  if (youth.has(athleteId)) return { ids: [], complete: true };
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
