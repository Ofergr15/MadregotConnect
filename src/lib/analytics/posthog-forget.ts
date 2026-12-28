/**
 * Asks PostHog to remove a person, their events and their session recordings, by distinct id. Only a member's own full deletion
 * calls it (lib/account/self-delete, with `everything`), never a removal by staff.
 *
 * Needs `POSTHOG_ERASE_API_KEY`: a personal API key with the scope `person:write`. Not set (the default) = nothing is sent. It never
 * falls back to POSTHOG_PERSONAL_API_KEY, which only reads (./posthog-server). Host and project are the ones used there.
 *
 * POST /api/projects/:id/persons/bulk_delete/ { distinct_ids, delete_events, delete_recordings } → 202
 * (https://posthog.com/docs/privacy/data-storage). PostHog deletes in the background: 'requested' means that it took the request.
 * A 202 can still list people it did not delete (`deletion_errors`), and that is 'failed'. Ids it does not know are not an error.
 *
 * Never throws and never waits longer than `timeoutMs`. The answer's body and the key are not logged.
 */

const DEFAULT_HOST = 'https://eu.posthog.com';
const DEFAULT_PROJECT = '109306';
export const FORGET_TIMEOUT_MS = 5_000;

export interface ForgetReport {
  outcome: 'skipped' | 'requested' | 'failed';
  /** How many people PostHog has under these ids, when it said so. 0 = it took the request and there was nobody. */
  personsFound?: number;
}

export async function forgetAnalyticsPerson(distinctIds: string[], timeoutMs = FORGET_TIMEOUT_MS): Promise<ForgetReport> {
  const key = process.env.POSTHOG_ERASE_API_KEY?.trim();
  const ids = [...new Set(distinctIds.filter(Boolean))];
  if (!key || !ids.length) return { outcome: 'skipped' };
  const fail = (why: string): ForgetReport => {
    console.error(`[analytics] erase not accepted (${why}) for ${ids.join(', ')}`); // ids only, never a name
    return { outcome: 'failed' };
  };
  if (timeoutMs <= 0) return fail('no time left');

  const host = process.env.POSTHOG_API_HOST || DEFAULT_HOST;
  const project = process.env.POSTHOG_PROJECT_ID || DEFAULT_PROJECT;
  try {
    const res = await fetch(`${host}/api/projects/${project}/persons/bulk_delete/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ distinct_ids: ids, delete_events: true, delete_recordings: true }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
    if (!res.ok) return fail(`status ${res.status}`);
    const body = (await res.json()) as { persons_found?: unknown; deletion_errors?: unknown[] } | null;
    if (body?.deletion_errors?.length) return fail(`${body.deletion_errors.length} not deleted`);
    return { outcome: 'requested', ...(typeof body?.persons_found === 'number' ? { personsFound: body.persons_found } : {}) };
  } catch (e) {
    return fail((e as Error)?.name === 'TimeoutError' ? 'timeout' : 'no answer');
  }
}
