import { teammateHref } from '@/lib/athletes/profile-link';

/**
 * Where the PWA sends a staff tap on a pain-report push (/coach/pain/<id>, Q-103): the runner's profile,
 * whose staff panel lists their pain reports. Anything the API refused or did not shape → the inbox.
 */
export function coachPainDestination(ok: boolean, body: unknown): string {
  const athleteId = ok ? (body as { report?: { athleteId?: unknown } } | null)?.report?.athleteId : null;
  const href = typeof athleteId === 'string' && /^[0-9a-f-]{8,}$/i.test(athleteId) ? teammateHref(athleteId) : null;
  return href ?? '/dashboard/notifications';
}
