import { NextResponse } from 'next/server';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { chatExclusions, isMutedAt, settingsForMember } from '@/lib/group-chat/mutes';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { getStreamServerClient, CHANNEL_TYPE, upsertStreamUsersFromAthletes } from '@/lib/stream/server';
import { ensureGroupChannel, groupChannelId, groupChatMembers } from '@/lib/group-chat/server';
import {
  createSyncMemo, isStaffGuest, mayEnter, mayOpen, sortRows, visibleGroupIds, type ChatRow,
} from '@/lib/group-chat/logic';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

/** Repeat opens within ~5 min skip the full membership sync (per instance, best-effort). */
const recentlySynced = createSyncMemo();
/** Test hook. */
export function __resetGroupChatSyncMemo() { recentlySynced.clear(); }

/**
 * GET /api/group-chat — the caller's chat list: one row per group chat they sit in, with the last
 * message, its time and the caller's own unread count (Stream queried AS the caller, so the count
 * is theirs). Staff see every group; a runner their own group and any pack they lead.
 * A Stream outage still lists the chats (as unused) and says so in `streamError`.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();

    const [{ data: groups, error }, { data: me }, { data: led }, settings, vis] = await Promise.all([
      db.from('groups').select('id, name'),
      caller.athleteId ? db.from('athletes').select('group_id').eq('id', caller.athleteId).maybeSingle() : Promise.resolve({ data: null }),
      caller.athleteId ? db.from('pack_leaders').select('pack_id').eq('athlete_id', caller.athleteId) : Promise.resolve({ data: [] }),
      settingsForMember(db, caller.athleteId),
      callerVisibility(db, caller),
    ]);
    if (error) return NextResponse.json({ error: 'Internal error', code: 'internal' }, { status: 500 });

    const all = (groups || []) as Array<{ id: string; name: string | null }>;
    const visible = visibleGroupIds(caller, all.map((g) => g.id), (me as { group_id?: string } | null)?.group_id ?? null,
      ((led || []) as Array<{ pack_id: string }>).map((r) => r.pack_id))
      // App Review (01.12): a test-account caller only ever gets its demo group's chat, even if it
      // were moved into a real group or made a pack leader.
      .filter((id) => !vis.scope || vis.scope.groupIds.has(id));
    // Task 220: chats the caller left are off the list (named in `left`, so a client can offer
    // "rejoin"); muted ones stay, flagged. One read of group_chat_mutes; fails open (nobody muted, nobody left).
    const now = new Date();
    const ids = visible.filter((id) => !settings.get(id)?.leftAt);
    const leftIds = visible.filter((id) => settings.get(id)?.leftAt);
    const name = new Map(all.map((g) => [g.id, g.name || g.id]));
    const byChannel = new Map(ids.map((id) => [groupChannelId(id), id]));
    const rows = new Map<string, ChatRow>(ids.map((id) => [id, {
      groupId: id, name: name.get(id) || id, channelId: groupChannelId(id),
      lastText: null, lastAuthorId: null, lastAuthorName: null, lastAt: null, unread: 0, lastReadByOthers: null,
      muted: isMutedAt(settings.get(id), now),
    }]));

    let streamError: string | null = null;
    if (ids.length && caller.athleteId) {
      try {
        const stream = getStreamServerClient();
        const channels = await stream.queryChannels(
          { type: CHANNEL_TYPE, id: { $in: [...byChannel.keys()] } },
          [{ last_message_at: -1 }],
          { limit: 30, message_limit: 1, state: true, user_id: caller.athleteId },
        );
        for (const ch of channels) {
          const gid = ch.id ? byChannel.get(ch.id) : undefined;
          const row = gid ? rows.get(gid) : undefined;
          if (!row) continue;
          const last = [...(ch.state.messages ?? [])].reverse().find((m) => m.type !== 'deleted' && !m.parent_id);
          let unread = 0;
          try { unread = ch.countUnread(); } catch { unread = 0; }
          const lastAt = last?.created_at ? new Date(last.created_at as string | Date).toISOString() : null;
          let readByOthers: boolean | null = null;
          if (last && last.user?.id === caller.athleteId && lastAt) {
            const reads = Object.entries(ch.state.read ?? {}).filter(([uid]) => uid !== caller.athleteId);
            readByOthers = reads.some(([, r]) => r?.last_read && new Date(r.last_read).getTime() >= Date.parse(lastAt));
          }
          rows.set(row.groupId, {
            ...row, lastText: last?.text ?? null, lastAuthorId: last?.user?.id ?? null,
            lastAuthorName: (last?.user?.name as string | undefined) ?? null, lastAt, unread, lastReadByOthers: readByOthers,
          });
        }
      } catch (err) {
        // Never the raw error: Stream's messages can carry member ids. The detail is in the log.
        streamError = 'chat service unavailable';
        console.error('GET /api/group-chat — Stream unavailable:', err);
      }
    }

    // `mutedUntil`: when a timed mute ends; null for an endless mute and for an unmuted chat.
    const list = sortRows([...rows.values()]).map((r) => ({ ...r, mutedUntil: r.muted ? settings.get(r.groupId)?.mutedUntil ?? null : null }));
    return NextResponse.json({
      chats: list,
      // The tab total leaves muted chats out (WhatsApp does the same); each row keeps its own count.
      unreadTotal: list.reduce((s, r) => s + (r.muted ? 0 : r.unread), 0),
      left: leftIds.map((id) => ({ groupId: id, name: name.get(id) || id })),
      streamError,
    });
  } catch (err: unknown) {
    console.error('GET /api/group-chat error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/**
 * POST /api/group-chat {groupId} — open one group's chat: membership check, find-or-create the
 * channel, refresh its members. Returns what the client needs to read it with its Stream token
 * (POST /api/run-chat/token): `{groupId, name, channelId, cid, members, viewerId}`.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const body = await request.json().catch(() => ({}));
    const groupId = String(body?.groupId || '').trim();
    if (!groupId) return NextResponse.json({ error: 'groupId required', code: 'bad_request' }, { status: 400 });
    const db = createServerClient();
    const roster = await groupChatMembers(db, groupId);
    if (!roster) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    const members = roster.ids;
    // Staff see every group in the list (visibleGroupIds), so they may open any group the list
    // shows them — after the same test-account scope the list applies. Never wider than the list.
    let listed = false;
    if (!mayEnter(caller, members) && (caller.isStaff || caller.isSuperUser)) {
      const vis = await callerVisibility(db, caller);
      listed = !vis.scope || vis.scope.groupIds.has(groupId);
    }
    if (!mayOpen(caller, members, listed)) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
    const { left } = await chatExclusions(db, groupId, members);
    if (caller.athleteId && left.has(caller.athleteId)) {
      return NextResponse.json({ error: 'left this chat', left: true, code: 'forbidden' }, { status: 403 });
    }
    const room = members.filter((id) => !left.has(id));
    const guest = isStaffGuest(caller, room) ? caller.athleteId : null;
    const stream = getStreamServerClient();
    const [{ data: g }] = await Promise.all([
      db.from('groups').select('name').eq('id', groupId).maybeSingle(),
      (async () => {
        if (!recentlySynced.fresh(groupId)) {
          await ensureGroupChannel(stream, db, groupId, { ...roster, ids: room }, caller.athleteId);
          recentlySynced.mark(groupId);
        }
        // Like syncAcademyThreadCoaches: listed staff become channel members, so their Stream
        // token can read the channel. (A later full sync drops them; the next open re-adds.)
        if (guest) {
          try {
            await upsertStreamUsersFromAthletes(stream, db, [guest]);
            await stream.channel(CHANNEL_TYPE, groupChannelId(groupId)).addMembers([guest]);
          } catch (err) {
            console.warn('group chat: adding staff member failed', err);
          }
        }
      })(),
    ]);
    const id = groupChannelId(groupId);
    return NextResponse.json({
      groupId, name: g?.name || groupId, channelId: id, cid: `${CHANNEL_TYPE}:${id}`,
      members: guest ? [...room, guest] : room, viewerId: caller.athleteId ?? null,
    });
  } catch (err: unknown) {
    console.error('POST /api/group-chat error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
