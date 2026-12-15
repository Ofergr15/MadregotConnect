import { describe, expect, it } from 'vitest';
import { buildApnsPayload } from '@/lib/apns';
import { planGroupChatPush } from '@/lib/group-chat/push-plan';
import { groupChatTag, groupChatUrl } from '@/lib/group-chat/logic';
import { academyThreadUrl } from '@/lib/academy/deep-links';

/**
 * Contract: a chat push's APNs body carries what the iOS app needs to open THAT thread
 * (native-private o-b48). The app routes on the PWA path in `url` only. There is no separate
 * group-id key, and `kind` only stands in when the url names no specific screen.
 *
 * | APNs key           | server source                                   | iOS reader (o-b48, ios/Madregot/Features/NotificationArea/)            |
 * |--------------------|-------------------------------------------------|------------------------------------------------------------------------|
 * | url (top level)    | buildApnsPayload ← notifyAthlete url            | PushTap.swift:38-47 url(from:), top level first, then data.url         |
 * | url = /chat/<gid>  | groupChatUrl(groupId), gid = groups.id (uuid)   | NotificationRoute.swift:83-87 → .groupChat(gid): [A-Za-z0-9_-], ≤ 64   |
 * |                    |                                                 | PushTap.swift:52-55 urlNamesAScreen: the url wins over the kind        |
 * |                    |                                                 | NotificationRoute.swift:192 gated: off native_pack_chat → .inbox       |
 * |                    |                                                 | WeekView.swift:84 GroupChatRouteScreen(groupId: gid)                   |
 * | kind               | group_chat_message / group_chat_mention         | PushTap.swift:64-67 kind(from:) (analytics; path(forKind:) has no      |
 * |                    |                                                 | chat entry, NotificationRoute.swift:102)                               |
 * | aps.thread-id      | groupChatTag(groupId) = group-chat-<gid>        | iOS banner grouping only (not read by the router)                      |
 * | url = /dashboard/academy?… | academyThreadUrl (academy_message/_feedback) | NativeTarget.swift:70 at("/dashboard/academy") → .screen(.academy)  |
 * | url = /dashboard/run-chat/<activityId> | no server push sends this today | NativeTarget.swift:53 → .screen(.runChat(id))                      |
 *
 * `iosRoute` below mirrors exactly those Swift lines, so a server change that breaks the tap
 * fails here before it reaches a phone.
 */

type IosRoute =
  | { route: 'groupChat'; id: string }
  | { route: 'runChat'; id: string }
  | { route: 'academy' }
  | { route: 'other'; path: string };

/** PushTap.url(from:), PushTap.swift:38-47. */
function iosUrl(userInfo: Record<string, unknown>): string | null {
  const data = userInfo.data as Record<string, unknown> | undefined;
  if (typeof userInfo.url === 'string' && userInfo.url) return userInfo.url;
  if (typeof data?.url === 'string' && data.url) return data.url;
  return null;
}

/** NotificationRoute.from: the /chat/ branch (:83-87) and NativeTarget's run-chat (:53) and academy (:70) lines. */
function iosRoute(raw: string): IosRoute {
  const path = raw.trim();
  if (!path.startsWith('/') || path.startsWith('//')) return { route: 'other', path };
  const p = path.split('?')[0].split('#')[0];
  const idAfter = (prefix: string, ascii: boolean) => {
    if (!p.startsWith(prefix)) return null;
    let id = p.slice(prefix.length);
    if (id.endsWith('/')) id = id.slice(0, -1);
    const ok = id.length > 0 && id.length <= 64 && /^[\p{L}\p{N}_-]+$/u.test(id) && (!ascii || /^[A-Za-z0-9_-]+$/.test(id));
    return ok ? id : null;
  };
  const chat = idAfter('/chat/', false);
  if (chat) return { route: 'groupChat', id: chat };
  const run = idAfter('/dashboard/run-chat/', true);
  if (run) return { route: 'runChat', id: run };
  if (p === '/dashboard/academy' || p === '/dashboard/academy/') return { route: 'academy' };
  return { route: 'other', path };
}

