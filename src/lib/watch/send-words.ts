// What a refused send says (lib/watch/send-lock.ts). On its own, so a screen can read it.

/** The machine word in an answer (`error` / `reason`). */
export const SEND_RUNNING = 'send-running';
/** The `error` of a refused PushResult. */
export const SEND_RUNNING_ERROR = 'send-running: another send for this runner and day has not finished';
export const SEND_RUNNING_MESSAGE = 'שליחה לשעון כבר רצה עכשיו. אפשר לנסות שוב בעוד כמה דקות.';
