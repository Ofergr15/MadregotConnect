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
export const RACE_KEEPS_DAY_MESSAGE = 'לא נשלח לשעון: ביום הזה נשאר בשעון אימון המרוץ שהצוות כתב';

/**
 * The `error` of a send that stopped because the runner's days could not be read (push-week). It is stored with the
 * delivery and the installed apps show it to the coach as it is, so it is the sentence itself. Fixed, never the
 * database's own words: those can look like a Garmin login that expired (lib/garmin/delivery-failure.ts).
 */
export const DAYS_NOT_READ_ERROR = 'לא הצלחנו לבדוק את השבוע האישי, ולכן שום אימון לא נשלח לשעון. צריך לשלוח שוב.';

/** The `error` of a send refused by lib/watch/approved.ts. The app knows it by its first words. */
export const NOT_APPROVED_ERROR = 'Not sent: this runner is not approved yet, or approval could not be checked';
export const NOT_APPROVED_MESSAGE = 'לא נשלחו אימונים לשעון: ההצטרפות למועדון עוד לא אושרה, או שלא הצלחנו לבדוק אותה.';

/** A trainee marked "monitoring only" (lib/watch/monitor-only.ts): the machine word, and what is said. Nothing went, on purpose. */
export const MONITOR_ONLY = 'monitor-only';
export const MONITOR_ONLY_MESSAGE = 'לא נשלח לשעון: פועל כאן סימון של מעקב בלבד, בלי שליחה לשעון.';
/** The mark could not be read. The `error` of the send; the installed apps show it as it is. */
export const MONITOR_NOT_READ_MESSAGE = 'לא נשלח לשעון: לא הצלחנו לבדוק אם פועל סימון של מעקב בלבד. אפשר לנסות שוב בעוד כמה דקות.';
/** The same, to the runner whose send it was: they are not told of a mark. */
export const MONITOR_NOT_READ_RUNNER = 'לא הצלחנו לבדוק, אפשר לנסות שוב';

/** In what a screen reads before a week is sent again: days that passed are left alone. An app that does not see it says they go too. */
export const PAST_DAYS_STAY = { pastDaysStay: true } as const;

/** A runner with no pack, whose week would be the club's (needs-pack.ts). The words are in refused-words.ts. */
export const CHOOSE_PACK = 'choose-pack';
