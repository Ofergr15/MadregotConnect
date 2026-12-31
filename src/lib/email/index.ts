import { APP_URL } from '@/lib/constants';
import { SETUP_GATE_FOR_ALL } from '@/lib/setup/flag';
import { joinLinkV2 } from '@/lib/install/flag';
import { openInAppHref } from '@/lib/open-in-app';
import { renderEmail, renderSetupProgress, renderJourney, renderSteps, renderScanOnPhone, renderSecondWay, renderTip, renderNextUp, renderBig, renderCall, esc, FONT, type SetupProgressRow } from './template';
import { gapNames } from '@/lib/notifications/copy';
import { memberPackName, resolveGroup } from '@/lib/utils';
import { sendEmail, type SendResult } from './send';
import { dayKey } from './day-key';
import { signupMailRecipients } from '@/lib/notifications/signup-mail';
import { newApplicantSubject, renderAcademyNewApplicant, trackName, whatsappNumber } from './academy-new-applicant';
import { clock } from '@/lib/join/pace';
import { cleanIntake, DISTANCE_HE, HEARD_LABEL } from '@/lib/join/intake';

/**
 * Every email this app sends, one function each.
 *
 * The import path is unchanged (`@/lib/email`) so no caller moved, but the contract
 * did, and it is the point of the whole exercise:
 *
 *   **Every function returns a `SendResult`. None of them throws, and none of them
 *   returns `void`.**
 *
 * They used to return `undefined` and swallow both "no API key" and Resend's
 * `{ error }` refusals, which is how an approval came to report a delivered link to
 * somebody who never got one. A caller can now only be wrong on purpose.
 *
 * Layout, colours and escaping live in ./template. Sending, logging and the honest
 * result live in ./send. This file is only *what each mail says* — which is where it
 * should be possible to make a change without thinking about infrastructure.
 */

export { isEmailConfigured, diagnoseEmail, readEmailConfig, SANDBOX_FROM_ADDRESS } from './config';
export type { EmailConfig, EmailHealth, EmailHealthLevel } from './config';
export { sendEmail } from './send';
export type { SendResult, SendStatus, OutboundEmail } from './send';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'madregot.club@gmail.com';

/** The first word of a roster name, or '' — the mails greet by first name. */
const firstName = (name?: string | null) => (name || '').trim().split(/\s+/)[0] || '';

/** "שובצתם לדבוקה 2." for a numbered pack, the club's own name after a colon for another, '' for none. */
function placedLine(name?: string | null): string {
  const pack = memberPackName(name);
  if (!pack) return '';
  return resolveGroup(name).index >= 0 ? `שובצתם ל${pack}.` : `שובצתם לדבוקה: ${pack}.`;
}

/** "ההצטרפות אושרה: אתם בדבוקה 2", or without the pack when there is none. */
const approvedSubject = (name?: string | null): string =>
  `ההצטרפות אושרה${memberPackName(name) && resolveGroup(name).index >= 0 ? `: אתם ב${memberPackName(name)}` : ''}`;

/** An address a person can be written to; a Strava sign-in's stand-in address is not one. */
const shownEmail = (email?: string | null) => {
  const e = (email || '').trim();
  return e && !e.toLowerCase().endsWith('.local') ? e : null;
};

/**
 * A group as the staff mails name it: "דבוקה 2" for a numbered pack (the app's word
 * since the feed redesign), the club's own name for anything else, "—" for none.
 */
function staffPackLabel(name?: string | null): string {
  const g = resolveGroup(name);
  if (g.index >= 0) return `דבוקה ${g.index + 1}`;
  return (name || '').trim() || '—';
}

// ── Legacy Google/Garmin onboarding ──────────────────────────────────────────────

export async function notifyAdminNewUser(user: {
  name: string;
  email: string;
  onboardingStatus: string;
  hasGarmin?: boolean;
}): Promise<SendResult> {
  const watch = user.onboardingStatus === 'garmin_authed' || user.hasGarmin ? 'Garmin מחובר' : 'עוד לא חובר';

  return sendEmail({
    template: 'admin_new_user',
    to: ADMIN_EMAIL,
    subject: `בקשת הרשמה חדשה: ${user.name}`,
    html: renderEmail({
      eyebrow: 'MADREGOT CLUB',
      title: user.name,
      lead: 'מחכה לאישור',
      ctaOnTop: true,
      preheader: `${user.name} מחכה לאישור.`,
      rows: [['שם', user.name], ['מייל', shownEmail(user.email) || 'אין, כניסה עם Strava'], ['שעון', watch]],
      // The entry queue, the one place anybody is let in now (it was Settings).
      cta: { label: 'לבדיקה ולאישור', href: openInAppHref(APP_URL, '/dashboard/entry-queue?at=mine') },
    }),
  });
}

/**
 * The way in through the iPhone app, for whom there is a download link (lib/onboarding/app-link): the
 * download is the mail's one button, then the QR, the steps, and the browser for whoever has no iPhone.
 */
function iphoneWayIn(appLink: string, web: string, qr: string) {
  const testFlight = appLink.includes('testflight.apple.com');
  return {
    ctaOnTop: true,
    cta: { label: 'הורדת האפליקציה', href: appLink },
    bodyHtml: renderSteps([
      { title: 'פותחים את הקישור באייפון' },
      ...(testFlight ? [{ title: 'מורידים את TestFlight' }] : []),
      { title: 'מתקינים את מדרגות' },
      { title: 'נכנסים לחשבון' },
    ]) + renderScanOnPhone(qr) + renderSecondWay('אין אייפון? נכנסים מהדפדפן.', { label: 'כניסה מהדפדפן', href: web }),
  };
}
const WEEK_PLAN_NOTE = 'התוכנית השבועית מופיעה באפליקציה ברגע שהמאמן מפרסם אותה.';

export async function notifyUserApproved(user: {
  name: string;
  email: string;
  groupName?: string | null;
  /** How they get in once installed: a Strava sign-in logs in with Strava again, not a code. */
  via?: 'strava' | 'code';
  /** Where the iPhone app is downloaded from, only for whom approvedAppLink (lib/onboarding/app-link) gives it. */
  appLink?: string;
}): Promise<SendResult> {
  // The approval mail for someone who is already signed in (a Strava member on the
  // waiting screen, the address they left there): /api/admin/approve and
  // /api/admin/registrations/approve. A /register applicant gets
  // notifyRegistrationApproved instead — one approval mail per member. Since
  // 2026-10-19 it is the same mail as that one (tracker, three install steps, QR,
  // Safari tip) without the personal link: they have an account already, so the
  // button opens the app and step 3 says how they log in.
  const first = firstName(user.name);
  const placed = placedLine(user.groupName);
  const strava = user.via === 'strava';
  return sendEmail({
    template: 'user_approved',
    to: user.email,
    subject: approvedSubject(user.groupName),
    html: renderEmail({
      eyebrow: 'MADREGOT CLUB',
      title: first ? `ברוכים הבאים, ${first}` : 'ברוכים הבאים',
      lead: placed || 'ההצטרפות אושרה.',
      preheader: 'נשאר להתקין את האפליקציה ולהיכנס.',
      ...(user.appLink ? iphoneWayIn(user.appLink, `${APP_URL}/`, `${APP_URL}/api/public/qr?home=1`) : {
        bodyHtml: renderJourney(2) + renderSteps([
          { title: 'פותחים את הכפתור בטלפון', sub: 'לא במחשב' },
          { title: 'מוסיפים למסך הבית', sub: 'המסך יראה לכם בדיוק איך' },
          strava ? { title: 'נכנסים עם Strava', sub: 'כמו בפעם הקודמת' } : { title: 'פותחים מהאייקון ונכנסים', sub: 'קוד קצר במייל' },
        ]),
        cta: { label: 'לפתיחת מדרגות', href: `${APP_URL}/` },
        afterCtaHtml: renderScanOnPhone(`${APP_URL}/api/public/qr?home=1`)
          + renderTip('באייפון ההתקנה עובדת רק דרך <b>Safari</b>. אם המייל נפתח בתוך Gmail, המסך הראשון יסביר איך לעבור.'),
      }),
      notes: [WEEK_PLAN_NOTE, 'משהו לא עובד? פשוט תשיבו למייל הזה, ונעזור.'],
    }),
    replyTo: ADMIN_EMAIL,
  });
}

export async function notifyAdminUserApproved(
  admin: { email: string },
  user: { name: string; email: string },
  /** Whether the approval mail to them really went. Left out = nothing is said about it. */
  mailed?: boolean,
): Promise<SendResult> {
  const address = shownEmail(user.email);
  const next = mailed === undefined ? '' : mailed ? 'נשלח מייל עם הצעד הבא.' : 'לא נשלח מייל, אז כדאי לעדכן בוואטסאפ.';
  return sendEmail({
    template: 'admin_user_approved',
    to: admin.email,
    subject: `אושר: ${user.name}`,
    html: renderEmail({
      eyebrow: 'אושר',
      title: `${user.name} · ההצטרפות אושרה`,
      preheader: next || 'ההצטרפות אושרה.',
      paragraphs: [`ההרשמה של ${user.name}${address ? ` (${address})` : ''} אושרה.${next ? ` ${next}` : ''}`],
    }),
  });
}

// ── Public /register form (migration 083, signup_requests) ───────────────────────
//
// Two mails, one each side of the approval:
//   notifyAdminNewSignupRequest  → the approvers, "someone registered"
//   notifyRegistrationApproved   → the applicant, WITH the link to finish
//
// The second is the whole point of the feature, and it is why this is not
// notifyUserApproved: that one links to /dashboard, which a person who has only ever
// given an email address cannot use. They have no name and no watch connected, so
// what they need is /join/{token} — the flow that asks for both.

