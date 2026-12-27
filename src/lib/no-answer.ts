/**
 * A request that ended with no answer: nothing came back (0), or a gateway gave up waiting (408, 502, 504). The work may
 * have been done, so a send is never called "failed" then, and is not offered again as if nothing happened.
 */
export function isNoAnswer(status: number): boolean {
  return status === 0 || status === 408 || status === 502 || status === 504;
}

/**
 * The same once the body was read. Some routes use 502 for an answer of their own ("Garmin refused"): a body with an
 * text `error` is an answer (a gateway's own JSON has an object there). A 200 whose body never arrived is not.
 */
export function gotNoAnswer(res: Pick<Response, 'ok' | 'status'>, body: unknown): boolean {
  if (res.ok) return body == null;
  return isNoAnswer(res.status) && typeof (body as { error?: unknown } | null)?.error !== 'string';
}
