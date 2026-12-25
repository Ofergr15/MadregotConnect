/**
 * "FetchEvent.respondWith received an error: no-response" (R22 ticket 137, and the
 * Safari "Load failed" family 147/126 it travels with).
 *
 * The worker answers /api and Supabase with Serwist's NetworkOnly. When the phone has
 * no network that strategy REJECTS with Serwist's own `no-response` error, the
 * respondWith promise rejects, and Safari hands the page a TypeError whose message is
 * the worker's error text rather than the usual "Load failed". The page cannot tell it
 * from a bug, the reporter's network-drop filter does not recognise it, and the worker
 * logs an uncaught `no-response` of its own.
 *
 * This plugin turns that rejection into `Response.error()`: what the network itself
 * gives for a dropped request. The page's fetch still rejects with a TypeError (the
 * spec maps an error-type response to a network error), so no caller changes
 * behaviour; only the message is the ordinary one again.
 *
 * Documents are left alone (undefined = "not mine"), so the offline page from
 * Serwist's `fallbacks` still answers a navigation. That is also why sw.ts pushes this
 * plugin AFTER constructing Serwist: Serwist only adds its fallback plugin to a
 * strategy that has no handlerDidError plugin yet, and it must run first.
 */
export type HandlerDidErrorParams = { request: Request };

export const networkErrorResponse = {
  handlerDidError: async ({ request }: HandlerDidErrorParams): Promise<Response | undefined> =>
    request.destination === 'document' || request.mode === 'navigate' ? undefined : Response.error(),
};
