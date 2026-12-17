/**
 * What the notification composer (components/NotificationCenter.tsx) pre-fills and sends.
 *
 * This is message CONTENT, not UI copy, so it is not in messages/*.json: every broadcast
 * carries a Hebrew and an English version and each athlete gets their own language. Picking
 * these by the admin's UI locale would put English into the Hebrew push. The labels around
 * them are UI copy and live in `notificationCenter.*`.
 */

export interface BroadcastTemplate {
  titleHe: string;
  bodyHe: string;
  titleEn: string;
  bodyEn: string;
}

export type BroadcastTemplateKey = 'workout' | 'race' | 'event' | 'announce' | 'academy' | 'perk' | 'photos';

export const BROADCAST_TEMPLATES: Record<BroadcastTemplateKey, BroadcastTemplate> = {
  workout: { titleHe: 'תזכורת אימון 🏃', bodyHe: 'אימון היום — נתראה!', titleEn: 'Workout reminder 🏃', bodyEn: "Today's workout — see you there!" },
  race: { titleHe: 'מרוץ מתקרב 🏆', bodyHe: 'ההרשמה למרוץ הקרוב נפתחה — היכנסו לפרטים', titleEn: 'Upcoming race 🏆', bodyEn: 'Registration for the upcoming race is open — check the details' },
  event: { titleHe: 'אירוע חדש 📅', bodyHe: 'אירוע חדש נוסף ליומן המדרגות — היכנסו לפרטים', titleEn: 'New event 📅', bodyEn: 'A new event was added to the Madregot calendar — check it out' },
  announce: { titleHe: 'הודעה מהצוות 📣', bodyHe: 'יש לנו הודעה חשובה לכל חברי המדרגות', titleEn: 'Team announcement 📣', bodyEn: 'An important announcement for all Madregot members' },
  academy: { titleHe: 'אקדמיה 🎓', bodyHe: 'עדכון חדש באקדמיית המדרגות — היכנסו לצפייה', titleEn: 'Academy 🎓', bodyEn: 'A new update in the Madregot Academy — check it out' },
  perk: { titleHe: 'שותפות חדשה! 🎁', bodyHe: 'שותפות חדשה עם ספונסר של המדרגות נוספה — היכנסו לצפייה', titleEn: 'New partnership! 🎁', bodyEn: 'A new sponsor partnership was added — check it out' },
  photos: { titleHe: 'תמונות חדשות עלו! 📸', bodyHe: 'תמונות מהריצה האחרונה זמינות לצפייה', titleEn: 'New photos! 📸', bodyEn: 'Photos from the last run are available to view' },
};

const DAYS_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

/** The one-tap reminder for a plan day (0 = Sunday). A day with no name of its own is "אימון". */
export function workoutReminder(dayOfWeek: number, workoutName: string): BroadcastTemplate {
  const { titleHe, titleEn } = BROADCAST_TEMPLATES.workout;
  const name = workoutName || 'אימון';
  return { titleHe, bodyHe: `יום ${DAYS_HE[dayOfWeek]}: ${name}`, titleEn, bodyEn: name };
}

/**
 * The fixed body under a survey's question, for the composer's preview of the Hebrew push.
 * Same text as SURVEY_PROMPT_BODY.he in ./copy (pinned by notificationCenterI18n.test.tsx);
 * kept here so the client bundle doesn't pull in every push's copy.
 */
export const SURVEY_PREVIEW_BODY_HE = 'לחצו לענות על הסקר';
