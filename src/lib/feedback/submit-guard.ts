/**
 * POST /api/feedback — the limits and the additive fields the native bug report
 * (round 17, flag `native_bug_report`) needs, kept pure so a test can pin them.
 *
 * ── WHAT IS ADDED, AND WHY EACH IS ADDITIVE ─────────────────────────────────
 * The route already takes message + category + image + context, and the PWA
 * keeps sending exactly that. The native sheet adds three optional fields:
 *
 *  - `type`  bug | improvement | idea → a category when none is sent. Ideas file
 *            as `feature_request`, so they land in the panel's "ideas" drawer
 *            (lifecycle.ts) with every staff label already in place; the exact
 *            word the reporter picked travels in `context.reportType`.
 *  - `screen` the screen the report is about → `context.page` when the context
 *            doesn't already carry one (the PWA's own breadcrumb wins).
 *  - `client_id` an id the phone mints once per report and resends on every
 *            retry. Stored as `context.clientId`; a second POST with the same id
 *            from the same athlete inside DEDUPE_WINDOW_MS answers the first
 *            report's success instead of filing it twice. No migration: it rides
 *            in `context` (migration 093), and with 093 unapplied there is simply
 *            no dedupe — the report is still saved.
 *
 * And four limits every caller gets, each one a ceiling no real report reaches:
 * message length, image type (a data URL of a raster image — never SVG, which is
 * markup), context size, and reports per athlete per hour.
 */

/** The longest report the route stores. The native sheet caps its field at the same number. */
export const FEEDBACK_MESSAGE_MAX = 4000;

/** `image` is a base64 data URL in a TEXT column; the clients downscale to ~1280 px JPEG well under this. */
export const FEEDBACK_IMAGE_MAX_CHARS = 2_000_000;

/** Raster screenshots only. SVG is excluded on purpose: it is markup, and the staff sheet renders the URL. */
export const FEEDBACK_IMAGE_DATA_URL = /^data:image\/(jpeg|png|webp|heic|heif|gif);base64,/;

/** The diagnostics blob: page, version, device, viewport — a few hundred characters in practice. */
export const FEEDBACK_CONTEXT_MAX_CHARS = 8000;

/** Reports per athlete per rolling hour. A burst above this is a loop, not a reporter. */
export const FEEDBACK_PER_HOUR = 10;
export const FEEDBACK_HOUR_MS = 60 * 60 * 1000;

/** How far back a `client_id` is looked for. Longer than the phone keeps an unsent report (7 days). */
export const DEDUPE_WINDOW_MS = 14 * 24 * FEEDBACK_HOUR_MS;

export const REPORT_TYPES = ['bug', 'improvement', 'idea'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

const TYPE_CATEGORY: Record<ReportType, string> = {
  bug: 'bug_report',
  improvement: 'feature_request',
  idea: 'feature_request',
};

/** The id the phone mints per report: a UUID or anything of that shape. */
export const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** The category to store: the one sent, else the one the type maps to, else `general` (as before). */
export function categoryFor(category: string | null | undefined, type: ReportType | null | undefined): string {
  if (category) return category;
  if (type) return TYPE_CATEGORY[type];
  return 'general';
}

export type ImageCheck = 'ok' | 'too-large' | 'unsupported-type';

export function checkImage(image: string | null | undefined): ImageCheck {
  if (typeof image !== 'string' || image === '') return 'ok';
  if (image.length > FEEDBACK_IMAGE_MAX_CHARS) return 'too-large';
  if (!FEEDBACK_IMAGE_DATA_URL.test(image)) return 'unsupported-type';
  return 'ok';
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The context to store. Unchanged when there is nothing to add (the PWA's exact
 * blob, byte for byte); otherwise the additions are merged in without
 * overwriting anything the client already said. A non-object context is left
 * alone — there is nowhere to merge into, and the report matters more.
 */
export function mergeContext(
  context: unknown,
  add: { type?: ReportType | null; screen?: string | null; clientId?: string | null },
): unknown {
  const extra: Record<string, string> = {};
  if (add.type) extra.reportType = add.type;
  if (add.screen) extra.page = add.screen;
  if (add.clientId) extra.clientId = add.clientId;
  if (Object.keys(extra).length === 0) return context;
  if (context == null) return extra;
  if (!isPlainObject(context)) return context;
  const merged: Record<string, unknown> = { ...context };
  for (const [k, v] of Object.entries(extra)) if (merged[k] == null || merged[k] === '') merged[k] = v;
  return merged;
}

export function contextTooLarge(context: unknown): boolean {
  if (context == null) return false;
  try {
    return JSON.stringify(context).length > FEEDBACK_CONTEXT_MAX_CHARS;
  } catch {
    return true;
  }
}

export interface RecentReport {
  id: string;
  created_at: string | null;
  context?: unknown;
}

/** The report this client id already filed, if any. */
export function findDuplicate(recent: RecentReport[], clientId: string | null | undefined): RecentReport | null {
  if (!clientId) return null;
  return recent.find((r) => isPlainObject(r.context) && r.context.clientId === clientId) ?? null;
}

/** Whether one more report would exceed the hourly ceiling, and when the oldest in the window ages out. */
export function rateLimit(recent: RecentReport[], now = Date.now()): { limited: boolean; retryAfterSec: number } {
  const inHour = recent
    .map((r) => (r.created_at ? Date.parse(r.created_at) : NaN))
    .filter((t) => Number.isFinite(t) && now - t < FEEDBACK_HOUR_MS && t <= now)
    .sort((a, b) => a - b);
  if (inHour.length < FEEDBACK_PER_HOUR) return { limited: false, retryAfterSec: 0 };
  const oldest = inHour[inHour.length - FEEDBACK_PER_HOUR];
  return { limited: true, retryAfterSec: Math.max(1, Math.ceil((oldest + FEEDBACK_HOUR_MS - now) / 1000)) };
}