/** The routing screen says that nobody hears of a new request (only with `signup_mail_follows_routing` on). */
const ROUTED_TO_NOBODY: SendResult = { ok: false, status: 'skipped', code: 'routed-to-nobody', reason: 'בהגדרות ההתראות לא נבחר מי מקבל בקשות הרשמה.', logId: null };

/**
 * The escalated "still waiting" mail to every approver (pending-reminder, evening):
 * only once somebody has waited past two days, and the push alone did not do it.
 * `day` (Israel date) is the key: Resend delivers one digest a day, even when two ticks run at once.
 */
export async function notifyAdminPendingDigest(p: { names: Array<string | null>; count: number; oldestDays: number; day: string }): Promise<SendResult> {
  const waited = p.count > 1 ? `ההמתנה הארוכה ביותר: ${p.oldestDays} ימים.` : `ההמתנה: ${p.oldestDays} ימים.`;
  const named = p.names.map((n) => (n || '').trim()).filter(Boolean);
  const to = await signupMailRecipients();
  if (!to.length) return ROUTED_TO_NOBODY;
  return sendEmail({
    template: 'admin_pending_digest',
    idempotencyKey: dayKey('pending-digest', p.day),
    to,
    subject: p.count > 1 ? `${p.count} מחכים לאישור, הכי הרבה ${p.oldestDays} ימים` : `בקשה אחת מחכה לאישור ${p.oldestDays} ימים`,
    html: renderEmail({
      eyebrow: 'מחכים לאישור',
      title: p.count > 1 ? `${p.count} אנשים מחכים להיכנס` : 'בקשה אחת מחכה לאישור',
      preheader: `${waited} אחרי ימים של המתנה אנשים לא חוזרים.`,
      paragraphs: [
        `${waited} כשמאשרים תוך שעות אנשים נשארים במועדון, ואחרי ימים של המתנה הם לא חוזרים.`,
        ...named.slice(0, 8).map((n) => `• ${n}`),
      ],
      cta: { label: 'לאישור', href: openInAppHref(APP_URL, '/dashboard/onboarding-funnel?stage=approved') },
    }),
  });
}

export async function notifyAdminNewSignupRequest(req: {
  email: string;
  /**
   * The best name the system knows, already resolved by signupAlertName() — null
   * when it knows none. A Strava sign-in USUALLY gives a display name and always
   * gives a SYNTHETIC address (strava_1234@strava.madregot.local), so for that
   * person the name is the only identifying thing in the mail, which is why it
   * leads the subject line: "New registration waiting: strava_1234@…" identifies
   * nobody.
   */
  name?: string | null;
  groupName?: string | null;
  /** The request this alert is about, so email_log ties it to the lead (not only by address). */
  signupRequestId?: string | null;
  /** What the form asked, when it did: the phone, and the answers (signup_requests.intake). */
  phone?: string | null;
  intake?: unknown;
}): Promise<SendResult> {
  // The synthetic address must never stand in for the person, in either place it
  // used to: the subject line fell back to it, and the Email row printed it as if
  // an approver could reply to it. It is not an address — nothing delivers there
  // and nobody has ever seen it. Say plainly that there isn't one instead.
  const address = req.email.toLowerCase().trim().endsWith('.local') ? null : req.email;
  const who = (req.name || '').trim() || address || 'כניסה עם Strava, בלי שם';
  const phone = (req.phone || '').trim();
  const asked = cleanIntake(req.intake);
  const heard = asked?.heardFrom ? (asked.heardFrom === 'other' && asked.heardWho) || HEARD_LABEL[asked.heardFrom] : null;
  const to = await signupMailRecipients();
  if (!to.length) return ROUTED_TO_NOBODY;
  return sendEmail({
    template: 'admin_new_signup_request',
    signupRequestId: req.signupRequestId ?? null,
    // The approver list, not just ADMIN_EMAIL: whoever is nearest their phone should
    // be able to let a new runner in. Who that is: lib/notifications/signup-mail.
    to,
    subject: `בקשת הרשמה חדשה: ${who}`,
    html: renderEmail({
      eyebrow: 'MADREGOT CLUB',
      title: who,
      lead: 'מחכה לאישור',
      preheader: `${who} מחכה לאישור כדי להיכנס למועדון.`,
      bandHtml: phone ? renderCall(phone, whatsappNumber(phone)) : '',
      beforeRowsHtml: asked?.bestDistance && asked.bestSeconds ? renderBig('תוצאה', clock(asked.bestSeconds), DISTANCE_HE[asked.bestDistance]) : '',
      rows: [
        ['דבוקה מבוקשת', staffPackLabel(req.groupName)],
        ...(asked?.noRace ? ([['תוצאה', 'עוד בלי מרוץ']] as Array<[string, string]>) : []),
        ...(heard ? ([['איך הגיעו אלינו', heard]] as Array<[string, string]>) : []),
        ...(req.phone === undefined ? [] : ([['טלפון', phone || 'לא נמסר']] as Array<[string, string]>)),
        ['אימייל', address || 'אין, כניסה עם Strava'],
      ],
      // The entry queue, the only place anybody is let in.
      ctaOnTop: !phone,
      cta: { label: 'פתיחת הבקשה באפליקציה', href: openInAppHref(APP_URL, '/dashboard/entry-queue?at=mine') },
    }),
  });
}

/**
 * The 48-hour reminder for an approved applicant who has not come in (onboarding
 * v2, lib/onboarding/join-reminder): back to their own link, which opens the
 * install guide, with the same QR and Safari tip as the approval mail.
 */
export async function notifyJoinReminder(user: { email: string; token: string; groupName?: string | null; athleteId?: string | null }): Promise<SendResult> {
  const link = joinLinkV2(APP_URL, user.token, true);
  return sendEmail({
    template: 'join_reminder',
    to: user.email,
    subject: 'האפליקציה של מדרגות עוד מחכה לכם',
    replyTo: ADMIN_EMAIL,
    athleteId: user.athleteId ?? null,
    html: renderEmail({
      eyebrow: 'תזכורת קטנה',
      title: 'עוד צעד אחד, ואתם בפנים',
      preheader: 'הכניסה לוקחת שלוש דקות, ואנחנו כאן אם משהו לא עובד.',
      paragraphs: [`ראינו שעוד לא נכנסתם${user.groupName ? ` (${memberPackName(user.groupName)})` : ''}. זה לוקח שלוש דקות: נכנסים, ואז מוסיפים את האפליקציה למסך הבית. המסך יראה בדיוק איך.`],
      bodyHtml: renderJourney(2, 'signInFirst'),
      cta: { label: 'להתחלה', href: link },
      afterCtaHtml: renderScanOnPhone(`${APP_URL}/api/public/qr?t=${encodeURIComponent(user.token)}`)
        + renderTip('באייפון ההתקנה עובדת רק דרך <b>Safari</b>.'),
      notes: ['משהו לא עובד? פשוט תשיבו למייל הזה עם מספר טלפון, ונעזור.'],
    }),
  });
}

/**
 * "Continue on the phone" (the /join screen on a computer, ContinueOnPhone): the
 * same personal link, to open on the phone, where the install guide takes over.
 */
export async function notifyPhoneLink(user: { email: string; token: string; name?: string | null; athleteId?: string | null }): Promise<SendResult> {
  const link = joinLinkV2(APP_URL, user.token, true);
  const first = firstName(user.name);
  return sendEmail({
    template: 'phone_link',
    to: user.email,
    subject: 'הקישור למדרגות, לפתיחה בטלפון',
    replyTo: ADMIN_EMAIL,
    athleteId: user.athleteId ?? null,
    html: renderEmail({
      eyebrow: first ? `${first}, זה הקישור שביקשתם` : 'הקישור שביקשתם',
      title: 'פותחים את המייל הזה בטלפון',
      preheader: 'לחיצה אחת בטלפון, והמסך ידריך אתכם בהתקנה.',
      paragraphs: ['בטלפון מגיעות ההתראות מהמאמן, התזכורות לפני אימון, והריצות נכנסות לבד מהשעון.'],
      cta: { label: 'לפתיחה בטלפון', href: link },
      afterCtaHtml: renderTip('באייפון ההתקנה עובדת רק דרך <b>Safari</b>.'),
      notes: ['משהו לא עובד? פשוט תשיבו למייל הזה, ונעזור.'],
    }),
  });
}

/**
 * The code mail, for sign-in (lib/auth/email-code) and for joining (lib/join-flow). Mail apps look for a code
 * themselves and publish no format for it, so it is written the plainest way: "הקוד שלך הוא 123456" in the
 * subject, the preheader, the first line and the text part. The code is one run of digits, never split, spaced
 * or linked, and no other number stands near it (the ten minutes are a word).
 */
