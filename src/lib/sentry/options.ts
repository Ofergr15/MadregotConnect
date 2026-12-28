import type { Breadcrumb, ErrorEvent, EventHint } from '@sentry/nextjs';
import { withoutQuotes } from '@/lib/observability/message-template';
import { isOwnHookEvent } from './own-hook';

/**
 * Shared Sentry options for client, server and edge (sentry.*.config.ts).
 * Exposure: error events, traces and logs go to Sentry EU (ingest.de). No PII:
 * nothing typed is collected, Session Replay is off, and scrubEvent strips emails,
 * names, auth headers/cookies and every request body before send.
 *
 * SDK 11 ignores `sendDefaultPii` and collects request bodies, AI prompts and answers, query
 * strings and cookies unless told not to (22.12: members' typed text could leave with a failed
 * request). `collectNothingTyped` says not to; sentryNoContent.test.ts runs the real SDK to hold it.
 */
const collectNothingTyped = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: ['user-agent', 'content-type', 'content-length'] }, response: false },
  httpBodies: [] as [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

const env = process.env.NEXT_PUBLIC_VERCEL_ENV || process.env.VERCEL_ENV || 'development';

export const sentryBase = {
  environment: env,
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || undefined,
  tracesSampleRate: env === 'production' ? 0.1 : 1.0,
  enableLogs: true,
  dataCollection: collectNothingTyped,
  // 'stream' (the SDK's default) skips beforeSendTransaction, and with it scrubEvent, on every trace.
  traceLifecycle: 'static' as const,
  beforeBreadcrumb: (b: Breadcrumb) => dropConsoleText(b),
  // The alert hook's own failure must not raise the next alert (own-hook.ts).
  beforeSend: (event: ErrorEvent, _hint: EventHint) => (isOwnHookEvent(event) ? null : scrubEvent(event)),
  beforeSendTransaction: <T extends { request?: ErrorEvent['request']; user?: ErrorEvent['user'] }>(event: T) =>
    scrubEvent(event as unknown as ErrorEvent) as unknown as T,
};

/**
 * Server logs hold runs and chat tool results, and the SDK keeps the last console lines as
 * breadcrumbs. Warnings and errors stay (they explain a failure); plain logs don't leave.
 */
export function dropConsoleText(b: Breadcrumb): Breadcrumb | null {
  if (b.category !== 'console') return b;
  if (b.level !== 'warning' && b.level !== 'error') return null;
  // `data.arguments` is the raw objects that were logged; the message already has the line.
  // A line of ours in JSON was cleaned as it was written (lib/observability/log.ts).
  return { ...b, data: undefined, ...(b.message && !b.message.startsWith('{"level":') ? { message: withoutQuotes(b.message) } : {}) };
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SENSITIVE_HEADER = /^(authorization|cookie|set-cookie|x-forwarded-for|x-real-ip|x-.*token.*|x-api-key|proxy-authorization)$/i;
const SENSITIVE_KEY = /^(email|e-?mail|name|full_?name|first_?name|last_?name|display_?name|password|token|access_?token|refresh_?token|garmin_?auth|code|ticket)$/i;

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
    // Not collected (above); dropped here too, so an SDK default can't bring it back.
    delete req.data;
    if (typeof req.query_string === 'string') req.query_string = scrubString(req.query_string);
    if (req.url) req.url = scrubString(req.url);
  }
  if (event.user) event.user = event.user.id ? { id: event.user.id } : undefined;
  if (event.message) event.message = scrubString(event.message);
  for (const ex of event.exception?.values ?? []) if (ex.value) ex.value = withoutQuotes(scrubString(ex.value)); // an error can quote what was typed, or what another service answered
  if (event.breadcrumbs) event.breadcrumbs = event.breadcrumbs.map((b) => ({
    ...b,
    message: b.message ? scrubString(b.message) : b.message,
    data: b.data ? (scrubValue(b.data) as typeof b.data) : b.data,
  }));
  if (event.extra) event.extra = scrubValue(event.extra) as typeof event.extra;
  const { spans } = event as { spans?: Array<{ data?: unknown; description?: string }> };
  for (const span of spans ?? []) {
    if (span.data) span.data = scrubValue(span.data);
    if (span.description) span.description = scrubString(span.description);
  }
  if (event.contexts) event.contexts = scrubValue(event.contexts) as typeof event.contexts;
  return event;
}
