import type { createServerClient } from '@/lib/supabase/server';
import { TECH_EMAIL, notifyTechProblemReport } from '@/lib/email';
import { errorCode } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { isAddressOf } from '@/lib/feedback/content-report';

const KIND_HE: Record<string, string> = { group_chat_message: 'הודעה בצ׳אט הדבוקה', meetup_message: 'הודעה בתיאום ריצה משותפת', workout_share: 'אימון ששותף' };

/**
 * A chat report that went to the staff's list also reaches the technical mailbox, as it did through the feedback queue: a phone without the
 * screen for that list shows it nowhere. Until `chat_reports_mail_ends`. Names nobody and carries no words of the message (a mail cannot be
 * erased with an account); the person it is about does not get it. The staff's push is not repeated. Never throws: the report is saved by now.
 */
export async function mailChatReport(db: ReturnType<typeof createServerClient>, r: { type: string; reason: string; note: string | null; authorId: string | null; /** No staff member could be told: also after `chat_reports_mail_ends`. */ always?: boolean }): Promise<void> {
  try {
    if (!r.always && await clubSwitchOn('chat_reports_mail_ends', db)) return;
    if (r.authorId && (await isAddressOf(db, r.authorId, TECH_EMAIL))) return;
    await notifyTechProblemReport({
      ticketNo: null, athleteName: null, category: 'general',
      message: [`${KIND_HE[r.type] ?? 'תוכן'}. סיבה: ${r.reason}.`, ...(r.note ? [`הערה: ${r.note}`] : []), 'הדיווח עצמו נמצא באפליקציה: ניהול › כל הדיווחים › תוכן שדווח. אם הוא לא מופיע שם, צריך לעדכן את האפליקציה.'].join('\n'),
    });
  } catch (err) { console.error('[moderation/report] mail to the technical mailbox failed:', errorCode(err)); }
}
