import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { clearReturned, returnedTo } from '@/lib/access/drafts';
import { featureKnown } from '@/lib/features/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * What the signed-in person sent for approval and got back (lib/access/drafts `returnDraft`), to correct and send again.
 *   GET                          -> { returned: [{ id, kind, path, body, title, at, returnedAt, reason }] }, newest first
 *   POST { id, action: 'clear' } -> { ok }   done with it (sent again, or not wanted)
 * Only their own, for everybody: an approver does not see here what others got back. Who refused it is not said.
 * `native_draft_returned` off for them = an empty list, and nothing is changed. Not known = 503.
 */
type Caller = { denied: Response } | { denied: null; me: string | null; db: ReturnType<typeof createServerClient> };

/** `me` = whose list it is; null = there is none for them here. */
async function caller(request: Request): Promise<Caller> {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth) };
  const me = auth.user.athleteId;
  const db = createServerClient();
  // Somebody else's unpublished words: not for whoever looks at the app as them.
  if (!me || auth.user.viewingAsBy) return { denied: null, me: null, db };
  const on = await featureKnown('native_draft_returned', me, db);
  if (on === null) return { denied: NextResponse.json({ error: 'Unavailable', code: 'unavailable' }, { status: 503 }) };
  return { denied: null, me: on ? me : null, db };
}

export async function GET(request: Request) {
  const o = await caller(request);
  if (o.denied) return o.denied;
  if (!o.me) return NextResponse.json({ returned: [] });
  try {
    const list = await returnedTo(o.db, o.me);
    return NextResponse.json({
      returned: list.map(({ id, kind, path, body, title, at, returnedAt, reason }) => ({ id, kind, path, body, title, at, returnedAt, reason })),
    });
  } catch (err) {
    console.error('[content/drafts/mine] not read:', errorCode(err));
    return NextResponse.json({ error: 'Unavailable', code: 'unavailable' }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const o = await caller(request);
  if (o.denied) return o.denied;
  if (!o.me) return NextResponse.json({ error: 'Not available', code: 'forbidden' }, { status: 403 });
  const b = (await request.json().catch(() => null)) as { id?: unknown; action?: unknown } | null;
  if (typeof b?.id !== 'string' || !b.id || b.action !== 'clear') return NextResponse.json({ error: 'id and action', code: 'bad_request' }, { status: 400 });
  try {
    await clearReturned(o.db, o.me, b.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[content/drafts/mine] not saved:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save', code: 'internal' }, { status: 500 });
  }
}
