import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { computeMutedAthleteIds } from '@/lib/push';
import { groupChatMembers } from '@/lib/group-chat/server';
import { cleanText } from '@/lib/group-chat/logic';
import { chatExclusions } from '@/lib/group-chat/mutes';
import { chatPushCopy, loadGroupChatPushPlan } from '@/lib/group-chat/push-server';
import { groupChatKindOn, groupChatPushCategory } from '@/lib/group-chat/notif-kind';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

/**
 * POST /api/group-chat/push-preview {groupId, text} — staff dry run of a group chat message's
 * pushes (task 219). Runs the SAME planner as a real send (lib/group-chat/push-plan.ts) with the
 * caller as the author, and sends nothing, writes nothing, posts nothing to Stream.
 *
 * → { dryRun: true, recipients, mentions, skipped, prefsMuted, payloads: [{ kind, tag, url, he, en }] }
 *
 * Counts only, never ids: who muted a chat, who blocked whom and whose prefs are off are each
 * member's own business. `skipped` = muted + blocked-the-author, one number so neither can be
 * told apart; `prefsMuted` = planned pushes the recipient's own setting will drop: `teammates`,
 * or the chat's own `group_chat` switch while group_chat_notif_kind is on, exactly as in a real send.
 * `payloads` = one sample per kind. A mention's own banner tag ends in the recipient's id, so the
 * sample shows it as `…-mention-<recipient>` — no id leaks.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ error: 'no athlete identity', code: 'forbidden' }, { status: 403 });
    const body = await request.json().catch(() => ({}));
    const groupId = String(body?.groupId || '').trim();
    if (!groupId) return NextResponse.json({ error: 'groupId required', code: 'bad_request' }, { status: 400 });
    const text = cleanText(body?.text);
    if (!text) return NextResponse.json({ error: 'text empty or too long', code: 'bad_request' }, { status: 400 });

    const db = createServerClient();
    const roster = await groupChatMembers(db, groupId);
    if (!roster) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    const all = roster.ids;
    const { left, muted } = await chatExclusions(db, groupId, all);
    const members = all.filter((id) => !left.has(id));
    const category = groupChatPushCategory(await groupChatKindOn(db));
    const plan = await loadGroupChatPushPlan(db, { groupId, authorId: caller.athleteId, members, text, muted, category });

    const ids = plan.send.map((e) => e.athleteId);
    const [{ data: author }, { data: group }, { data: prefs }] = await Promise.all([
      db.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle(),
      db.from('groups').select('name').eq('id', groupId).maybeSingle(),
      ids.length ? db.from('athletes').select('id, role, notification_prefs').in('id', ids) : Promise.resolve({ data: [] }),
    ]);
    const prefsOff = computeMutedAthleteIds((prefs || []) as Parameters<typeof computeMutedAthleteIds>[0], category);
    const ctx = { authorName: (author as { name?: string } | null)?.name ?? null, groupName: (group as { name?: string } | null)?.name || '', preview: plan.preview };

    const payloads = (['group_chat_message', 'group_chat_mention'] as const).flatMap((kind) => {
      const e = plan.send.find((x) => x.kind === kind);
      if (!e) return [];
      return [{ kind, url: e.url, category: e.category, tag: e.kind === 'group_chat_mention' ? e.tag.replace(/-mention-.+$/, '-mention-<recipient>') : e.tag, he: chatPushCopy(e, 'he', ctx), en: chatPushCopy(e, 'en', ctx) }];
    });
    return NextResponse.json({
      dryRun: true,
      recipients: plan.send.length,
      mentions: plan.send.filter((e) => e.kind === 'group_chat_mention').length,
      skipped: plan.skipped.length,
      prefsMuted: ids.filter((id) => prefsOff.has(id)).length,
      payloads,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    console.error('POST /api/group-chat/push-preview error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
