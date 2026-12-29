import { messageApproval } from '@/lib/plan-builder/message-approval';
import { NextResponse } from 'next/server';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { isMutedAt, settingsForMember } from '@/lib/group-chat/mutes';
import { chatAccess, denialBody } from '@/lib/group-chat/access';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { getStreamServerClient, CHANNEL_TYPE } from '@/lib/stream/server';
import { ensureGroupChannel, groupChannelId, groupChatMembers, ownGroups, ROOM_OWNER } from '@/lib/group-chat/server';
import { hasPackChat } from '@/lib/group-chat/switch';
import { sharedYouthRead } from '@/lib/youth/chat';
import {
  mayEnter, recentlySynced, rosterUnsure, sortRows, visibleGroupIds, type ChatRow,
} from '@/lib/group-chat/logic';
import { chatReceipts, readersShownTo } from '@/lib/chat-receipts';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** Who the room was synced for. Repeat opens within ~5 min skip the full membership sync (per instance, best-effort). */
export function syncKey(groupId: string, room: string[]): string {
  return `${groupId}|${[...room].sort().join(',')}`;
}
/** Test hook. */
export function __resetGroupChatSyncMemo() { recentlySynced.clear(); }

/**
 * GET /api/group-chat — the caller's chat list: one row per group chat they sit in, with the last
 * message, its time and the caller's own unread count (Stream queried AS the caller, so the count
 * is theirs). Only groups whose roster holds the caller, for every role.
 * A Stream outage still lists the chats (as unused) and says so in `streamError`.
 * A group whose roster was not read is decided by the caller's own rows, by the same rules (ownGroups): their chat
 * stays, with `degraded: true` on it and on the answer. Nothing to list and no way to tell: 500, not an empty list.
 * A caller without the pack chat (`native_pack_chat`) has no chats: an empty list.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (caller.athleteId && !(await hasPackChat(db, caller.athleteId))) {
      return NextResponse.json({ chats: [], unreadTotal: 0, left: [], streamError: null });
    }

    const [{ data: groups, error }, settings, vis] = await Promise.all([
      db.from('groups').select('id, name'),
      settingsForMember(db, caller.athleteId),
      callerVisibility(db, caller),
    ]);
    if (error) return NextResponse.json({ error: 'Internal error', code: 'internal' }, { status: 500 });

    const all = (groups || []) as Array<{ id: string; name: string | null }>;
    // Owner 15.12: every caller (staff and super users too) lists only the groups whose roster
    // holds them — the same rule as entering (mayEnter).
    const me = caller.athleteId;
    const unsure: string[] = [];
    const youth = me ? sharedYouthRead(db) : undefined;
    const rosters = new Map<string, string[] | null>(me ? await Promise.all(all.map(async (g) => {
      const roster = await groupChatMembers(db, g.id, { youth }).catch(() => undefined);
      if (rosterUnsure(roster, me)) unsure.push(g.id);
      return [g.id, roster?.ids ?? null] as [string, string[] | null];
    })) : []);
    const own = me && unsure.length ? await ownGroups(db, me, unsure) : { ids: [] as string[], complete: true };
    const visible = [...visibleGroupIds(caller, all.map((g) => g.id), rosters), ...own.ids]
      // App Review (01.12): a test-account caller only ever gets its demo group's chat, even if it
      // were moved into a real group or made a pack leader.
      .filter((id) => !vis.scope || vis.scope.groupIds.has(id));
    if (!own.complete && !visible.length) return NextResponse.json(internalErrorBody(), { status: 500 });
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
      muted: isMutedAt(settings.get(id), now), ...(own.ids.includes(id) ? { degraded: true as const } : {}),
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
        // The chats whose newest message is the caller's own: who else is in them, and who of those read it.
        const mineLast: Array<{ groupId: string; others: string[]; read: string[] }> = [];
        for (const ch of channels) {
          const gid = ch.id ? byChannel.get(ch.id) : undefined;
          const row = gid ? rows.get(gid) : undefined;
          if (!row) continue;
          const last = [...(ch.state.messages ?? [])].reverse().find((m) => m.type !== 'deleted' && !m.parent_id);
          let unread = 0;
          try { unread = ch.countUnread(); } catch { unread = 0; }
          const lastAt = last?.created_at ? new Date(last.created_at as string | Date).toISOString() : null;
          // A line about somebody ("X joined") is nobody's words.
          const said = last?.type === 'system' ? null : last?.user;
          if (said && said.id === caller.athleteId && lastAt) {
            const reads = Object.entries(ch.state.read ?? {}).filter(([uid]) => uid !== caller.athleteId);
            mineLast.push({
              groupId: row.groupId, others: reads.map(([uid]) => uid),
              read: reads.filter(([, r]) => r?.last_read && new Date(r.last_read).getTime() >= Date.parse(lastAt)).map(([uid]) => uid),
            });
          }
          rows.set(row.groupId, {
            ...row, lastText: last?.text ?? null, lastAuthorId: said?.id ?? null,
            lastAuthorName: (said?.name as string | undefined) ?? null, lastAt, unread,
          });
        }
        // Whoever turned read receipts off counts for nothing here: read by one who shows it = true, else null (not
        // known) when somebody in the chat doesn't show it, and false only when everybody does.
        const shown = await readersShownTo(db, caller.athleteId, mineLast.flatMap((m) => m.others));
        for (const m of mineLast) {
          const row = rows.get(m.groupId);
          if (row) row.lastReadByOthers = m.read.some((id) => shown.has(id)) ? true : m.others.every((id) => shown.has(id)) ? false : null;
        }
      } catch (err) {
        // Never the raw error: Stream's messages can carry member ids. The detail is in the log.
        streamError = 'chat service unavailable';
        console.error('GET /api/group-chat — Stream unavailable:', errorCode(err));
      }
    }

    // `mutedUntil`: when a timed mute ends; null for an endless mute and for an unmuted chat.
    const list = sortRows([...rows.values()]).map((r) => ({ ...r, mutedUntil: r.muted ? settings.get(r.groupId)?.mutedUntil ?? null : null }));
    // "View as": which chats they have and how many are unread, never what was written.
    const shown = caller.viewingAsBy ? list.map((r) => ({ ...r, lastText: null, lastAuthorId: null, lastAuthorName: null })) : list;
    return NextResponse.json({
      chats: shown,
      // The tab total leaves muted chats out (WhatsApp does the same); each row keeps its own count.
      unreadTotal: list.reduce((s, r) => s + (r.muted ? 0 : r.unread), 0),
      left: leftIds.map((id) => ({ groupId: id, name: name.get(id) || id })),
      streamError,
      ...(unsure.length ? { degraded: true } : {}),
    });
  } catch (err: unknown) {
    console.error('GET /api/group-chat error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/**
 * POST /api/group-chat {groupId} — open one group's chat: membership check, find-or-create the
 * channel, refresh its members. Returns what the client needs to read it with its Stream token
 * (POST /api/run-chat/token): `{groupId, name, channelId, cid, members, viewerId}`.
 * With `receipts: true` a small chat's answer also carries `receipts` (lib/chat-receipts.ts).
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const body = await request.json().catch(() => ({}));
    const groupId = String(body?.groupId || '').trim();
    if (!groupId) return NextResponse.json({ error: 'groupId required', code: 'bad_request' }, { status: 400 });
    const db = createServerClient();
    // Roster, closed-world scope (test/youth — the list already hid out-of-scope groups; opening one
    // by id is now refused too) and "left this chat" (Q-097).
    const access = await chatAccess(db, caller, groupId);
    if (access.denied) return NextResponse.json(denialBody(access.denied), { status: access.denied.status });
    const { roster, left } = access;
    const members = roster.ids;
    const room = members.filter((id) => !left.has(id));
    const stream = getStreamServerClient();
    const [{ data: g }, receipts] = await Promise.all([
      db.from('groups').select('name').eq('id', groupId).maybeSingle(),
      body?.receipts === true ? chatReceipts(db, room) : null,
      (async () => {
        // Keyed on the roster itself, not the group: a member added or removed inside the
        // memo window changes the key and forces a resync (#632: a late joiner saw "failed",
        // a removed member stayed in the channel). Marked only when the room is clean: a removal
        // that failed is tried again by the next open, once.
        const key = syncKey(groupId, [...room, ...(roster.stay ?? [])]); // a change in who may stay counts too
        if (!recentlySynced.fresh(groupId, key)) {
          const { clean, gone, waiting } = await ensureGroupChannel(stream, db, groupId, { ...roster, ids: room }, ROOM_OWNER);
          // Somebody on the roster is out of the club: the key would be the same when they are back, so it is not kept.
          if (clean && !gone?.length && !waiting?.length) recentlySynced.mark(groupId, key);
        }
      })(),
    ]);
    const id = groupChannelId(groupId);
    return NextResponse.json({
      groupId, name: g?.name || groupId, channelId: id, cid: `${CHANNEL_TYPE}:${id}`,
      members: room, viewerId: caller.athleteId ?? null, ...(receipts ? { receipts } : {}),
      // Item 142: what the staff write is in the chat at once, and its push waits for an approval.
      ...(caller.isStaff ? await messageApproval(false) : {}),
    });
  } catch (err: unknown) {
    console.error('POST /api/group-chat error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