export async function notifyLoginCode(user: {
  email: string; code: string; name?: string | null; athleteId?: string | null;
  /** Nobody the club knows (lib/join-flow): the log keeps that a mail went out, not to whom. */
  unknownAddress?: boolean;
  /** Not a sign-in: the code saves this address on a member's account (lib/account/set-email). Says nothing about who asked. */
  toSave?: boolean;
  /** Not a sign-in: the code confirms a change in how the member signs in (a password, another account). */
  toConfirm?: 'password' | 'connect';
}): Promise<SendResult> {
  const first = firstName(user.name);
  const line = `הקוד שלך הוא ${user.code}`;
  const how = user.toConfirm ? `מקלידים את הקוד באפליקציה כדי ${user.toConfirm === 'password' ? 'לבחור סיסמה חדשה' : 'לחבר עוד דרך כניסה לחשבון'}. הוא בתוקף לעשר דקות.`
    : user.toSave ? 'מקלידים את הקוד באפליקציה כדי לשמור את הכתובת הזאת בחשבון. הוא בתוקף לעשר דקות.' : 'מקלידים את הקוד באפליקציה. הוא בתוקף לעשר דקות.';
  const notYou = user.toSave || user.toConfirm ? 'לא ביקשתם קוד? אפשר להתעלם מהמייל. לא מעבירים את הקוד לאף אחד.' : 'לא ביקשתם קוד? אפשר להתעלם מהמייל, אף אחד לא נכנס בלעדיו.';
  const font = `font-family: ${FONT};`;
  return sendEmail({
    template: 'login_code',
    to: user.email,
    subject: line,
    ...(user.unknownAddress ? { logNoAddress: true } : {}),
    athleteId: user.athleteId ?? null,
    text: `${line}\n\n${how}\n${notYou}\n\nצוות מדרגות`,
    html: renderEmail({
      eyebrow: user.toConfirm ? 'שינוי בכניסה לחשבון' : user.toSave ? 'הוספת כתובת מייל' : 'כניסה לאפליקציה',
      title: user.toSave || user.toConfirm ? 'קוד אישור' : first ? `היי ${first}` : 'קוד כניסה',
      preheader: line,
      bodyHtml: `<p style="${font} font-size: 16px; color: #1D1E26; line-height: 1.6; margin: 0 0 14px;">הקוד שלך הוא <span dir="ltr" style="display: block; text-align: center; font-size: 40px; font-weight: 800; line-height: 1.4; color: #1D1E26; background-color: #F6F5F1; border-radius: 16px; padding: 14px 0; margin: 8px 0 0;">${esc(user.code)}</span></p>
        <p style="${font} font-size: 16px; color: #1D1E26; line-height: 1.6; margin: 0;">${how}</p>`,
      notes: [notYou],
    }),
  });
}

/** What changed in how a member signs in (lib/account/sign-in-changed), to the address on the account. */
export async function notifySignInChanged(user: { email: string; name?: string | null; athleteId: string; change: 'password' | 'link' | 'apple' }): Promise<SendResult> {
  const first = firstName(user.name);
  const what = {
    password: ['נבחרה סיסמה לחשבון שלך', 'נבחרה סיסמה לחשבון שלך במדרגות. מעכשיו אפשר להיכנס איתה, ואחריה קוד במייל.'],
    link: ['נשלח קישור לבחירת סיסמה', 'צוות מדרגות שלח לך קישור לבחירת סיסמה. הוא מגיע במייל נפרד ובתוקף לשעה.'],
    apple: ['חשבון Apple חובר לחשבון שלך', 'חשבון Apple חובר לחשבון שלך במדרגות. מעכשיו אפשר להיכנס איתו.'],
  }[user.change];
  return sendEmail({
    template: 'sign_in_changed',
    to: user.email,
    subject: what[0],
    replyTo: ADMIN_EMAIL,
    athleteId: user.athleteId,
    html: renderEmail({
      eyebrow: 'כניסה לאפליקציה',
      title: first ? `היי ${first}` : what[0],
      preheader: what[0],
      paragraphs: [what[1], 'זה לא נעשה על ידך? פשוט משיבים למייל הזה, והצוות יעזור.'],
    }),
  });
}

/** The staff's one-time link for choosing a password (lib/auth/password-link). An hour, one use. */
export async function notifyPasswordLink(user: { email: string; name?: string | null; athleteId: string; link: string }): Promise<SendResult> {
  const first = firstName(user.name);
  return sendEmail({
    template: 'password_link',
    to: user.email,
    subject: 'קישור לבחירת סיסמה במדרגות',
    replyTo: ADMIN_EMAIL,
    athleteId: user.athleteId,
    html: renderEmail({
      eyebrow: 'כניסה לאפליקציה',
      title: first ? `היי ${first}` : 'בחירת סיסמה',
      preheader: 'הקישור בתוקף לשעה',
      paragraphs: ['צוות מדרגות שלח לך קישור לבחירת סיסמה. הוא בתוקף לשעה ונועד לשימוש אחד.'],
      cta: { label: 'לבחירת סיסמה', href: user.link },
      notes: ['לא ביקשת את הקישור? אפשר להתעלם ממנו, או להשיב למייל הזה. לא מעבירים אותו לאף אחד.'],
    }),
  });
}

/** Once a day at most (lib/join-flow/limits): half of the codes for unknown addresses are used. No address in it. */
export async function notifyAdminJoinCodeLoad(): Promise<SendResult> {
  return sendEmail({
    template: 'admin_join_code_load',
    to: ADMIN_EMAIL,
    subject: 'הרבה בקשות לקוד הרשמה היום',
    html: renderEmail({
      eyebrow: 'הרשמה',
      title: 'הרבה בקשות לקוד הרשמה',
      preheader: 'חצי מהקודים לכתובות חדשות כבר נשלחו',
      paragraphs: ['כבר נשלחו חצי מהקודים שמותר לשלוח לכתובות שהמועדון לא מכיר. כשהמכסה תיגמר, אנשים חדשים לא יקבלו קוד עד שהיא תתחדש. חברי המועדון ימשיכו לקבל קוד כרגיל.'],
      notes: ['אם לא פרסמתם עכשיו קישור הרשמה, ייתכן שמישהו מנסה להציף את הטופס.'],
    }),
  });
}

/**
 * BUILD-BRIEF gap 6. A removed/disconnected member who asks for a sign-in code used
 * to get nothing — "send" always answers ok (so the form can't test addresses), and
 * the app said "code sent" forever. The answer now goes where only they can read it:
 * their own inbox, in place of the code. The screen stays generic for everybody.
 */
export async function notifyAccountClosed(user: { email: string; name?: string | null; athleteId?: string | null }): Promise<SendResult> {
  const first = firstName(user.name);
  return sendEmail({
    template: 'account_closed_login',
    to: user.email,
    subject: 'החשבון שלכם במדרגות לא פעיל',
    athleteId: user.athleteId ?? null,
    html: renderEmail({
      eyebrow: 'כניסה לאפליקציה',
      title: first ? `${first}, החשבון שלכם לא פעיל` : 'החשבון שלכם לא פעיל',
      preheader: 'ביקשתם קוד כניסה, אבל החשבון הזה סגור',
      paragraphs: [
        'ביקשתם קוד כניסה למדרגות, אבל החשבון שמחובר לכתובת הזו כבר לא פעיל, ולכן לא נשלח קוד.',
        'אם זו טעות, או שתרצו לחזור לרוץ איתנו, כתבו לצוות המועדון בוואטסאפ והם יחזירו אתכם.',
      ],
      notes: ['לא ביקשתם קוד? אפשר להתעלם מהמייל.'],
    }),
  });
}

/**
 * The public form was sent with a removed or disconnected member's address
 * (lib/onboarding/known-address-mail). What is true goes to that inbox only.
 */
export async function notifyFormAccountClosed(user: { email: string; name?: string | null; athleteId?: string | null }): Promise<SendResult> {
  const first = firstName(user.name);
  return sendEmail({
    template: 'signup_account_closed',
    to: user.email,
    subject: 'לגבי הבקשה להצטרף למדרגות',
    replyTo: ADMIN_EMAIL,
    athleteId: user.athleteId ?? null,
    html: renderEmail({
      eyebrow: 'מועדון הריצה של מדרגות',
      title: first ? `${first}, החשבון שלכם לא פעיל` : 'החשבון שלכם לא פעיל',
      preheader: 'כדי לחזור, כותבים לצוות המועדון',
      paragraphs: [
        'קיבלנו טופס הצטרפות עם הכתובת הזו. כבר יש לה חשבון במדרגות, והוא לא פעיל, ולכן לא נפתחה בקשה חדשה.',
        'רוצים לחזור לרוץ איתנו, או שזו טעות? פשוט משיבים למייל הזה והצוות יחזור אליכם.',
      ],
      notes: ['לא שלחתם טופס הצטרפות? אפשר להתעלם מהמייל, שום דבר לא השתנה.'],
    }),
  });
}

/**
 * The applicant's "we got it" mail (onboarding v2): sent the moment the public form
 * lands: that it arrived, and what they wrote. No button, there is nothing for them to
 * do yet, and no promise of when somebody answers (Ofer, 2026-12-31).
 */
export async function notifyRegistrationReceived(user: {
  email: string; name?: string | null; signupRequestId?: string | null; athleteId?: string | null;
  /** 'strava': signed in already (the waiting screen). 'app': sent from the app. */
  via?: 'strava' | 'app';
  /** What they wrote on the form, said back to them. */
  groupName?: string | null;
  phone?: string | null;
}): Promise<SendResult> {
  const pack = memberPackName(user.groupName);
  return sendEmail({
    template: 'registration_received',
    athleteId: user.athleteId ?? null,
    signupRequestId: user.signupRequestId ?? null,
    to: user.email,
    subject: 'קיבלנו את הבקשה שלכם להצטרף למדרגות',
    // One a request, also when the mail service took it and its answer was lost.
    ...(user.via === 'app' && user.signupRequestId ? { idempotencyKey: `registration-received-${user.signupRequestId}` } : {}),
    replyTo: ADMIN_EMAIL,
    html: renderEmail({
      eyebrow: 'MADREGOT CLUB',
      title: 'קיבלנו את הבקשה',
      preheader: 'הבקשה אצלנו. אין צורך לעשות שום דבר בינתיים.',
      rows: [
        ...(user.name ? ([['שם', user.name]] as Array<[string, string]>) : []),
        ...(pack ? ([['דבוקה שביקשתם', pack]] as Array<[string, string]>) : []),
        ...(user.phone ? ([['טלפון', user.phone]] as Array<[string, string]>) : []),
        ['אימייל', user.email],
      ],
      notes: ['אפשר להשיב למייל הזה. אם זו לא בקשה שלכם, אפשר להתעלם.'],
    }),
  });
}