const GROUP = '3f2b8c1e-9a4d-4e6f-b2a1-7c5d0e9f8a61';   // groups.id is a uuid (supabase/schema.sql)
const AUTHOR = 'a0000000-0000-4000-8000-000000000001';
const A = 'a0000000-0000-4000-8000-000000000002';
const B = 'a0000000-0000-4000-8000-000000000003';
const extra = { nid: 'n1', badge: 1, athleteId: A };

describe('group-chat push → iOS NotificationRoute (o-b48 NotificationRoute.swift:83-87, :192)', () => {
  const plan = planGroupChatPush({
    groupId: GROUP, authorId: AUTHOR, members: [AUTHOR, A, B], text: `@[Bea](${B}) מגיעים?`,
    muted: new Set(), blockedAuthor: new Set(),
  });

  it('a plain message: top-level url /chat/<groupId>, kind group_chat_message, thread-id on the group tag', () => {
    const e = plan.send.find((x) => x.athleteId === A)!;
    const body = buildApnsPayload({ title: 't', body: 'b', url: e.url, tag: e.tag, kind: e.kind, category: e.category }, extra);
    expect(body.url).toBe(`/chat/${GROUP}`);
    expect(body.kind).toBe('group_chat_message');
    expect((body.aps as Record<string, unknown>)['thread-id']).toBe(`group-chat-${GROUP}`);
    expect(iosRoute(iosUrl(body)!)).toEqual({ route: 'groupChat', id: GROUP });
  });

  it('an @mention: the same url (the same thread opens), kind group_chat_mention', () => {
    const e = plan.send.find((x) => x.athleteId === B)!;
    const body = buildApnsPayload({ title: 't', body: 'b', url: e.url, tag: e.tag, kind: e.kind, category: e.category }, extra);
    expect(body.kind).toBe('group_chat_mention');
    expect(iosRoute(iosUrl(body)!)).toEqual({ route: 'groupChat', id: GROUP });
  });

  it('a photo message (POST /api/group-chat/photos) builds the same url and tag', () => {
    expect(groupChatUrl(GROUP)).toBe(`/chat/${GROUP}`);
    expect(groupChatTag(GROUP)).toBe(`group-chat-${GROUP}`);
    const body = buildApnsPayload({ title: 't', body: 'b', url: groupChatUrl(GROUP), tag: groupChatTag(GROUP), kind: 'group_chat_message' }, extra);
    expect(iosRoute(iosUrl(body)!)).toEqual({ route: 'groupChat', id: GROUP });
  });

  it('the id is the bare groups.id: no Stream "messaging:" cid, within iOS\'s 64-char safe set', () => {
    const id = groupChatUrl(GROUP).slice('/chat/'.length);
    expect(id).not.toContain(':');
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it('the web-push shape (url under data) routes the same way', () => {
    expect(iosRoute(iosUrl({ data: { url: groupChatUrl(GROUP), kind: 'group_chat_message' } })!)).toEqual({ route: 'groupChat', id: GROUP });
  });
});

describe('academy-chat push → iOS (NativeTarget.swift:70)', () => {
  it('trainee and staff thread urls stay on /dashboard/academy (the trainee academy home opens natively)', () => {
    for (const url of [
      academyThreadUrl({ recipientIsStaff: false, traineeId: A }),
      academyThreadUrl({ recipientIsStaff: true, traineeId: A }),
    ]) {
      const body = buildApnsPayload({ title: 't', body: 'b', url, kind: 'academy_message' }, extra);
      expect(iosRoute(iosUrl(body)!)).toEqual({ route: 'academy' });
    }
    expect(academyThreadUrl({ recipientIsStaff: true, traineeId: A })).toBe(`/dashboard/academy?tab=threads&thread=${A}`);
    expect(academyThreadUrl({ recipientIsStaff: false, traineeId: A })).toBe('/dashboard/academy?thread=mine');
  });
});

describe('run-chat path → iOS (NativeTarget.swift:53)', () => {
  it('/dashboard/run-chat/<activityId> opens that run chat (no server push sends it today; pinned for when one does)', () => {
    expect(iosRoute('/dashboard/run-chat/123456789')).toEqual({ route: 'runChat', id: '123456789' });
  });
});
