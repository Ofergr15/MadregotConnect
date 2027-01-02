import { levelName } from '@/lib/academy/bands';
import { clock } from '@/lib/join/pace';
import { cleanIntake, DISTANCE_HE } from '@/lib/join/intake';
import { esc, renderBig, renderCall, renderEmail, renderTip } from './template';

/**
 * The staff mail when somebody sends the academy form, in the design of the sign-up's
 * mail pack: the name, call and WhatsApp, their race result, a few facts, their running
 * background in their own words, and one button that opens their card.
 *
 * Deliberately NOT here (Ofer, 2026-09-30): the birth date (the age is enough),
 * medical history, height and weight, kit sizes. All of it is on the card.
 */

export interface NewApplicant {
  name: string;
  email: string;
  phone?: string | null;
  /** The form's academy_intake blob, read loosely: older forms lack fields. */
  intake?: Record<string, unknown> | null;
  existingMember?: boolean;
  /** Somebody who already trains with us (their card's source is 'existing'): not a new applicant. */
  existingTrainee?: boolean;
  /** Removed from the club before, and still removed: staff restore them first, then accept. */
  removedBefore?: boolean;
  /** The roster name of the club member this probably is: a guess by name, for a runner
   *  whose account carries a Strava placeholder address the email could never match. */
  likelyMember?: string | null;
  /** The address on their card, when the form came with another one. */
  cardEmail?: string | null;
  /** Where the button goes — the in-app link to this applicant's card. */
  href: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Whole years on `today`, or null for a missing or unreadable date. */
export function ageFrom(birthDate: unknown, today = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(birthDate));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)) age--;
  return age >= 5 && age <= 100 ? age : null;
}

/** The answer to "מה מדבר אליך יותר" as the track's name from the sign-up (`TRACK_NAME`), short enough for a push and a subject line. */
export function focusShort(focus: unknown): string {
  const f = str(focus);
  if (!f) return '';
  if (f.startsWith('רק')) return 'ONLINE';
  if (f.includes('מפגשים')) return 'TEAMS';
  return f;
}

/** An Israeli mobile as typed in the form → the wa.me number, or null. */
export function whatsappNumber(phone: unknown): string | null {
  let digits = str(phone).replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `972${digits.slice(1)}`;
  return digits.length >= 11 && digits.length <= 13 ? digits : null;
}

/** The track's own name, from the answer to "what suits you". */
export function trackName(focus: unknown): string {
  const f = str(focus);
  return f.startsWith('רק') ? 'ONLINE PERSONAL COACHING' : f.includes('מפגשים') ? 'ACADEMY TEAMS' : 'האקדמיה של מדרגות';
}

export function newApplicantSubject(p: Pick<NewApplicant, 'name' | 'intake' | 'existingTrainee'>): string {
  if (p.existingTrainee) return `הטופס מולא: ${p.name} · כבר באקדמיה`;
  const age = ageFrom(p.intake?.birthDate);
  const parts = [p.name, age ? String(age) : '', focusShort(p.intake?.focus)].filter(Boolean);
  return `בקשת הרשמה חדשה לאקדמיה: ${parts.join(' · ')}`;
}

export function renderAcademyNewApplicant(p: NewApplicant): string {
  const intake = p.intake || {};
  const age = ageFrom(intake.birthDate);
  const group = levelName(str(intake.group));
  const history = str(intake.runningHistory);
  const heard = str(intake.hearAbout) === 'אחר' ? str(intake.hearAboutOther) || 'אחר' : str(intake.hearAbout);
  const phone = str(p.phone);
  const best = cleanIntake(intake);
  const achievements = str(intake.achievements);

  const notice = p.removedBefore ? '<b>החשבון הוסר מהמועדון.</b>'
    : p.existingTrainee ? '<b>כבר באקדמיה, לא הרשמה חדשה.</b> הפרטים מולאו לקראת המעבר לאפליקציה. המאמן כבר נבחר, ונשאר רק לאשר.'
    : p.existingMember ? 'המייל הזה כבר שייך לחשבון במועדון, והחשבון לא שונה. אפשר לקשר מהכרטיס.'
    : str(p.likelyMember) ? `ייתכן שזה <b dir="ltr">${esc(str(p.likelyMember))}</b>, עם חשבון קיים במועדון (לפי השם). אפשר לאשר את ההתאמה מהכרטיס.`
    : '';

  const rows: Array<[string, string]> = [];
  if (str(intake.focus)) rows.push(['מסלול', focusShort(intake.focus)]);
  if (group) rows.push(['רמה מבוקשת', group]);
  if (age) rows.push(['גיל', String(age)]);
  if (str(intake.city)) rows.push(['עיר', str(intake.city)]);
  if (heard) rows.push(['איך הגיעו אלינו', heard]);
  rows.push(['טלפון', phone || 'לא נמסר'], ['אימייל', p.email]);
  if (str(p.cardEmail)) rows.push(['מייל אחר בכרטיס', str(p.cardEmail)]);

  const result = best?.bestDistance && best.bestSeconds
    ? renderBig('תוצאה', clock(best.bestSeconds), `${DISTANCE_HE[best.bestDistance]}${achievements.includes('בשנה האחרונה') ? ', בשנה האחרונה' : ''}`)
    : '';

  return renderEmail({
    eyebrow: trackName(intake.focus),
    title: p.name,
    lead: p.existingTrainee ? 'הטופס מולא' : 'מחכה לאישור',
    preheader: [age ? `גיל ${age}` : '', str(intake.city), focusShort(intake.focus)].filter(Boolean).join(' · ') || 'בקשה חדשה לאקדמיה',
    bandHtml: phone ? renderCall(phone, whatsappNumber(phone)) : '',
    beforeRowsHtml: (notice ? renderTip(notice, '0 0 12px') : '') + result,
    rows,
    bodyHtml: history
      ? `<div style="margin: 0 0 14px; font-size: 14px; font-weight: 700; color: #55555B;">רקע בריצה<div style="font-size: 16px; font-weight: 400; line-height: 1.6; color: #1D1E26; white-space: pre-line;">${esc(history)}</div></div>`
      : '',
    cta: { label: p.existingTrainee ? 'לאישור באפליקציה' : 'פתיחת הבקשה באפליקציה', href: p.href },
  });
}
