import { createServerClient } from '@/lib/supabase/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { routeReportHook } from '@/lib/sentry/route-report-hook';
import { createErrorGrouper, fromConsoleArgs, type ErrorGroupWriter } from './error-groups';

/**
 * Wires error grouping into the running server (task 261). Called once from
 * src/instrumentation.ts on the Node runtime:
 *  - wraps console.error so every server error line is also counted in its group
 *    (the line itself is printed exactly as before);
 *
 * Off unless production with a service key, and `ERROR_GROUPING=off` switches it off
 * without a deploy of code. Before migration 397 the first write answers "table
 * missing" and the grouper switches itself off for that instance.
 */

const MISSING_FN = new Set(['PGRST202', '42883']);

export const dbWriter: ErrorGroupWriter = async (rows) => {
  const { error } = await createServerClient().rpc('record_server_errors', { p_rows: rows });
  if (!error) return 'ok';
  if (isMissingTable(error) || MISSING_FN.has((error as { code?: string }).code ?? '')) return 'missing';
  return 'failed';
};

export function errorGroupingEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.ERROR_GROUPING === 'off') return false;
  if (env.ERROR_GROUPING === 'on') return !!env.SUPABASE_SERVICE_ROLE_KEY;
  return env.NODE_ENV === 'production' && !env.VITEST && !!env.SUPABASE_SERVICE_ROLE_KEY && !!env.NEXT_PUBLIC_SUPABASE_URL;
}

type Grouper = ReturnType<typeof createErrorGrouper>;
const INSTALLED = Symbol.for('madregot.errorGrouping');

/**
 * Wrap `target.error`. Re-entrancy safe: anything logged while capturing (the
 * Supabase client's own console.error, say) is printed and not counted again.
 */
export function installErrorGrouping(target: Console = console, write: ErrorGroupWriter = dbWriter): Grouper {
  const holder = target as Console & { [INSTALLED]?: Grouper };
  if (holder[INSTALLED]) return holder[INSTALLED]!;
  const g = createErrorGrouper(write);
  const original = target.error.bind(target);
  let busy = false;
  target.error = (...args: unknown[]) => {
    original(...args);
    if (busy) return;
    busy = true;
    try { g.capture(fromConsoleArgs(args, routeReportHook()?.behind(args))); } catch { /* never break logging */ } finally { busy = false; }
  };
  holder[INSTALLED] = g;
  return g;
}
