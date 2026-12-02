import { persistNotifications, sendPushDetailed, sendPushLocalized } from '@/lib/push';

/**
 * The pre-d0112 direct push transport, for the flag-OFF branch of `notif_unified_senders` ONLY
 * (lib/notifications/unified-flag.ts). Each former direct sender keeps its old call, word for word, behind
 * `legacyPush.*` so the switch can put it back exactly; the flag-ON branch is sendNotification.
 *
 * notificationSendersGuard.test.ts pins who may import this: only files that also call sendNotification
 * under the flag. When the flag is retired, this file and every `legacyPush.` call go with it.
 */
export const legacyPush = {
  // Arrows, not the bare references: resolved at call time, so a test's spy on lib/push sees these calls too.
  localized: (...a: Parameters<typeof sendPushLocalized>) => sendPushLocalized(...a),
  detailed: (...a: Parameters<typeof sendPushDetailed>) => sendPushDetailed(...a),
  persist: (...a: Parameters<typeof persistNotifications>) => persistNotifications(...a),
};
