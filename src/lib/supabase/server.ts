import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { DEFAULT_DB_TIMEOUT_MS, observedFetch } from '@/lib/supabase/observe';

/**
 * Server-side Supabase client for use in Server Components and API routes.
 *
 * Uses the service role key for admin operations, bypassing RLS policies.
 * Should only be used in trusted server-side code.
 *
 * IMPORTANT: This client has elevated privileges and can bypass Row Level Security.
 * Only use for admin operations where RLS bypass is intentional.
 *
 * @example
 * ```tsx
 * // In a Server Component
 * import { createServerClient } from '@/lib/supabase/server';
 *
 * export default async function Page() {
 *   const supabase = createServerClient();
 *   const { data } = await supabase.from('coaches').select('*');
 *   return <div>{data?.length} coaches</div>;
 * }
 * ```
 *
 * @example
 * ```tsx
 * // In an API Route
 * import { createServerClient } from '@/lib/supabase/server';
 *
 * export async function POST(request: Request) {
 *   const supabase = createServerClient();
 *   const { data, error } = await supabase.from('athletes').insert({ ... });
 *   return Response.json({ data, error });
 * }
 * ```
 */
export interface ServerClientOptions {
  /**
   * Opt a route OUT of the default `cache: 'no-store'` behavior by tagging the
   * underlying `fetch()` calls with Next.js's Data Cache `next.revalidate`
   * instead. Only pass this for routes that have a genuinely tolerable
   * staleness window — everything else must stay real-time (the default).
   *
   * Note: this only has an effect on GET queries (e.g. `.select()`), since
   * Next's fetch cache does not apply to non-GET requests (insert/update/etc).
   */
  revalidateSeconds?: number;
  /**
   * Next Data Cache tags for those same GET queries, so a write path can purge
   * them the moment the data changes instead of leaving readers on a stale copy
   * for the whole `revalidateSeconds` window. Only meaningful alongside it.
   */
  cacheTags?: string[];
  /**
   * Per-call timeout for database calls, in ms (lib/supabase/observe.ts). Default
   * DEFAULT_DB_TIMEOUT_MS, or SUPABASE_DB_TIMEOUT_MS when set; 0 turns it off. Not
   * applied with `revalidateSeconds`, so a Data Cache read is never given an abort signal.
   */
  timeoutMs?: number;
  /**
   * Reads give up after SHORT_READ_MS; writes and rpc keep the time above. For a job that lives 60 s, and ONLY for a read
   * whose failure is seen as one: it waits for the next run, is given back, or costs no more than a badge.
   * Not for a read whose failure sends anyway or reads as "not sent yet": a short wait would make that more likely.
   */
  shortReads?: boolean;
}

/** DB_SHORT_READ_MS on the server changes it (whole, 1000 or more; anything else is not used); 30000 is how it was. */
const SHORT_READ_MS = 8_000;
const shortReadMs = () => {
  const env = Number(process.env.DB_SHORT_READ_MS);
  return Number.isInteger(env) && env >= 1000 ? env : SHORT_READ_MS;
};

function dbTimeoutMs(options?: ServerClientOptions): number {
  if (options?.revalidateSeconds !== undefined) return 0;
  if (options?.timeoutMs !== undefined) return options.timeoutMs;
  const raw = process.env.SUPABASE_DB_TIMEOUT_MS;
  const env = raw ? Number(raw) : NaN;
  return Number.isFinite(env) && env >= 0 ? env : DEFAULT_DB_TIMEOUT_MS;
}

export function createServerClient(options?: ServerClientOptions) {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      global: {
        // Every database call is watched (failed reads, the silent 1000-row cap) and
        // timed out — lib/supabase/observe.ts. The answer each call returns is unchanged.
        fetch: observedFetch((url, fetchOptions = {}) => {
          if (options?.revalidateSeconds !== undefined) {
            return fetch(url, {
              ...fetchOptions,
              next: {
                revalidate: options.revalidateSeconds,
                ...(options.cacheTags?.length ? { tags: options.cacheTags } : {}),
              },
            });
          }
          return fetch(url, { ...fetchOptions, cache: 'no-store' });
        }, { timeoutMs: dbTimeoutMs(options), ...(options?.shortReads ? { readTimeoutMs: shortReadMs() } : {}) }),
      },
    }
  );
}

/**
 * Server-side Supabase client that respects user sessions from cookies.
 *
 * Uses the anon key but reads the user's session from cookies.
 * Respects RLS policies based on the authenticated user.
 *
 * Use this when you want to respect RLS and user permissions in Server Components.
 *
 * @example
 * ```tsx
 * import { createServerClientWithAuth } from '@/lib/supabase/server';
 *
 * export default async function CoachDashboard() {
 *   const supabase = await createServerClientWithAuth();
 *   // This query will only return data the authenticated user can access
 *   const { data } = await supabase.from('athletes').select('*');
 *   return <AthleteList athletes={data} />;
 * }
 * ```
 */
export async function createServerClientWithAuth() {
  const cookieStore = await cookies();

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: {
        cookie: cookieStore.toString(),
      },
    },
  });
}
