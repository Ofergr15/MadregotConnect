import type { NotifyAthleteOptions } from '@/lib/push';
import { holdMany } from '@/lib/notifications/group-ask';
import type { BulkAction } from './manage';

/**
 * Item 142, the members list: a write to several trainees while the switch is on. It is saved and their coaches hear at once, and what
 * the trainees would have been told waits for the owner's yes as one question, that says what was done and names nobody.
 */
const WHAT: Partial<Record<BulkAction, { kind: string; he: [string, string]; en: [string, string] }>> = {
  add: { kind: 'academy_joined', he: ['🎓 הצטרפות לאקדמיה', 'הצירוף כבר נשמר. ההודעה אומרת שהאקדמיה נפתחה באפליקציה, ולחיצה עליה פותחת אותה.'], en: ['🎓 Joining the academy', 'They are in the academy already. The message says that it is open in the app, and a tap opens it.'] },
  restore: { kind: 'academy_joined', he: ['🎓 חזרה לאקדמיה', 'החזרה כבר נשמרה. ההודעה אומרת שהאקדמיה נפתחה באפליקציה, ולחיצה עליה פותחת אותה.'], en: ['🎓 Back in the academy', 'They are in the academy already. The message says that it is open in the app, and a tap opens it.'] },
  coach: { kind: 'academy_coach_assigned', he: ['🎓 שינוי מאמנים באקדמיה', 'המאמנים כבר נשמרו. בהודעה כתוב מי מאמן מעכשיו.'], en: ['🎓 A change of coaches in the academy', 'The coaches are saved already. The message says who coaches them from now on.'] },
  band: { kind: 'academy_band_set', he: ['🎓 נקבעה רמה באקדמיה', 'הרמה כבר נשמרה. בהודעה כתוב מה הרמה, ושהקצבים והיעד עודכנו.'], en: ['🎓 A level was set in the academy', 'The level is saved already. The message says which level, and that the paces and the goal are updated.'] },
  remove: { kind: 'academy_removed', he: ['🎓 סיום באקדמיה', 'היציאה מהאקדמיה כבר נשמרה. בהודעה כתוב שהאקדמיה הסתיימה ושהחשבון במועדון נשאר.'], en: ['🎓 The academy ended', 'They are out of the academy already. The message says that it ended, and that their club account stays.'] },
};
WHAT.addCoach = WHAT.coach;

export function holdBulk(action: BulkAction, actorId: string | null, list: NotifyAthleteOptions[]): ReturnType<typeof holdMany> {
  const w = WHAT[action] ?? WHAT.coach!;
  return holdMany(list, { key: `academy-bulk:${action}:${actorId ?? ''}`, askAs: { kind: w.kind, copy: (l) => { const [title, body] = l === 'he' ? w.he : w.en; return { title, body }; } } });
}
