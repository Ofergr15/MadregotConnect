/**
 * What the management compose form SENDS, in both languages — message content, not UI
 * copy. It lives here and not in messages/ on purpose: each athlete gets the push in
 * their own language, so the Hebrew field must be Hebrew even when the admin who is
 * composing reads the app in English. The chip labels are UI and come from
 * `notificationCenter.templates.*`.
 */
export interface ComposeTemplate {
  key: 'workout' | 'race' | 'event' | 'announce' | 'academy' | 'perk' | 'photos';
  titleHe: string;
  bodyHe: string;
  titleEn: string;
  bodyEn: string;
}

export const COMPOSE_TEMPLATES: ComposeTemplate[] = [
  { key: 'workout', titleHe: 'תזכורת אימון 🏃', bodyHe: 'אימון היום — נתראה!', titleEn: 'Workout reminder 🏃', bodyEn: "Today's workout — see you there!" },
  { key: 'race', titleHe: 'מרוץ מתקרב 🏆', bodyHe: 'ההרשמה למרוץ הקרוב נפתחה — היכנסו לפרטים', titleEn: 'Upcoming race 🏆', bodyEn: 'Registration for the upcoming race is open — check the details' },
  { key: 'event', titleHe: 'אירוע חדש 📅', bodyHe: 'אירוע חדש נוסף ליומן המדרגות — היכנסו לפרטים', titleEn: 'New event 📅', bodyEn: 'A new event was added to the Madregot calendar — check it out' },
  { key: 'announce', titleHe: 'הודעה מהצוות 📣', bodyHe: 'יש לנו הודעה חשובה לכל חברי המדרגות', titleEn: 'Team announcement 📣', bodyEn: 'An important announcement for all Madregot members' },
  { key: 'academy', titleHe: 'אקדמיה 🎓', bodyHe: 'עדכון חדש באקדמיית המדרגות — היכנסו לצפייה', titleEn: 'Academy 🎓', bodyEn: 'A new update in the Madregot Academy — check it out' },
  { key: 'perk', titleHe: 'שותפות חדשה! 🎁', bodyHe: 'שותפות חדשה עם ספונסר של המדרגות נוספה — היכנסו לצפייה', titleEn: 'New partnership! 🎁', bodyEn: 'A new sponsor partnership was added — check it out' },
  { key: 'photos', titleHe: 'תמונות חדשות עלו! 📸', bodyHe: 'תמונות מהריצה האחרונה זמינות לצפייה', titleEn: 'New photos! 📸', bodyEn: 'Photos from the last run are available to view' },
];

const DAY_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const WORKOUT_HE = 'אימון';

/** The reminder for one planned workout. `name` is the plan's own name for it, if any. */
export function workoutReminder(dayOfWeek: number, name: string | null): Omit<ComposeTemplate, 'key'> {
  const workout = name || WORKOUT_HE;
  return {
    titleHe: 'תזכורת אימון 🏃',
    bodyHe: `יום ${DAY_HE[dayOfWeek]}: ${workout}`,
    titleEn: 'Workout reminder 🏃',
    bodyEn: workout,
  };
}

/** The fixed Hebrew body every survey push carries (lib/surveys.ts), for the preview. */
export const SURVEY_PUSH_BODY_HE = 'לחצו לענות על הסקר';