/**
 * The answer to a request that staff declined (lib/onboarding/declined-mail), in the words Ofer approved.
 * No reason is given: the reason staff write is for staff.
 */
export async function notifyRegistrationDeclined(user: { email: string; name?: string | null; signupRequestId?: string | null }): Promise<SendResult> {
  const first = firstName(user.name);
  return sendEmail({
    template: 'registration_declined',
    to: user.email,
    subject: 'לגבי הבקשה שלכם להצטרף למדרגות',
    // One a request, also when the mail service took it and its answer was lost.
    ...(user.signupRequestId ? { idempotencyKey: `registration-declined-${user.signupRequestId}` } : {}),
    replyTo: ADMIN_EMAIL,
    signupRequestId: user.signupRequestId ?? null,
    html: renderEmail({
      eyebrow: 'מועדון הריצה של מדרגות',
      title: first ? `${first}, תודה שפניתם אלינו` : 'תודה שפניתם אלינו',
      preheader: 'התשובה לבקשה שלכם',
      paragraphs: ['תודה שרציתם לרוץ איתנו. הפעם לא נוכל לצרף אתכם.', 'לכל שאלה אפשר להשיב למייל הזה.'],
    }),
  });
}

/**
 * The approval mail — Hebrew, because the recipient is a club member and the app is
 * Hebrew-first. This is the ONE email here that somebody reads before they have an
 * account, so it carries the link and nothing else to do.
 *
 * ⚠️ If this one fails, a person is approved, waiting, and has no idea. That is why
 * its result is read by both callers and surfaced on the registrations screen, and why
 * the queue also shows the link so it can be sent by hand.
 */
export async function notifyRegistrationApproved(user: {
  email: string;
  token: string;
  groupName?: string | null;
  athleteId?: string | null;
  signupRequestId?: string | null;
  /** Onboarding v2 (lib/install/flag): the journey, the three install steps, a QR for a computer. */
  v2?: boolean;
  /** The request came from the app (lib/onboarding/app-mail): nothing to install. `apple`: they come in with Apple. */
  app?: { apple: boolean };
  /** Where the iPhone app is downloaded from (lib/onboarding/app-link). Not said with `app`: they have it, and "open" is the button. */
  appLink?: string;
}): Promise<SendResult> {
  // "ההרשמה שלכם אושרה · שובצתם לדבוקה 2" — the pack in Hebrew, and the
  // same structure as notifyUserApproved: the tracker, the next step, one button.
  const placed = placedLine(user.groupName);
  if (user.app) {
    return sendEmail({
      template: 'registration_approved',
      to: user.email,
      subject: approvedSubject(user.groupName),
      replyTo: ADMIN_EMAIL,
      athleteId: user.athleteId ?? null,
      signupRequestId: user.signupRequestId ?? null,
      html: renderEmail({
        eyebrow: 'MADREGOT CLUB',
        title: 'ברוכים הבאים',
        lead: placed || 'ההצטרפות אושרה.',
        preheader: placed ? `${placed} נשאר רק לפתוח את האפליקציה.` : 'נשאר רק לפתוח את האפליקציה.',
        bodyHtml: renderNextUp('הבא בתור', 'נכנסים לאפליקציה', 'אותה אפליקציה שממנה נשלחה הבקשה.')
          + renderSteps([
            { title: 'פותחים את האפליקציה', sub: 'בטלפון שממנו נשלחה הבקשה' },
            user.app.apple
              ? { title: 'נכנסים עם Apple', sub: 'רק אם האפליקציה מבקשת להיכנס' }
              : { title: 'נכנסים עם קוד במייל', sub: 'לכתובת הזאת, ורק אם האפליקציה מבקשת להיכנס' },
          ]),
        // The personal link offers a code only, so whoever comes in with Apple opens the app itself.
        ...(user.app.apple ? {} : { cta: { label: 'לפתיחת האפליקציה', href: `${APP_URL}/join/${user.token}` } }),
        notes: [...(user.app.apple ? [] : ['הקישור אישי, אל תעבירו אותו לאף אחד.']), 'משהו לא עובד? פשוט תשיבו למייל הזה.'],
      }),
    });
  }
  // The required setup on: one mail whoever approved — details, Strava, then install.
  if (SETUP_GATE_FOR_ALL) {
    return sendEmail({
      template: 'registration_approved',
      to: user.email,
      subject: approvedSubject(user.groupName),
      replyTo: ADMIN_EMAIL,
      athleteId: user.athleteId ?? null,
      signupRequestId: user.signupRequestId ?? null,
      html: renderEmail({
        eyebrow: 'MADREGOT CLUB',
        title: 'ברוכים הבאים',
        lead: placed || 'ההצטרפות אושרה.',
        preheader: placed ? `${placed} נשארו שלוש דקות: להיכנס (Strava או קוד במייל) ולהתקין.` : 'נשארו שלוש דקות: להיכנס (Strava או קוד במייל) ולהתקין.',
        ...setupWayInBlocks(user.token, 'plural', user.appLink),
      }),
    });
  }
  if (user.v2) {
    const link = joinLinkV2(APP_URL, user.token, true);
    return sendEmail({
      template: 'registration_approved',
      to: user.email,
      subject: approvedSubject(user.groupName),
      // "Stuck? Just reply" has to reach a person.
      replyTo: ADMIN_EMAIL,
      athleteId: user.athleteId ?? null,
      signupRequestId: user.signupRequestId ?? null,
      html: renderEmail({
        eyebrow: 'MADREGOT CLUB',
        title: 'ברוכים הבאים',
        lead: placed || 'ההצטרפות אושרה.',
        preheader: placed ? `${placed} נשארה דקה אחת: להתקין את האפליקציה ולהיכנס.` : 'נשארה דקה אחת: להתקין את האפליקציה ולהיכנס.',
        bodyHtml: renderJourney(2)
          + renderNextUp('הבא בתור', 'מתקינים את האפליקציה בטלפון', 'דקה אחת, והמסך יראה לכם בדיוק איך.')
          + renderSteps([
            { title: 'פותחים את הכפתור בטלפון', sub: 'לא במחשב' },
            { title: 'מוסיפים למסך הבית', sub: 'המסך יראה לכם בדיוק איך' },
            { title: 'פותחים מהאייקון ונכנסים', sub: 'קוד קצר במייל' },
          ]),
        cta: { label: 'להתקנת האפליקציה', href: link },
        afterCtaHtml: renderScanOnPhone(`${APP_URL}/api/public/qr?t=${encodeURIComponent(user.token)}`)
          + renderTip('באייפון ההתקנה עובדת רק דרך <b>Safari</b>. אם המייל נפתח בתוך Gmail, המסך הראשון יסביר איך לעבור.'),
        notes: ['הקישור אישי, אל תעבירו אותו לאף אחד.', 'נתקעתם? פשוט תשיבו למייל הזה.'],
      }),
    });
  }
  return sendEmail({
    template: 'registration_approved',
    to: user.email,
    subject: approvedSubject(user.groupName),
    athleteId: user.athleteId ?? null,
    signupRequestId: user.signupRequestId ?? null,
    html: renderEmail({
      eyebrow: 'MADREGOT CLUB',
      title: 'ברוכים הבאים',
      lead: placed || 'ההצטרפות אושרה.',
      preheader: 'נשאר להשלים כמה פרטים ולהתחבר עם Strava. דקה וזה נגמר.',
      bodyHtml: renderJourney(2) + renderNextUp('הבא בתור', 'משלימים פרטים ומתחברים', 'כמה פרטים קצרים והתחברות עם Strava. מי שהשעון שלו כבר מחובר אצלנו, מדלג על השלב.'),
      cta: { label: 'להשלמת ההרשמה', href: `${APP_URL}/join/${user.token}` },
      notes: ['הקישור אישי, אל תעבירו אותו לאף אחד.'],
    }),
  });
}

/**
 * "מישהו התחבר עם Strava ואומר שזה אתה" — the claim link (migration 098).
 *
 * The only mail in this file whose click MERGES two accounts, so it is written to
 * be read carefully rather than tapped reflexively: it names the account being
 * claimed, says what happens, and says what to do if it wasn't them. The recipient
 * is the one person who can tell, because it goes only to the address their own
 * roster row is keyed on — which is exactly what makes it proof.
 *
 * ⚠️ Never include the shell's Strava name in the SUBJECT. If this arrives at the
 * wrong mailbox (a mistyped address that happens to belong to another member), the
 * subject line is the part that leaks, and "someone called X is trying to reach
 * your account" is a name we were not asked to hand out.
 */
export async function notifyAthleteClaim(claim: {
  email: string;
  token: string;
  /** The Strava display name doing the asking — shown in the body, not the subject. */
  stravaName?: string | null;
  /** The name on the account being claimed, so the reader knows which one this is. */
  targetName?: string | null;
  athleteId?: string | null;
}): Promise<SendResult> {
  const who = (claim.stravaName || '').trim();
  return sendEmail({
    template: 'athlete_claim',
    to: claim.email,
    subject: 'חיבור חשבון Strava למדרגות',
    athleteId: claim.athleteId ?? null,
    html: renderEmail({
      eyebrow: 'אישור חיבור חשבון',
      title: 'זה אתם?',
      // No name here either, for the same reason it stays out of the subject: the
      // preview line is shown on a locked screen.
      preheader: 'התחברות דרך Strava מבקשת להתחבר לחשבון שלכם. אם זה לא אתם, אין מה לעשות.',
      paragraphs: [
        `התחברות חדשה דרך Strava${who ? ` בשם ${who}` : ''} מבקשת להתחבר לחשבון שלכם במדרגות${
          claim.targetName ? ` (${claim.targetName})` : ''
        }.`,
        'אם זה אתם, הקישור למטה יחבר את השניים לחשבון אחד: כל האימונים, הקבוצה וההיסטוריה נשארים, ומעכשיו אפשר להיכנס גם דרך Strava.',
        'אם זה לא אתם, אין צורך לעשות דבר. בלי הקישור הזה שום דבר לא קורה, והוא נכבה מעצמו אחרי חצי שעה.',
      ],
      cta: { label: 'כן, זה אני · לחיבור', href: `${APP_URL}/claim/${claim.token}` },
      notes: ['הקישור חד-פעמי, אישי, ותקף לחצי שעה. אל תעבירו אותו לאף אחד.'],
    }),
  });
}

