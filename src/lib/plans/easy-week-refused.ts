import type { EasyWeekRefused } from './easy-week-server';

/** What staff read when a change of an easy week was refused, and its status: on the runner's page and on the page of several. */
export const EASY_REFUSED: Record<EasyWeekRefused['code'], [number, string]> = {
  already_on: [409, 'כבר יש שבוע קל.'],
  not_on: [409, 'אין עכשיו שבוע קל.'],
  has_personal: [409, 'כבר כתוב שם אימון אישי, והוא לא נמחק מכאן. אפשר לבחור התחלה אחרת או מספר שבועות אחר.'],
  watch_busy: [409, 'שליחה אחרת לשעון עוד לא הסתיימה. אפשר לנסות שוב בעוד רגע.'],
  busy: [409, 'פעולה אחרת על השבוע הקל עוד לא הסתיימה. אפשר לנסות שוב בעוד רגע.'],
  week_closed: [409, 'אי אפשר לשנות מכאן את השבוע הזה.'],
  watch_not_cleared: [502, 'הריצות הקלות עוד בשעון, כי Garmin לא ענה. החזרה לא נעשתה, ואפשר לנסות שוב.'],
};
