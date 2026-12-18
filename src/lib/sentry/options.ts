import type { ErrorEvent, EventHint } from '@sentry/nextjs';
import { clientPlatform } from '@/lib/client-platform';

/**
 * Shared Sentry options for client, server and edge (sentry.*.config.ts).
 * Exposure: error events, traces and logs go to Sentry EU (ingest.de). No PII:
 * sendDefaultPii is off, Session Replay is off, and scrubEvent strips emails,
 * names, auth headers/cookies, and the bodies of auth routes before send.
 */
const env = process.env.NEXT_PUBLIC_VERCEL_ENV || process.env.VERCEL_ENV || 'development';

export const sentryBase = {
  environment: env,
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || undefined,
  tracesSampleRate: env === 'production' ? 0.1 : 1.0,
  enableLogs: true,
  sendDefaultPii: false,
  beforeSend: (event: ErrorEvent, _hint: EventHint) => scrubEvent(tagPlatform(event)),
  beforeSendTransaction: <T extends { request?: ErrorEvent['request']; user?: ErrorEvent['user'] }>(event: T) =>
    scrubEvent(event as unknown as ErrorEvent) as unknown as T,
};

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SENSITIVE_HEADER = /^(authorization|cookie|set-cookie|x-forwarded-for|x-real-ip|x-.*token.*|x-api-key|proxy-authorization)$/i;
const SENSITIVE_KEY = /^(email|e-?mail|name|full_?name|first_?name|last_?name|display_?name|password|token|access_?token|refresh_?token|garmin_?auth|code|ticket)$/i;
// Bodies of these paths are never sent, whatever they contain.
const AUTH_PATH = /\/api\/(auth|admin\/login|garmin\/(authenticate|ticket-auth)|athletes\/connect|join|account)\b/;

/**
 * Q-197: every SERVER event carries a `platform` tag (ios-app / pwa / web / unknown), read off the request
 * the SDK attached (User-Agent + x-display-mode, lib/client-platform.ts). This is the request-level catch-all:
 * the 5xx a route answers itself (capture-5xx.ts) has no request in hand, onRequestError sets it directly.
 * Runs before scrubEvent, and reads only those two headers. Browser events are left alone: a browser's own
 * User-Agent can't tell the PWA from a tab, and a wrong tag is worse than none.
 */
export function tagPlatform(event: ErrorEvent): ErrorEvent {
  try {
    if (typeof window !== 'undefined' || event.tags?.platform) return event;
    const headers = event.request?.headers;
    if (!headers) return event;
    event.tags = { ...event.tags, platform: clientPlatform({ headers }) };
  } catch {
    // Tagging must never cost the event.
  }
  return event;
}

export function scrubString(s: string): string {
  return s.replace(EMAIL_RE, '[email]');
}

function scrubValue(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return scrubString(v);
  if (!v || typeof v !== 'object' || depth > 6) return v;
  if (Array.isArray(v)) return v.map((x) => scrubValue(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY.test(k) ? '[scrubbed]' : scrubValue(val, depth + 1);
  }
  return out;
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const req = event.request;
  if (req) {
    if (req.headers) {
      for (const h of Object.keys(req.headers)) if (SENSITIVE_HEADER.test(h)) req.headers[h] = '[scrubbed]';
    }
    delete req.cookies;
    if (req.url && AUTH_PATH.test(req.url)) delete req.data;
    else if (req.data !== undefined) req.data = scrubValue(req.data);
    if (typeof req.query_string === 'string') req.query_string = scrubString(req.query_string);
    if (req.url) req.url = scrubString(req.url);
  }
  if (event.user) event.user = event.user.id ? { id: event.user.id } : undefined;
  if (event.message) event.message = scrubString(event.message);
  for (const ex of event.exception?.values ?? []) if (ex.value) ex.value = scrubString(ex.value);
  if (event.breadcrumbs) event.breadcrumbs = event.breadcrumbs.map((b) => ({
    ...b,
    message: b.message ? scrubString(b.message) : b.message,
    data: b.data ? (scrubValue(b.data) as typeof b.data) : b.data,
  }));
  if (event.extra) event.extra = scrubValue(event.extra) as typeof event.extra;
  if (event.contexts) event.contexts = scrubValue(event.contexts) as typeof event.contexts;
  return event;
}
