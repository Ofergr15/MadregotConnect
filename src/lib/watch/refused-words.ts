import { classifyDeliveryFailure } from '@/lib/garmin/delivery-failure';
import { CHOOSE_PACK, MONITOR_NOT_READ_MESSAGE, MONITOR_NOT_READ_RUNNER, NOT_APPROVED_ERROR, NOT_APPROVED_MESSAGE } from './send-words';

/**
 * What a runner reads when their own send was refused. `reason` is a machine word or Garmin's own
 * text; it goes in the answer's `code`, never on their screen.
 */
export function refusedWords(reason: string): string {
  if (reason === MONITOR_NOT_READ_MESSAGE) return MONITOR_NOT_READ_RUNNER;
  if (/[א-ת]/.test(reason)) return reason;
  if (reason === 'plan-not-read' || reason === 'athlete-not-read') return 'לא הצלחנו לקרוא את האימונים שלך, ולכן לא הכול נשלח לשעון. אפשר לנסות שוב בעוד כמה דקות.';
  if (reason === CHOOSE_PACK) return 'כדי לקבל את האימונים של המועדון בשעון, צריך קודם לבחור דבוקה.';
  if (reason === NOT_APPROVED_ERROR) return NOT_APPROVED_MESSAGE;
  if (classifyDeliveryFailure(reason) === 'reconnect') return 'Garmin לא קיבל את החיבור. צריך לחבר את השעון מחדש ואז לשלוח שוב.';
  return 'לא כל האימונים נשלחו לשעון. אפשר לנסות שוב בעוד כמה דקות.';
}

/**
 * The body of a refused send. The installed apps tell a dead Garmin link by Garmin's own text in `error`, and
 * only then offer "לחבר מחדש": for that reason alone `error` stays the raw text and the sentence is `message`.
 */
export function refusedBody(reason: string): { error: string; code: string; message?: string } {
  if (classifyDeliveryFailure(reason) === 'reconnect') return { error: reason, code: reason, message: refusedWords(reason) };
  return { error: refusedWords(reason), code: reason === MONITOR_NOT_READ_MESSAGE ? 'not_read' : reason };
}