// ── The entry nudge, by email ────────────────────────────────────────────────────

/**
 * "You were let in and never finished" — the same reminder as the push in
 * lib/notifications/copy.ts, for the members who have no subscription to push to.
 *
 * ⚠️ THIS MAIL EXISTS BECAUSE THE PUSH-ONLY VERSION REACHED THE WRONG HALF.
 * The nudge route was push-only on the stated grounds that "half the club signed
 * in through Strava and has no real address". Measured on 2026-09-13 that premise
 * was false: of the 23 active members, 9 had no push subscription and **all 9 had
 * a real address**, none had neither. So the one reminder the app has for somebody
 * who never arrived was undeliverable to exactly the people it was written for —
 * the worst case being a member 73 days past approval who had logged in once and
 * never seen the app open.
 *
 * That is also who it is for, in Ofer's words: the academy runners and the people
 * we sent an invitation to. Both gave us an address; a Strava-only sign-in never
 * did, and `realEmail()` at the call site is what keeps this off those rows.
 *
 * The CTA for somebody who never got in points at `/login`, NOT `/dashboard`, and
 * says to open it in the browser. This is the one channel that routes around the
 * iOS in-app-browser trap (migration 082): a link tapped in Gmail opens Safari,
 * whose storage the app can actually see, whereas the same person tapping "sign in
 * with Strava" inside another app's browser sheet logs in somewhere the app cannot
 * read. For that member the email is not a fallback — it is the only thing that
 * works.
 */
export async function notifyEntryNudge(user: {
  email: string;
  name?: string | null;
  /**
   * Open setup-task keys, or `['login']` for somebody who never landed in the app.
   * Resolved from the athlete row by the caller, never from a request body — this
   * mail names things about a person.
   */
  gaps: string[];
  athleteId?: string | null;
  /**
   * The whole scored checklist, when the caller has it — and the entry-queue route
   * does, because it computes computeSetupState() to derive `gaps` in the first place.
   * With it this mail shows the same marked list as the snapshot instead of naming
   * the missing items in a sentence; without it (or for somebody who never got in,
   * where there is nothing to score yet) it falls back to the sentence.
   */
  setup?: { doneCount: number; total: number; rows: SetupProgressRow[] };
  /** Their personal join link: somebody who never got in is sent the way in, step by step. */
  token?: string | null;
  /** They are in a pack; without it the mail doesn't say so. */
  placed?: boolean;
}): Promise<SendResult> {
  const who = (user.name || '').trim();
  const hey = who ? `${who}, ` : '';
  const neverGotIn = user.gaps.includes('login');
  // Never got in and has a personal link (Chen Becher, 2026-10-20): the simple way in —
  // their link and the steps — instead of the generic sign-in page.
  if (neverGotIn && user.token) {
    return sendEmail({
      template: 'entry_nudge',
      to: user.email,
      replyTo: ADMIN_EMAIL,
      athleteId: user.athleteId ?? null,
      subject: 'ככה נכנסים לאפליקציה של מדרגות',
      html: renderEmail({
        eyebrow: 'החשבון שלכם מחכה',
        title: `${hey}ככה נכנסים`,
        preheader: 'החשבון מאושר ומחכה. שלוש דקות מהטלפון, וזה מאחוריכם.',
        paragraphs: [`החשבון שלכם במדרגות מאושר${user.placed ? ', ואתם משובצים לדבוקה' : ''}. נשאר רק להיכנס.`],
        ...(SETUP_GATE_FOR_ALL ? setupWayInBlocks(user.token, 'plural') : {
          bodyHtml: renderSteps([
            { title: 'פותחים את הקישור בטלפון', sub: 'באייפון — ב-Safari' },
            { title: '"הכול נכון, ממשיכים" ואז Strava', sub: 'החשבון שכבר יש לכם' },
            { title: 'מוסיפים למסך הבית ונכנסים מהאייקון', sub: 'שיתוף ← הוספה למסך הבית, ושוב Strava פעם אחת' },
          ]),
          cta: { label: 'להתחלה', href: `${APP_URL}/join/${user.token}` },
          notes: ['הקישור אישי, אל תעבירו אותו לאף אחד.', 'נתקעתם? פשוט תשיבו למייל הזה.'],
        }),
      }),
    });
  }
  // Hebrew only, like every other member-facing mail here: the club reads Hebrew and
  // the notification-language setting is a push setting, not an inbox one.
  const missing = gapNames('he', user.gaps);

  return sendEmail({
    template: 'entry_nudge',
    to: user.email,
    athleteId: user.athleteId ?? null,
    subject: neverGotIn ? 'האפליקציה של מדרגות מחכה לכם' : 'נשאר לסדר כמה דברים באפליקציה',
    html: renderEmail({
      eyebrow: neverGotIn ? 'החשבון שלכם מחכה' : 'כמעט שם',
      title: neverGotIn ? `${hey}האפליקציה מחכה לכם` : `${hey}כמעט סיימתם`,
      preheader: neverGotIn
        ? 'החשבון מאושר, אבל האפליקציה עוד לא נפתחה אצלכם. הקישור כאן פותר את זה.'
        : `נשאר ${missing.length > 1 ? 'כמה דברים קטנים' : 'דבר קטן אחד'} בפרופיל.`,
      paragraphs: neverGotIn
        ? [
            'החשבון שלכם במדרגות מאושר וממתין — אבל עוד לא נכנסתם לאפליקציה.',
            'הסיבה הנפוצה: התחברות מתוך אפליקציה אחרת (אינסטגרם, ווטסאפ) נפתחת בדפדפן פנימי שהאפליקציה לא רואה, ואז ההתחברות מצליחה והאפליקציה נשארת סגורה. הקישור למטה נפתח בדפדפן הרגיל של הטלפון, וזה פותר את זה.',
          ]
        : [
            `נכנסתם לאפליקציה, ונשאר עוד ${missing.length > 1 ? 'כמה דברים קטנים' : 'דבר קטן אחד'} כדי שהיא תעבוד בשבילכם במלואה.`,
            // The list itself is drawn below when the caller passed the state. Only
            // when it didn't does it have to be said in a sentence.
            ...(user.setup
              ? []
              : [missing.length ? `חסר: ${missing.join(', ')}.` : 'נשאר להשלים את ההגדרה בפרופיל.']),
            'דקה בפרופיל וסיימנו.',
          ],
      bodyHtml: !neverGotIn && user.setup ? renderSetupProgress(user.setup) : undefined,
      cta: neverGotIn
        ? { label: 'להתחברות לאפליקציה', href: `${APP_URL}/login` }
        : { label: 'להשלמת הפרופיל', href: `${APP_URL}/dashboard/profile` },
      notes: neverGotIn
        ? ['אם זה לא נפתח — פתחו את הקישור ישירות ב-Safari או ב-Chrome.']
        : ['אם כבר סידרתם את זה — אין צורך לעשות כלום.'],
    }),
  });
}

// ── The 15-minute setup snapshot ─────────────────────────────────────────────────

/**
 * "A quarter of an hour in — here is what's set and what isn't."
 *
 * The same snapshot as the push in lib/notifications/copy.ts, for the members with
 * no subscription to push to. One channel each, decided by snapshotChannel(), and
 * neither is sent to somebody who finished.
 *
 * Every row is MARKED — a green tick or a red cross — because that is the whole
 * request this mail answers: not "you have things left" but "these two are done,
 * these three are not, and here is why each one matters". The marks are text
 * glyphs on coloured discs rather than images: an inline `<img>` in a mail is a
 * tracking pixel to most clients and gets stripped, which would leave a checklist
 * with no checks in it.
 */
export async function notifySetupSnapshot(user: {
  email: string;
  name?: string | null;
  athleteId?: string | null;
  doneCount: number;
  total: number;
  /** Already ordered (done first) and already localised — see snapshotRowCopy. */
  rows: Array<{ name: string; hint: string; done: boolean }>;
}): Promise<SendResult> {
  const who = (user.name || '').trim();
  const hey = who ? `${who}, ` : '';
  const left = user.total - user.doneCount;

  return sendEmail({
    template: 'setup_snapshot',
    to: user.email,
    athleteId: user.athleteId ?? null,
    subject: `${user.doneCount} מתוך ${user.total} — מה נשאר לכם באפליקציה`,
    html: renderEmail({
      eyebrow: 'רבע שעה בפנים',
      title: `${hey}ככה זה נראה אצלכם עכשיו`,
      preheader: `${user.doneCount} מתוך ${user.total} מסודרים${left ? `, נשאר ${left}` : ''} — הכל מסומן כאן בפנים.`,
      paragraphs: [
        'נכנסתם לאפליקציה לפני רבע שעה — הנה מה שכבר מסודר ומה שלא, כדי שלא תישארו עם חצי אפליקציה.',
      ],
      bodyHtml: renderSetupProgress(user),
      cta: { label: 'להשלמת מה שנשאר', href: `${APP_URL}/dashboard/profile` },
      notes: ['נשלח פעם אחת בלבד, ורק אם משהו חסר. אם כבר סידרתם הכל — לא יישלח כלום.'],
    }),
  });
}

