import { classifyDeliveryFailure } from '@/lib/garmin/delivery-failure';
import { NOT_APPROVED_ERROR } from './approved';

/**
 * What a runner reads when their own send was refused. `reason` is a machine word or Garmin's own
 * text; it goes in the answer's `code`, never on their screen.
 */
export function refusedWords(reason: string): string {
  if (/[א-ת]/.test(reason)) return reason;
  if (reason === 'plan-not-read' || reason === 'athlete-not-read') return 'לא הצלחנו לקרוא את האימונים שלך, ולכן לא הכול נשלח לשעון. אפשר לנסות שוב בעוד כמה דקות.';
  if (reason === NOT_APPROVED_ERROR) return 'לא נשלחו אימונים לשעון: ההצטרפות למועדון עוד לא אושרה, או שלא הצלחנו לבדוק אותה.';
  if (classifyDeliveryFailure(reason) === 'reconnect') return 'Garmin לא קיבל את החיבור. צריך לחבר את השעון מחדש ואז לשלוח שוב.';
  return 'לא כל האימונים הגיעו לשעון. אפשר לנסות שוב בעוד כמה דקות.';
}
