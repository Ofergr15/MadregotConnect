import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { GROUP_CHAT_CATEGORY, type KindCategoryOptions, type PushCategory } from '@/lib/notifications/prefs';

/**
 * S2: is group chat its own notification channel (`group_chat_notif_kind`, default off)?
 *
 * Club scope only: the answer decides which switch governs a push to every member of a room,
 * so it can't differ per recipient. A failed read is OFF — off is exactly the old behaviour, so
 * a flaky read can only ever cost the new channel, never a push.
 */
export const GROUP_CHAT_NOTIF_FEATURE = 'group_chat_notif_kind' as const;

/** The service-role client the feature reads take (lib/features/server.ts). */
type Db = NonNullable<Parameters<typeof readEnablementRows>[1]>;

export async function groupChatKindOn(db?: Db): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([GROUP_CHAT_NOTIF_FEATURE], db);
    if (failed) return false;
    return resolveClubScope(GROUP_CHAT_NOTIF_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

/** The options the prefs helpers take, from the club switch. */
export async function groupChatKindOptions(db?: Db): Promise<KindCategoryOptions> {
  return { groupChatKind: await groupChatKindOn(db) };
}

/** The switch a group-chat push goes out under: its own with the flag on, `teammates` (as always) off. */
export function groupChatPushCategory(on: boolean): PushCategory {
  return on ? GROUP_CHAT_CATEGORY : 'teammates';
}