// ── Academy ──────────────────────────────────────────────────────────────────────

export async function notifyAdminNewAcademyRegistration(user: {
  name: string;
  email: string;
  phone?: string;
  /** The form's academy_intake answers: age, city, focus, pack, background. */
  intake?: Record<string, unknown> | null;
  /** The funnel card, so the button opens it rather than the whole board. */
  candidateId?: string | null;
  /** The address already belongs to a roster row, which the form left untouched. */
  existingMember?: boolean;
  /** The roster name of the member this probably is, by name (a Strava signup). */
  likelyMember?: string | null;
  /** An existing trainee's details form came back, not a new application. */
  existingTrainee?: boolean;
  /** Staff took this person out of the club before; the row is still removed. */
  removedBefore?: boolean;
  /** The address on their card, when the form came with another one. */
  cardEmail?: string | null;
}): Promise<SendResult> {
  // The academy board, not the approvals list: an academy applicant is let in
  // from the academy after the calls, never by the generic approve button.
  const path = `/dashboard/academy?tab=funnel${user.candidateId ? `&candidate=${encodeURIComponent(user.candidateId)}` : ''}`;
  return sendEmail({
    template: 'admin_new_academy_registration',
    to: ADMIN_EMAIL,
    fromName: ACADEMY_SENDER,
    subject: newApplicantSubject(user),
    html: renderAcademyNewApplicant({ ...user, href: openInAppHref(APP_URL, path) }),
  });
}

/**
 * The three mails an applicant gets on the way into the academy, in order:
 *
 *   academyInviteEmail        staff → a funnel candidate: "here is your form"
 *   academyFormReceivedEmail  the applicant, right after the form: "we got it"
 *   academyAcceptedEmail      staff → the chosen trainee: "you're in", to /join/{token}
 *
 * Each is a pure builder plus a sender, because the funnel shows the staff member
 * the mail BEFORE it goes: the preview is the builder's own html, so what they
 * approve is what arrives, not a picture of it.
 *
 * The applicant has no app yet. Every link here opens in a plain mobile browser,
 * and none of them needs a login.
 */
export interface BuiltEmail { subject: string; html: string }

/** The display name the applicant's first mail arrives under; the address stays the club's. */
export const ACADEMY_SENDER = 'האקדמיה של מדרגות';

export function academyInviteEmail(p: { name?: string | null; url: string; note?: string | null; senderName?: string | null }): BuiltEmail {
  const who = firstName(p.name);
  const note = (p.note || '').trim();
  return {
    subject: 'האקדמיה של מדרגות — הטופס שלך מחכה',
    html: renderEmail({
      eyebrow: 'האקדמיה של מדרגות',
      title: who ? `${who}, שמחים שפנית אלינו` : 'שמחים שפנית אלינו',
      preheader: 'טופס קצר, כמה דקות, והפרטים שלך כבר מולאו.',
      paragraphs: [
        ...(note ? [`${p.senderName ? `${p.senderName}: ` : ''}${note}`] : []),
        'כדי שנכיר אותך ונבנה לך תוכנית שמתאימה בדיוק לך, נשמח למילוי טופס קצר. השם, המייל והטלפון כבר ממולאים — נשאר רק לספר לנו עליך.',
        'זה לוקח כמה דקות, ועובד ישר מהטלפון. לא צריך להוריד שום אפליקציה.',
      ],
      cta: { label: 'למילוי הטופס', href: p.url },
      notes: ['הקישור אישי ובתוקף ל-30 יום.'],
    }),
  };
}

export async function notifyAcademyInvite(p: {
  email: string; name?: string | null; url: string; note?: string | null; senderName?: string | null; candidateId: string;
}): Promise<SendResult> {
  const built = academyInviteEmail(p);
  return sendEmail({ template: 'academy_invite', to: p.email, fromName: ACADEMY_SENDER, replyTo: ADMIN_EMAIL, candidateId: p.candidateId, ...built });
}

export function academyFormReceivedEmail(p: { name?: string | null; email?: string | null; phone?: string | null; focus?: unknown }): BuiltEmail {
  const track = trackName(p.focus);
  const rows: Array<[string, string]> = [];
  if (p.name?.trim()) rows.push(['שם', p.name.trim()]);
  if (p.phone) rows.push(['טלפון', p.phone]);
  if (p.email) rows.push(['אימייל', p.email]);
  return {
    subject: 'קיבלנו את הבקשה שלכם לאקדמיה',
    html: renderEmail({
      eyebrow: track,
      title: 'קיבלנו את הבקשה',
      preheader: 'הבקשה אצלנו. אין צורך לעשות שום דבר בינתיים.',
      rows,
      notes: ['אפשר להשיב למייל הזה. אם זו לא בקשה שלכם, אפשר להתעלם.'],
    }),
  };
}

/** An existing trainee's "we got it": no intro call ahead of them — the app link comes next. */
export function academyExistingFormReceivedEmail(p: { name?: string | null }): BuiltEmail {
  const who = firstName(p.name);
  return {
    subject: `${who ? `${who}, ` : ''}קיבלנו את הפרטים שלך`,
    html: renderEmail({
      eyebrow: 'האקדמיה של מדרגות',
      title: who ? `תודה, ${who}!` : 'תודה!',
      preheader: 'הקישור להתקנת האפליקציה יגיע במייל בקרוב.',
      paragraphs: ['קיבלנו את הפרטים שלך. אחרי שנעבור עליהם, יגיע אליך מייל עם הקישור להתקנת האפליקציה — בדרך כלל עוד היום.'],
      bodyHtml: renderJourney(1, 'signInFirst') + renderNextUp('הבא בתור', 'מייל עם הקישור לאפליקציה', 'אין צורך לעשות שום דבר בינתיים.'),
      notes: ['שאלה? פשוט להשיב למייל הזה.'],
    }),
  };
}

export async function notifyAcademyFormReceived(p: { email: string; name?: string | null; candidateId?: string | null; athleteId?: string | null; existingTrainee?: boolean; phone?: string | null; focus?: unknown }): Promise<SendResult> {
  const built = p.existingTrainee ? academyExistingFormReceivedEmail(p) : academyFormReceivedEmail(p);
  return sendEmail({
    template: 'academy_form_received', to: p.email, fromName: ACADEMY_SENDER, replyTo: ADMIN_EMAIL,
    candidateId: p.candidateId ?? null, athleteId: p.athleteId ?? null, ...built,
  });
}

/** `token` null = somebody who already has an account (a club member joining the
 *  academy): there is nothing to set up, so the button opens the app instead. */
/** The same mail a second time, 48 hours on (lib/academy/onboarding-reminders): said so up front. */
function remindered(built: BuiltEmail, reminder?: boolean): BuiltEmail {
  return reminder ? { ...built, subject: `תזכורת: ${built.subject}` } : built;
}

/**
 * The install section every academy "come in" mail carries (Ofer, 2026-10-19: the mail has
 * to get the trainee into the app): the tracker, three steps, the button to /join with the
 * install guide (?onb=v2), a QR for a computer and the Safari tip — the club approval
 * mail's, which is the one that worked. Replies go to a person (see the senders below).
 */

/**
 * The way in once the required setup is on (lib/setup/flag), for every "you're in" mail:
 * the link, the details already on file, Strava, then the install from the setup's
 * welcome video — and the icon opens signed in. One wording for the club and the academy.
 */
function setupWayInBlocks(token: string, you: 'plural' | 'single', appLink?: string) {
  const p = you === 'plural';
  const qr = `${APP_URL}/api/public/qr?t=${encodeURIComponent(token)}`;
  const personal = 'הקישור אישי, אל תעבירו אותו לאף אחד.';
  if (appLink) return { ...iphoneWayIn(appLink, `${APP_URL}/join/${token}`, qr), notes: [WEEK_PLAN_NOTE, personal, 'נתקעתם? פשוט תשיבו למייל הזה.'] };
  return {
    bodyHtml: renderJourney(2, 'signInFirst')
      + renderSteps([
        { title: 'פותחים את הקישור בטלפון', sub: 'באייפון — ב-Safari' },
        { title: 'מאשרים את הפרטים ונכנסים', sub: p ? 'עם Strava, או עם קוד למייל הזה אם אין לכם' : 'עם Strava, או עם קוד למייל הזה אם אין לך' },
        { title: 'מוסיפים למסך הבית', sub: 'סרטון קצר מראה איך, והאפליקציה נפתחת מחוברת' },
      ]),
    cta: { label: 'להתחלה', href: `${APP_URL}/join/${token}` },
    afterCtaHtml: renderScanOnPhone(qr)
      + renderTip('באייפון ההתקנה עובדת רק דרך <b>Safari</b>. אם המייל נפתח בתוך Gmail, המסך הראשון יסביר איך לעבור.'),
    notes: [personal, p ? 'נתקעתם? פשוט תשיבו למייל הזה.' : 'נתקעת? פשוט להשיב למייל הזה.'],
  };
}

/** The inbox line above those blocks: the same steps, in the same order and length. */
const academyWayInPreheader = SETUP_GATE_FOR_ALL
  ? 'נשארו שלוש דקות: להיכנס לאפליקציה ולהוסיף אותה למסך הבית.'
  : 'נשארה דקה אחת: להתקין את האפליקציה ולהיכנס.';

