import { onePersonGoes, sendApprovalOn } from '@/lib/notifications/send-approval';

/**
 * Item 142 on the coaches' screens (switch `send_approval_gate`): a week goes out at its hour, and the message about it only after an
 * approval. 'needed' = say so. 'unread' = the switch was not read: promise no message. Not there = the switch is off, or this
 * message needs no approval: the words as before.
 */
export type MessageApproval = 'needed' | 'unread';

/** `ownWeek`: only trainees' own weeks. Never throws. */
export async function messageApproval(ownWeek: boolean): Promise<{ messageApproval?: MessageApproval }> {
  if (ownWeek && onePersonGoes('own_week')) return {};
  try { return (await sendApprovalOn()) ? { messageApproval: 'needed' } : {}; } catch { return { messageApproval: 'unread' }; }
}
