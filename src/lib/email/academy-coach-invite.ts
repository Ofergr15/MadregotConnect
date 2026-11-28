import { renderEmail } from './template';
import type { BuiltEmail } from './index';

/**
 * A coach's personal invite to the academy (task 227). Built only — this round the
 * route shows it as a DRY RUN and never sends it.
 */
export function academyCoachInviteEmail(p: { name?: string | null; coachName?: string | null; url: string; note?: string | null; ttlDays: number }): BuiltEmail {
  const who = (p.name || '').trim().split(/\s+/)[0] || '';
  const coach = (p.coachName || '').trim();
  const note = (p.note || '').trim();
  return {
    subject: coach ? `🎓 ${coach} מזמין/ה אותך לאקדמיה של מדרגות` : '🎓 הזמנה לאקדמיה של מדרגות',
    html: renderEmail({
      eyebrow: 'האקדמיה של מדרגות',
      title: who ? `${who}, יש לך הזמנה` : 'יש לך הזמנה',
      preheader: coach ? `${coach} רוצה לאמן אותך באקדמיה.` : 'הוזמנת להצטרף לאקדמיה.',
      paragraphs: [
        ...(note ? [`${coach ? `${coach}: ` : ''}${note}`] : []),
        `${coach || 'מאמן/ת מהאקדמיה'} הזמין/ה אותך להצטרף לאקדמיה של מדרגות. נכנסים עם הקישור, מתחברים, וזהו — מנהל/ת האקדמיה יאשר/תאשר את השיבוץ.`,
      ],
      cta: { label: 'להצטרפות →', href: p.url },
      notes: [`הקישור אישי, לכתובת הזו בלבד, ובתוקף ל-${p.ttlDays} יום.`],
    }),
  };
}