function academyInstallBlocks(token: string) {
  if (SETUP_GATE_FOR_ALL) return setupWayInBlocks(token, 'single');
  return {
    bodyHtml: renderJourney(2)
      + renderNextUp('הבא בתור', 'מתקינים את האפליקציה בטלפון', 'דקה אחת, והמסך יראה לך בדיוק איך.')
      + renderSteps([
        { title: 'פותחים את הכפתור בטלפון', sub: 'לא במחשב' },
        { title: 'מוסיפים למסך הבית', sub: 'המסך יראה לך בדיוק איך' },
        { title: 'פותחים מהאייקון ונכנסים', sub: 'עם Strava או קוד במייל' },
      ]),
    cta: { label: 'להתקנת האפליקציה', href: joinLinkV2(APP_URL, token, true) },
    afterCtaHtml: renderScanOnPhone(`${APP_URL}/api/public/qr?t=${encodeURIComponent(token)}`)
      + renderTip('באייפון ההתקנה עובדת רק דרך <b>Safari</b>. אם המייל נפתח בתוך Gmail, המסך הראשון יסביר איך לעבור.'),
    notes: ['הקישור אישי — אל תעבירו אותו לאף אחד.', 'נתקעת? פשוט להשיב למייל הזה.'],
  };
}


export function academyAcceptedEmail(p: { name?: string | null; token: string | null; coachName?: string | null; coachCount?: number }): BuiltEmail {
  const who = firstName(p.name);
  if (p.token) {
    return {
      subject: 'ההצטרפות לאקדמיה אושרה',
      html: renderEmail({
        eyebrow: 'האקדמיה של מדרגות',
        title: who ? `${who}, ברוכים הבאים לאקדמיה` : 'ברוכים הבאים לאקדמיה',
        lead: 'ההצטרפות אושרה.',
        preheader: academyWayInPreheader,
        // No coach by name: several send these, and the mail is the academy's (Ofer, 2026-10-19).
        paragraphs: ['התוכנית, האימונים והמשוב מהמאמן שלך יגיעו אליך באפליקציה.'],
        ...academyInstallBlocks(p.token),
      }),
    };
  }
  return {
    subject: 'ההצטרפות לאקדמיה אושרה',
    html: renderEmail({
      eyebrow: 'האקדמיה של מדרגות',
      title: who ? `${who}, ברוכים הבאים לאקדמיה` : 'ברוכים הבאים לאקדמיה',
      lead: 'ההצטרפות אושרה.',
      preheader: 'האקדמיה נוספה לחשבון שלך. אין שום דבר להגדיר.',
      paragraphs: [
        'מכאן התוכנית, האימונים והמשוב מהמאמן שלך יגיעו אליך ישירות.',
        ...(p.token
          ? [
            'שלב אחרון: להיכנס לאפליקציה — עם Strava, או עם קוד שנשלח למייל הזה אם אין לך Strava. יש שעון Garmin? מחברים אותו בתוך האפליקציה, כדי שהאימונים מהמאמן יגיעו לשעון.',
            'הכל עובד מהדפדפן בטלפון. אפשר גם להוסיף את מדרגות למסך הבית, אבל זה לא חובה.',
          ]
          : ['החשבון שלך במדרגות כבר קיים — האקדמיה פשוט נוספה אליו. אין שום דבר להגדיר.']),
      ],
      cta: p.token
        ? { label: 'להתחלה', href: `${APP_URL}/join/${p.token}` }
        : { label: 'לאפליקציה', href: `${APP_URL}/dashboard` },
      notes: p.token ? ['הקישור אישי — אל תעבירו אותו לאף אחד.'] : [],
    }),
  };
}

export async function notifyAcademyAccepted(p: {
  email: string; name?: string | null; token: string | null; coachName?: string | null; coachCount?: number; athleteId?: string | null; candidateId?: string | null; reminder?: boolean;
}): Promise<SendResult> {
  const built = remindered(academyAcceptedEmail(p), p.reminder);
  return sendEmail({
    template: p.reminder ? 'academy_install_reminder' : 'academy_accepted', to: p.email, fromName: ACADEMY_SENDER, replyTo: ADMIN_EMAIL,
    athleteId: p.athleteId ?? null, candidateId: p.candidateId ?? null, ...built,
  });
}

/**
 * Somebody who already trains with the academy and is not in the app yet, step 1 of the
 * flow (academy-onboarding/existing-trainee-flow.html): the details form. The app comes
 * after the manager approves (academyMoveInEmail). No coach by name — several send these.
 */
export function academyExistingFormEmail(p: { name?: string | null; url: string }): BuiltEmail {
  const who = firstName(p.name);
  return {
    subject: `${who ? `${who}, ` : ''}האקדמיה עוברת לאפליקציה — נשאר רק למלא פרטים`,
    html: renderEmail({
      eyebrow: 'האקדמיה של מדרגות',
      title: who ? `${who}, עוברים לאפליקציה` : 'עוברים לאפליקציה',
      preheader: 'כמה פרטים עליך, ואז האפליקציה. 3 דקות.',
      paragraphs: [
        'באפליקציה אפשר לראות את התוכנית כשהמאמן יפרסם אותה, לתת משוב על האימונים ולשוחח עם המאמן.',
        'לפני זה — כמה פרטים עליך, כדי שנכיר אותך טוב יותר. זה לוקח כ־3 דקות, מהטלפון או מהמחשב.',
      ],
      bodyHtml: renderJourney(0, 'signInFirst')
        + renderNextUp('הבא בתור', 'ממלאים כמה פרטים', 'אחרי זה נשלח לך את הקישור להתקנת האפליקציה.'),
      cta: { label: 'למילוי הפרטים', href: p.url },
      notes: ['הקישור אישי — אל תעבירו אותו לאף אחד.', 'שאלה? פשוט להשיב למייל הזה.'],
    }),
  };
}

export async function notifyAcademyExistingForm(p: {
  email: string; name?: string | null; url: string; candidateId: string; athleteId?: string | null; reminder?: boolean;
}): Promise<SendResult> {
  const built = remindered(academyExistingFormEmail(p), p.reminder);
  return sendEmail({
    template: p.reminder ? 'academy_existing_form_reminder' : 'academy_existing_form', to: p.email, fromName: ACADEMY_SENDER, replyTo: ADMIN_EMAIL,
    candidateId: p.candidateId, athleteId: p.athleteId ?? null, ...built,
  });
}

/**
 * The existing trainee's way in, once the manager approved their form: the academy is
 * moving into the app. Same install section as a new trainee's acceptance.
 */
export function academyMoveInEmail(p: { name?: string | null; token: string; coachName?: string | null; coachCount?: number }): BuiltEmail {
  const who = firstName(p.name);
  return {
    subject: `${who ? `${who}, ` : ''}הכל מוכן — ככה נכנסים לאפליקציה`,
    html: renderEmail({
      eyebrow: 'האקדמיה של מדרגות',
      title: who ? `${who}, הכל מוכן` : 'הכל מוכן',
      preheader: academyWayInPreheader,
      paragraphs: [
        'קיבלנו את הפרטים שלך, תודה. באפליקציה אפשר לראות את התוכנית כשהמאמן יפרסם אותה, לתת משוב על האימונים ולשוחח עם המאמן.',
      ],
      ...academyInstallBlocks(p.token),
    }),
  };
}

export async function notifyAcademyMoveIn(p: {
  email: string; name?: string | null; token: string; coachName?: string | null; coachCount?: number; athleteId?: string | null; candidateId?: string | null; reminder?: boolean;
}): Promise<SendResult> {
  const built = remindered(academyMoveInEmail(p), p.reminder);
  return sendEmail({ template: p.reminder ? 'academy_install_reminder' : 'academy_move_in', to: p.email, fromName: ACADEMY_SENDER, replyTo: ADMIN_EMAIL, athleteId: p.athleteId ?? null, candidateId: p.candidateId ?? null, ...built });
}

/**
 * Approval of a pending academy registration from the approvals list. Used to be an
 * English "connect Garmin" mail to /join/academy/{token}; it is now the same
 * "you're in" as the funnel's accept, so a trainee gets one story whichever button
 * let them in — and Strava first, since that is how everyone signs in.
 */
export async function notifyAcademyApproved(user: {
  name: string;
  email: string;
  /** Null = they have an account and are signed in: nothing to join, the button opens the app. */
  token: string | null;
  athleteId?: string | null;
}): Promise<SendResult> {
  const built = academyAcceptedEmail({ name: user.name, token: user.token });
  return sendEmail({ template: 'academy_approved', to: user.email, fromName: ACADEMY_SENDER, replyTo: ADMIN_EMAIL, athleteId: user.athleteId ?? null, ...built });
}

// ── Academy weekly report ────────────────────────────────────────────────────────

