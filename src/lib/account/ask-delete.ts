import { requestLine } from '@/lib/account/request-line';

/**
 * The website's "delete my account" button. It asks where the app asks (POST /api/account/delete-request), so there is one
 * list of requests, one open request per member and one set of days. Nothing is deleted by it.
 *
 * An account that route can't take (no athletes row, or its table is missing) asks as before, with a report to the team.
 * Any other refusal is a failed send: it is never sent a second way, or the club would have it twice.
 */
export type AskDelete = { state: 'sent' } | { state: 'already'; since: string | null } | { state: 'reported' } | { state: 'error' };

/** The answers of the route that mean "not here", not "failed". */
const NOT_HERE = ['no_athlete', 'not_ready'];

export async function askDelete(headers: Record<string, string>, athleteId: string | null): Promise<AskDelete> {
  try {
    const res = await fetch('/api/account/delete-request', { method: 'POST', headers, body: '{}' });
    const body = (await res.json().catch(() => null)) as { request?: { createdAt?: string } | null; already?: boolean; code?: string } | null;
    if (res.ok && body?.request) return body.already ? { state: 'already', since: body.request.createdAt ?? null } : { state: 'sent' };
    if (res.ok || !NOT_HERE.includes(body?.code ?? '')) return { state: 'error' };
    const report = await fetch('/api/feedback', {
      method: 'POST',
      headers,
      body: JSON.stringify(requestLine(athleteId)),
    });
    return { state: report.ok ? 'reported' : 'error' };
  } catch {
    return { state: 'error' };
  }
}
