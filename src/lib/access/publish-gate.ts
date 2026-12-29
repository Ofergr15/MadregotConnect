import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession, type SessionUser } from '@/lib/auth-session';
import { levelsFor, readGrants, type ContentKind } from '@/lib/access/grants';
import { APPROVER_NOT_READ, isApproval, MAY_NOT_APPROVE } from '@/lib/access/approving';
import { addDraft, type DraftPath } from '@/lib/access/drafts';
import { notifyAthlete } from '@/lib/push';
import { draftRequestCopy } from '@/lib/notifications/catalog';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';

/**
 * The gate of a Content publish route (lib/access/grants + drafts). The route's own rule
 * from before grants (`legacy`) still publishes, exactly as it did; level 3 publishes
 * too; level 2 keeps the request as a draft for an admin (answered here: { draft: true })
 * and tells the club owner; anything else is refused.
 */
export async function publishGate(request: Request, kind: ContentKind, path: DraftPath, legacy: (u: SessionUser) => boolean,
  /** A request that could never be published: told now, instead of being kept as a draft an admin then can't approve. */
  refuse?: (body: unknown, user: SessionUser) => Response | null | Promise<Response | null>): Promise<
  { denied: Response; user?: undefined } | { denied: null; user: SessionUser }
> {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth) };
  const user = auth.user;
  if (legacy(user)) return { denied: null, user };
  const db = createServerClient();
  const approval = isApproval(request);
  let grants: Awaited<ReturnType<typeof readGrants>> = {};
  try {
    if (user.athleteId) grants = await readGrants(db, { orThrow: approval });
  } catch (err) {
    console.error('[publish-gate] the approver\'s grants were not read:', errorCode(err));
    return { denied: NextResponse.json(APPROVER_NOT_READ, { status: 409 }) };
  }
  const grant = user.athleteId ? grants[user.athleteId] : undefined;
  const level = levelsFor({ role: 'runner' }, grant)[kind];
  if (level >= 3) return { denied: null, user };
  // Approving somebody's draft: it is published or it waits as it was, never kept a second time.
  if (approval) return { denied: NextResponse.json(MAY_NOT_APPROVE, { status: 403 }) };
  if (level !== 2) return { denied: NextResponse.json({ error: 'Not authorized.' }, { status: 403 }) };

  const body = await request.clone().json().catch(() => null);
  const refused = await refuse?.(body, user);
  if (refused) return { denied: refused };
  const { data: me } = user.athleteId ? await db.from('athletes').select('name').eq('id', user.athleteId).maybeSingle() : { data: null };
  const byName = (me as { name?: string } | null)?.name ?? user.email ?? null;
  let draft: Awaited<ReturnType<typeof addDraft>>;
  try {
    draft = await addDraft(db, { kind, path, body, byId: user.athleteId ?? null, byName });
  } catch (err) {
    // 429 is what the installed apps read as "not now": nothing was kept and nobody is told.
    if ((err as Error)?.name === 'TooManyDrafts') return { denied: NextResponse.json({ error: 'Too many posts wait for approval', code: 'rate_limited' }, { status: 429 }) };
    console.error('[publish-gate] draft not kept:', errorCode(err));
    return { denied: NextResponse.json({ error: 'Save failed' }, { status: 500 }) };
  }
  try {
    const { data: owner } = await db.from('athletes').select('id').eq('email', SUPER_USER_EMAIL).maybeSingle();
    const ownerId = (owner as { id?: string } | null)?.id;
    if (ownerId) {
      await notifyAthlete({ athleteId: ownerId, kind: 'content_draft', url: '/dashboard/content', tag: `draft:${draft.id}`,
        copy: (locale) => draftRequestCopy(locale, { name: byName, title: draft.title }) });
    }
  } catch (err) { noteSwallowed('access.publish-gate', err); /* the draft is kept either way */ }
  return { denied: NextResponse.json({ ok: true, draft: true, id: draft.id }, { status: 202 }) };
}