export interface AcademyReportRow {
  name: string;
  completedCount: number;
  plannedCount: number;
  completionRate: number; // 0..1
  avgScore: number | null; // 0..1; null = every workout was run with no distance, so there is nothing to average
  /**
   * Run km in the ACTIVITY week (Mon–Sun) inside the plan week — the figure the
   * trainee's watch shows. Absent → the column is not drawn.
   */
  kmWeek?: number;
  /** No week was written for them: said in words, last in the table, never 0%. */
  noPlan?: true;
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

function rateColor(rate: number): string {
  if (rate >= 0.8) return '#16794A';
  if (rate >= 0.5) return '#C25E00';
  return '#AD3838';
}

export interface AcademyWeeklyReportParams {
  /** Plan week (Sun–Sat): the compliance columns. */
  weekStart: string;
  weekEnd: string;
  /** Activity week (Mon–Sun) the km column counts; required for the column to show. */
  kmWeekStart?: string;
  kmWeekEnd?: string;
  rows: AcademyReportRow[];
  /** The same numbers by the academy's two tracks. Absent = not said. */
  tracks?: Record<'teams' | 'online' | 'unknown', { trainees: number; planned: number; done: number }>;
  /** A Sunday whose km the mail before counted too: said under the table. Only in the first mail from Sunday. */
  kmDayInBoth?: string;
  to?: string;
  idempotencyKey?: string;
}

export async function sendAcademyWeeklyReport(params: AcademyWeeklyReportParams): Promise<SendResult> {
  if (params.rows.length === 0) {
    return { ok: false, status: 'skipped', code: 'no-rows', reason: 'No athletes to report on', logId: null };
  }
  const { subject, html } = academyWeeklyReportEmail(params);
  return sendEmail({ template: 'academy_weekly_report', to: params.to || ADMIN_EMAIL, subject, html, idempotencyKey: params.idempotencyKey });
}

/** 4.10 — how the club writes a date. Pure string work, so no timezone can move it. */
const reportDay = (d: string) => { const [, m, day] = d.split('-'); return `${Number(day)}.${Number(m)}`; };

/** The subject names the week: lib/academy/report-sent.ts finds by it whether a week was mailed. */
export function academyReportSubject(weekStart: string, weekEnd: string): string {
  return `🎓 דוח אקדמיה שבועי · ${reportDay(weekStart)}–${reportDay(weekEnd)}`;
}

/**
 * The weekly report's subject + HTML, built without sending — what the cron mails
 * and what GET /api/academy/weekly-report/preview shows (dry run).
 */
export function academyWeeklyReportEmail(params: AcademyWeeklyReportParams): { subject: string; html: string } {
  const { weekStart, weekEnd, rows } = params;
  const showKm = !!params.kmWeekStart && !!params.kmWeekEnd && rows.some(r => typeof r.kmWeek === 'number');

  const fmt = reportDay;

  const totalPlanned = rows.reduce((a, r) => a + r.plannedCount, 0);
  const totalDone = rows.reduce((a, r) => a + r.completedCount, 0);
  const overall = totalPlanned ? totalDone / totalPlanned : 0;
  // Nobody had a planned workout: one line says so, in place of a percent of nothing (`academy_report_no_plan`).
  const noneLine = 'בשבוע שעבר לא היו אימונים מתוכננים באקדמיה.';

  const trackLines = params.tracks ? ([['teams', 'אקדמיה בדבוקות'], ['online', 'אקדמיה אונליין'], ['unknown', 'עוד לא נבחר']] as const)
    .map(([key, name]) => ({ name, ...params.tracks![key] })).filter((x) => x.trainees > 0)
    .map((x) => `
          <div style="color: #4F4F4F; font-size: 13px;">${x.name}: ${x.trainees} ${x.trainees === 1 ? 'מתאמן' : 'מתאמנים'} · ${x.done} מתוך ${x.planned}</div>`).join('') : '';

  // Worst first: the point of the digest is who needs a phone call.
  const cell = 'padding: 10px 8px; border-bottom: 1px solid #EFEFEF; text-align: center;';
  const tableRows = rows
    .slice()
    .sort((a, b) => Number(!!a.noPlan) - Number(!!b.noPlan) || a.completionRate - b.completionRate)
    .map(r => `
      <tr>
        <td style="${cell} text-align: right; font-weight: 700; color: #1D1E26;">${esc(r.name)}</td>
        ${r.noPlan || !totalPlanned ? `<td colspan="3" style="${cell} color: #5F5F5F;">${totalPlanned ? 'אין תוכנית לשבוע הזה' : 'לא הייתה תוכנית'}</td>` : `<td style="${cell} color: #2D2E38;">${r.completedCount}/${r.plannedCount}</td>
        <td style="${cell} font-weight: 800; color: ${rateColor(r.completionRate)};">${pct(r.completionRate)}</td>
        <td style="${cell} color: #5F5F5F;">${r.avgScore == null ? 'ללא ציון' : pct(r.avgScore)}</td>`}${showKm ? `
        <td style="${cell} color: #2D2E38;">${(r.kmWeek ?? 0).toFixed(1)}</td>` : ''}
      </tr>`)
    .join('');

  return {
    subject: academyReportSubject(weekStart, weekEnd),
    html: renderEmail({
      eyebrow: 'דוח שבועי',
      title: 'האקדמיה השבוע',
      preheader: totalPlanned ? `${pct(overall)} מהאימונים בוצעו · מי צריך שיחה.` : noneLine,
      paragraphs: [totalPlanned ? `${fmt(weekStart)} – ${fmt(weekEnd)} · מהחלש לחזק, כדי לדעת למי להתקשר.` : `${fmt(weekStart)} – ${fmt(weekEnd)} · ${noneLine}`],
      bodyHtml: `${totalPlanned ? `
        <div style="text-align: center; background: #F6F5F1; border-radius: 16px; padding: 16px; margin: 16px 0;">
          <div style="font-size: 34px; font-weight: 800; color: ${rateColor(overall)};">${pct(overall)}</div>
          <div style="color: #4F4F4F; font-size: 14px;">מהאימונים בוצעו · ${totalDone} מתוך ${totalPlanned} · ${rows.length} ${rows.length === 1 ? 'מתאמן' : 'מתאמנים'}</div>${trackLines}
        </div>` : ''}
        <table dir="rtl" style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <thead>
            <tr style="color: #5F5F5F; font-size: 12px;">
              <th style="padding: 8px; text-align: right;">מתאמן</th>
              <th style="padding: 8px;">בוצעו</th>
              <th style="padding: 8px;">ביצוע</th>
              <th style="padding: 8px;">לפי התוכנית</th>${showKm ? `
              <th style="padding: 8px;">ק״מ</th>` : ''}
            </tr>
          </thead>
          <tbody>${tableRows}</tbody>
        </table>`,
      cta: { label: 'לאקדמיה', href: openInAppHref(APP_URL, '/dashboard/academy') },
      notes: [
        ...(totalPlanned ? ['"לפי התוכנית" = כמה מיעדי המרחק, הזמן והקצב הושגו בממוצע באימונים שבוצעו.'] : []),
        // The two anchors, said out loud (CLAUDE.md "Week starts"): the plan counts
        // Sun–Sat, the km column counts the watch's Mon–Sun, so neither looks wrong
        // next to the device.
        // A km week that IS the plan week (`academy_report_sunday_week`, the preview's `week=plan`) says Sun–Sat instead.
        ...(showKm ? [`ק״מ = ריצות ${fmt(params.kmWeekStart!)}–${fmt(params.kmWeekEnd!)} (${params.kmWeekStart === weekStart ? 'שבוע ראשון–שבת' : 'שבוע שני–ראשון, כמו בשעון'}).`] : []),
        ...(showKm && params.kmDayInBoth ? [`מהדוח הזה הק״מ נספרים מיום ראשון עד שבת. בדוח הקודם הם נספרו מיום שני עד יום ראשון, ולכן הריצות של יום ראשון ${fmt(params.kmDayInBoth)} נספרו בשני הדוחות.`] : []),
      ],
    }),
  };
}

/**
 * Pushes stopped showing altogether (lib/push-deliveries): by mail, because a push about
 * it would not arrive either (Ofer 10-23: "we cannot allow it to fall on the way").
 */
export async function notifyPushDown(p: { to: string; sent: number; accepted: number; shown: number; minutes: number; day: string }): Promise<SendResult> {
  return sendEmail({
    template: 'push_down',
    idempotencyKey: dayKey('push-down', p.day),
    to: [p.to],
    subject: `התראות לא מוצגות — 0 מתוך ${p.accepted} ב־${p.minutes} הדקות האחרונות`,
    html: renderEmail({
      eyebrow: 'בריאות ההתראות',
      title: 'שום התראה לא הוצגה בטלפונים',
      preheader: `נשלחו ${p.sent}, אפל קיבלה ${p.accepted}, הוצגו ${p.shown}.`,
      paragraphs: [
        `ב־${p.minutes} הדקות האחרונות נשלחו ${p.sent} התראות, שירות ההתראות קיבל ${p.accepted}, ואף טלפון לא אישר שהציג אחת מהן.`,
        'זה בדרך כלל אומר שהשליחה עצמה שבורה (מפתחות, שירות), לא טלפון אחד.',
      ],
      cta: { label: 'לבריאות ההתראות', href: openInAppHref(APP_URL, '/dashboard/push-health') },
    }),
  });
}

// ── Technical mailbox ────────────────────────────────────────────────────────────
// Owner decision 2026-12-12: everything technical ("something is broken") also
// lands in one dedicated mailbox, separate from the club's main address (which
// stays the public contact) and from anyone's private inbox.
export const TECH_EMAIL = process.env.TECH_EMAIL || 'app@madregot.app';

export async function notifyTechProblemReport(p: {
  ticketNo: number | null;
  /** null = a content report: the mail does not say who filed it. */
  athleteName: string | null;
  category: string;
  message: string;
  appVersion?: string | null;
}): Promise<SendResult> {
  const tag = p.ticketNo ? `#${p.ticketNo} ` : '';
  return sendEmail({
    template: 'tech_problem_report',
    to: TECH_EMAIL,
    subject: p.athleteName === null ? `דיווח על תוכן ${tag}`.trim() : `דיווח תקלה ${tag}— ${p.athleteName}`,
    html: renderEmail({
      eyebrow: p.athleteName === null ? 'דיווח על תוכן' : 'דיווח תקלה',
      title: p.athleteName === null ? `${tag}דיווח על תוכן` : `${tag}${p.athleteName}`,
      preheader: p.message.slice(0, 120),
      paragraphs: [
        `סוג: ${p.category}${p.appVersion ? ` · גרסה ${p.appVersion}` : ''}`,
        p.message,
      ],
      cta: { label: 'לדיווחים', href: openInAppHref(APP_URL, '/dashboard/review') },
    }),
  });
}
