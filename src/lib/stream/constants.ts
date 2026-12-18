/** Shared Stream Chat constants — safe to import from client components. */

export const CHANNEL_TYPE = 'messaging' as const;
export const AI_USER_ID = 'aicoach';
/**
 * The AI bot's name as stored on its Stream user (`ensureAiUser`). It is data,
 * not UI copy: RunChatAvatar matches on it to recognise the bot, so it must not
 * be translated per viewer locale.
 */
export const AI_USER_NAME = 'מאמן AI';

export function channelId(activityId: string) {
  return `run-${activityId}`;
}
