import { errorFields, isNetworkError } from '@/lib/observability/log';

/**
 * A cron run's stages, each on its own: one that throws is recorded and the next one runs.
 *
 * `stopped` names them, so the route can still answer 500 and the run counts as failed (lib/sentry/cron.ts).
 * Of the error only its kind, its code and where it happened are kept. Its text is not: an error may quote the
 * answer it could not use (a page that is not JSON, a push service's reply).
 */
export function cronStages(fail: (step: string, err: unknown) => void) {
  const stopped: string[] = [];
  return {
    stopped: stopped as readonly string[],
    /** `name`: a function when the stage has parts, asked for the one it stopped in. */
    async stage(name: string | (() => string), run: () => Promise<void>): Promise<void> {
      try { await run(); } catch (err) {
        const step = typeof name === 'function' ? name() : name;
        stopped.push(step);
        fail(`stage stopped: ${step}`, withoutText(err));
      }
    },
  };
}

/** The same error with its text taken out. */
export function withoutText(err: unknown): Error {
  const { errorName, code } = errorFields(err);
  const out = Object.assign(new Error('text left out'), code ? { code } : {});
  out.name = errorName;
  out.stack = err instanceof Error && !isNetworkError(err) ? framesAfterText(err) : undefined;
  return out;
}

/** A stack starts with the text, which may have lines of its own: only what comes after it. */
function framesAfterText({ message, stack }: Error): string | undefined {
  if (!stack || !message) return stack;
  const at = stack.indexOf(message);
  return at < 0 ? undefined : stack.slice(at + message.length);
}
