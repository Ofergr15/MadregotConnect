// What a refused send says (lib/watch/send-lock.ts). On its own, so a screen can read it.

/** The machine word in an answer (`error` / `reason`). */
export const SEND_RUNNING = 'send-running';
/** The `error` of a refused PushResult. */
export const SEND_RUNNING_ERROR = 'send-running: another send for this runner and day has not finished';
export const SEND_RUNNING_MESSAGE = 'שליחה לשעון כבר רצה עכשיו. אפשר לנסות שוב בעוד כמה דקות.';

/** A send where every day is kept by a race written for the runner (push-week `nothingSent`): nothing went, so it is never "sent". */
export const RACE_KEEPS_DAY = 'nothing-to-send';
/** Beside it in an answer (`kept`): it was the race, not a day that passed or was run. The app picks its words by this. */
export const KEPT_BY_RACE = 'race';
export const RACE_KEEPS_DAY_MESSAGE = 'לא נשלח לשעון: ביום הזה נשאר בשעון אימון המרוץ שהצוות כתב לרץ';
