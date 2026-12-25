import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { claimDraft, readDrafts, rejectDraft, settleDraft, type Draft, type DraftPath, type Refused } from '@/lib/access/drafts';
import { notifyAthlete } from '@/lib/push';
import { draftDecisionCopy } from '@/lib/notifications/catalog';
import { POST as publishMessage } from '@/app/api/admin/publish/message/route';
import { POST as publishCheer } from '@/app/api/admin/cheers/route';
import { POST as publishSurvey } from '@/app/api/admin/surveys/route';
import { POST as publishStory } from '@/app/api/admin/club-stories/route';
import { PEOPLE_NEED_PUSH } from '@/lib/publish/reach';

export const dynamic = 'force-dynamic';

/**
 * "מחכה לאישורך" — what level-2 publishers sent (lib/access/drafts).
 *   GET                                  -> { drafts }
 *   POST { id, action: approve|reject, again? }  -> { ok, result? }
 *     404 no longer waiting · 409 `publishing` (going out now) / `publish-unclear` (an earlier try may
 *     have gone out; `again: true` publishes it anyway) · 502 `publish-unclear` (this try may have)
 * Approving replays the kept request through its own route as THIS admin, so it is
 * published exactly as if they had sent it. Approvers and the super user decide.
 */
const ROUTES: Record<DraftPath, (r: Request) => Promise<Response>> = {
  '/api/admin/publish/message': publishMessage,
  '/api/admin/cheers': publishCheer,
  '/api/admin/surveys': publishSurvey,
  '/api/admin/club-stories': publishStory,
};

async function gate(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth) } as const;
  if (!auth.user.isSuperUser && !auth.user.canApprove) return { denied: NextResponse.json({ error: 'Not authorized.' }, { status: 403 }) } as const;
  return { user: auth.user } as const;
}

export async function GET(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  return NextResponse.json({ drafts: await readDrafts(createServerClient()) });
}

export async function POST(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const b = (await request.json().catch(() => null)) as { id?: unknown; action?: unknown; again?: unknown } | null;
  const id = typeof b?.id === 'string' ? b.id : '';
  const action = b?.action === 'approve' || b?.action === 'reject' ? b.action : null;
  if (!id || !action) return NextResponse.json({ error: 'id and action' }, { status: 400 });
  const db = createServerClient();
  let taken: Draft | Refused;
  try {
    // Marked before it goes out, never after: a list that cannot be read or written publishes nothing.
    taken = action === 'approve' ? await claimDraft(db, id, b?.again === true) : await rejectDraft(db, id);
  } catch (err) {
    console.error('[content/drafts] not taken:', err);
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
  if (taken === 'gone') return NextResponse.json({ error: 'Already handled' }, { status: 404 });
  if (taken === 'busy') return NextResponse.json({ error: 'Being published right now', code: 'publishing' }, { status: 409 });
  if (taken === 'unclear') return NextResponse.json({ error: 'May be published already', code: 'publish-unclear' }, { status: 409 });
  const draft = taken;

  let result: unknown = null;
  if (action === 'approve') {
    // A mark that cannot be changed stays, and a marked draft is not published again by itself.
    const settle = (end: 'out' | 'back' | 'unclear') => settleDraft(db, draft, end).catch((err) => console.error(`[content/drafts] ${draft.id} left marked, it was "${end}":`, err));
    // The approver's own credentials, the kept body: the route sees the admin sending it.
    const headers = new Headers();
    for (const k of ['authorization', 'cookie', 'x-requested-with']) { const v = request.headers.get(k); if (v) headers.set(k, v); }
    headers.set('content-type', 'application/json');
    let res: Response | null = null;
    try {
      res = await ROUTES[draft.path](new Request(new URL(draft.path, request.url), { method: 'POST', headers, body: JSON.stringify(draft.body ?? {}) }));
      result = await res.json().catch(() => null);
    } catch (err) { console.error('[content/drafts] publish threw:', err); }
    if (!res || res.status >= 500) {
      // The post may be up with its push failed, or some of the packs reached: only a person can tell.
      await settle('unclear');
      return NextResponse.json({ error: 'Publish failed', code: 'publish-unclear', result }, { status: 502 });
    }
    if (!res.ok) {
      // Refused before anything went out: it waits as before.
      await settle('back');
      // A draft that may not go out as it is (kept before 22.12): the reason, in words.
      const why = result as { code?: unknown; error?: unknown } | null;
      if (why?.code === PEOPLE_NEED_PUSH.code) return NextResponse.json({ error: why.error, code: why.code, result }, { status: 400 });
      return NextResponse.json({ error: 'Publish failed', result }, { status: 502 });
    }
    await settle('out');
  }
  if (draft.byId) {
    await notifyAthlete({
      athleteId: draft.byId, kind: 'content_draft', url: '/dashboard/content', tag: `draft:${draft.id}:done`,
      copy: (locale) => draftDecisionCopy(locale, { approved: action === 'approve', title: draft.title }),
    }).catch(() => null);
  }
  return NextResponse.json({ ok: true, result });
}
