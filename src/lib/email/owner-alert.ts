import { SUPER_USER_EMAIL } from '@/lib/constants';
import { alertText, type AlertFacts } from '@/lib/sentry-alert/describe';
import { SENTRY_ALERT_WINDOW_MS } from '@/lib/sentry-alert/hook';
import { monitorLink } from '@/lib/sentry-alert/monitor-page';
import { sendEmail } from './send';
import { renderEmail } from './template';

const URGENCY: Record<string, string> = {
  P0: 'דחוף עכשיו: משהו מרכזי לא עובד, או שכמה אנשים נפגעים.',
  P1: 'לטפל היום: תקלה חדשה, או כניסה, הרשמה או חיבור שעון שנכשלים.',
  P2: 'אפשר לחכות: תקלה בלי פגיעה רחבה.',
  P3: 'לידיעה בלבד.',
};

/**
 * A Sentry alert by mail, to the owner and nobody else: the address is fixed here. Beside the push and never instead of
 * it, and on its own when the database does not answer. Resolves to whether it was accepted; never throws.
 */
export async function notifyOwnerAlert(p: { facts: AlertFacts; issue: { key: string; shortId: string }; at: Date }): Promise<boolean> {
  const { facts, issue, at } = p;
  const { title } = alertText(facts, issue.shortId, 'he');
  const area = facts.area === 'app' ? 'אפליקציה' : facts.area === 'server' ? 'שרת ואתר' : null;
  const time = at.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
  const slot = Math.floor(at.getTime() / SENTRY_ALERT_WINDOW_MS);
  try {
    const sent = await sendEmail({
      template: 'owner_alert',
      idempotencyKey: `owner-alert-${issue.key}-${facts.level ?? 'none'}-${slot}`,
      to: [SUPER_USER_EMAIL],
      subject: title,
      html: renderEmail({
        signoff: false,
        eyebrow: 'ניטור מדרגות',
        title,
        preheader: [area, facts.version && `גרסה ${facts.version}`, time].filter(Boolean).join(' · '),
        paragraphs: facts.level ? [URGENCY[facts.level]] : [],
        rows: [['איפה', area], ['גרסה', facts.version], ['שעה', time], ['מספר התקלה', issue.shortId]],
        cta: { label: 'לפתוח את התקלה', href: monitorLink(issue.key) },
      }),
    });
    return sent.ok;
  } catch {
    return false;
  }
}
