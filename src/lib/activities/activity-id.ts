import { apiError } from '@/lib/api-error';

/**
 * A canonical UUID (8-4-4-4-12 hex). The run page's routes (/api/activities/stream,
 * /api/activities/analysis) share this one: they each had `/^[0-9a-f-]{36}$/i`, which
 * let 36 dashes (or any hex/dash soup) through to the database as an id.
 */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The 400 for a missing or malformed `activityId`, in the repo's error shape. */
export const badActivityId = (): Response => apiError(400, 'activityId (uuid) required', 'bad_request');

/**
 * The run page's success Cache-Control. Only the runner and staff may keep a copy for five
 * minutes: a teammate's view depends on what the runner chose to hide (pace, heart rate, the
 * HR line), and a cached copy would outlive a "hide" by those five minutes. Always private.
 */
export const activityCacheControl = (selfOrStaff: boolean): string =>
  selfOrStaff ? 'private, max-age=300' : 'private, max-age=0';
