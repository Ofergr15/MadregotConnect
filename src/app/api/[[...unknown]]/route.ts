import { NextResponse } from 'next/server';

/**
 * Any /api path that no other route answers: 404 `{ error: 'not_found' }`, whatever the method and whoever asks.
 *
 * Without it such a request fell through to the web app's own not-found page (app/not-found.tsx, 724 KB of
 * HTML), and with an Authorization header that page came back from the live server as a 200. The phone app
 * read that 200 as "done": a write to a path the server does not have looked saved.
 *
 * It is the least specific pattern there is, so every real route, static or dynamic, wins over it, and a
 * method a real route does not export is still that route's own 405 (src/__tests__/unknownApiRoute.test.ts
 * walks the tree). Reads nothing and needs no session. No `code` on purpose: the app takes `code: not_found`
 * on a delete as "already deleted", and here nothing is known about the thing itself.
 */
export const dynamic = 'force-dynamic';

const notFound = () => NextResponse.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });

export {
  notFound as GET,
  notFound as HEAD,
  notFound as POST,
  notFound as PUT,
  notFound as PATCH,
  notFound as DELETE,
  notFound as OPTIONS,
};
