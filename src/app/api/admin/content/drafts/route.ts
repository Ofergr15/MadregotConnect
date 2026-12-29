import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession, type SessionUser } from '@/lib/auth-session';
import { APPROVER_NOT_READ, asApproval, MAY_NOT_APPROVE } from '@/lib/access/approving';
import { claimDraft, dropReturned, hourPassed, MAX_REASON, readDrafts, rejectDraft, returnDraft, settleDraft, waitingDraft, type Draft, type DraftPath, type Refused } from '@/lib/access/drafts';
import { notifyAthlete } from '@/lib/push';
import { draftDecisionCopy } from '@/lib/notifications/catalog';
import { POST as publishMessage } from '@/app/api/admin/publish/message/route';
import { POST as publishCheer } from '@/app/api/admin/cheers/route';
import { POST as publishSurvey } from '@/app/api/admin/surveys/route';
import { POST as publishStory } from '@/app/api/admin/club-stories/route';
import { refuseTrackApproval } from '@/lib/academy/track-audience-gate';
import { PEOPLE_NEED_PUSH } from '@/lib/publish/reach';
import { HOUR_PASSED, SAVED_UNSURE, withoutHour } from '@/lib/publish/passed-hour';
import { featureKnown } from '@/lib/features/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * "מחכה לאישורך" — what level-2 publishers sent (lib/access/drafts).
 *   GET                                  -> { drafts }
 *   POST { id, action: approve|reject, again?, now?, reason? }  -> { ok, result?, returned? }
 *     404 no longer waiting · 409 `publishing` (going out now) / `publish-unclear` (an earlier try may
 *     have gone out; `again: true` publishes it anyway) · 502 `publish-unclear` (this try may have)
 *     A message whose chosen hour has passed: `now: false` = 409 `schedule_passed`, it waits untouched; `now: true` = it is
 *     sent at once. No `now` at all = sent at once too: app 46.25 says so in its question and has no field for the answer. That
 *     path can be closed once the app that sends `now` is on phones. An hour that is still ahead is always kept.
 * `native_draft_returned` (on for the writer or for the one who refuses): a refused draft goes back to its writer with the
 * `reason` (…/drafts/mine), and the answer says `returned: true`. Off = it is dropped, as before, and a reason is not kept.
 * A survey to one track of the academy (lib/academy/track-audience): 403 / 409 `track_audience_…` when this approver may not send
 * to a track, it is switched off, or its people were not read. Nothing goes out and it waits as before.
 * An approver who could not publish it themselves (a survey, when they only write surveys for approval): 403 with the same code.
 * Approving replays the kept request through its own route as THIS admin, so it is
 * published exactly as if they had sent it. Approvers and the super user decide.
 */
const ROUTES: Record<DraftPath, (r: Request) => Promise<Response>> = {
  '/api/admin/publish/message': publishMessage,
  '/api/admin/cheers': publishCheer,
  '/api/admin/surveys': publishSurvey,
  '/api/admin/club-stories': publishStory,
};

/** Whether a refusal goes back to the writer. null = the switch was not read. */
async function goesBack(db: ReturnType<typeof createServerClient>, writer: string, me: string | null | undefined): Promise<boolean | null> {
  const forWriter = await featureKnown('native_draft_returned', writer, db);
  if (forWriter) return true;
  const forMe = me ? await featureKnown('native_draft_returned', me, db) : false;
  if (forMe) return true;
  return forWriter === null || forMe === null ? null : false;
}

/** Turned down: back with its writer where that is on, else dropped. */
async function refuse(db: ReturnType<typeof createServerClient>, id: string, me: string | null | undefined, reason: string | null): Promise<{ taken: Draft | Refused; returned?: true }> {
  const d = await waitingDraft(db, id);
  if (typeof d === 'string') return { taken: d };
  // One that may be out already is taken off the list, not refused: sent again from there it could appear twice.
  const back = d.byId && !d.publishing ? await goesBack(db, d.byId, me) : false;
  // A reason somebody wrote is not dropped because a read failed: nothing is done, and they can try again.
  if (back === null && reason) throw new Error('native_draft_returned not read');
  if (!back) return { taken: await rejectDraft(db, id) };
  return { taken: await returnDraft(db, d, reason), returned: true };
}

async function gate(request: Request): Promise<{ denied: Response } | { user: SessionUser }> {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth) };
  if (!auth.user.isSuperUser && !auth.user.canApprove) return { denied: NextResponse.json({ error: 'Not authorized.' }, { status: 403 }) };
  return { user: auth.user };
}

export async function GET(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  return NextResponse.json({ drafts: await readDrafts(createServerClient()) });
}

export async function POST(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const b = (await request.json().catch(() => null)) as { id?: unknown; action?: unknown; again?: unknown; now?: unknown; reason?: unknown } | null;
  const id = typeof b?.id === 'string' ? b.id : '';
  const action = b?.action === 'approve' || b?.action === 'reject' ? b.action : null;
  if (!id || !action) return NextResponse.json({ error: 'id and action' }, { status: 400 });
  const reason = typeof b?.reason === 'string' ? b.reason.trim() || null : null;
  if (reason && reason.length > MAX_REASON) return NextResponse.json({ error: `reason: at most ${MAX_REASON}`, code: 'bad_request' }, { status: 400 });
  const db = createServerClient();
  const now = b?.now === undefined || b.now === true;
  let taken: Draft | Refused | 'passed';
  let returned: true | undefined;
  try {
    // Marked before it goes out, never after: a list that cannot be read or written publishes nothing.
    if (action === 'approve') taken = await claimDraft(db, id, b?.again === true, now);
    else ({ taken, returned } = await refuse(db, id, g.user.athleteId, reason));
  } catch (err) {
    console.error('[content/drafts] not taken:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
  if (taken === 'gone') return NextResponse.json({ error: 'Already handled' }, { status: 404 });
  if (taken === 'busy') return NextResponse.json({ error: 'Being published right now', code: 'publishing' }, { status: 409 });
  if (taken === 'unclear') return NextResponse.json({ error: 'May be published already', code: 'publish-unclear' }, { status: 409 });
  if (taken === 'passed') return NextResponse.json(HOUR_PASSED, { status: 409 });
  const draft = taken;

  let result: unknown = null;
  if (action === 'approve') {
    // A mark that cannot be changed stays, and a marked draft is not published again by itself.
    const settle = (end: 'out' | 'back' | 'unclear') => settleDraft(db, draft, end).catch((err) => console.error(`[content/drafts] ${draft.id} left marked, it was "${end}":`, errorCode(err)));
    if (draft.path === '/api/admin/surveys') {
      const refused = await refuseTrackApproval(db, g.user, (draft.body as { audience_type?: unknown } | null)?.audience_type);
      // Asked for again = an earlier try may be out: this refusal doesn't make that sure.
      if (refused) { await settle(b?.again === true ? 'unclear' : 'back'); return refused; }
    }
    // The approver's own credentials, the kept body: the route sees the admin sending it.
    const headers = new Headers();
    for (const k of ['authorization', 'cookie', 'x-requested-with']) { const v = request.headers.get(k); if (v) headers.set(k, v); }
    headers.set('content-type', 'application/json');
    const body = now && hourPassed(draft) ? withoutHour(draft.body) : draft.body ?? {};
    let res: Response | null = null;
    try {
      res = await ROUTES[draft.path](asApproval(new Request(new URL(draft.path, request.url), { method: 'POST', headers, body: JSON.stringify(body) })));
      result = await res.json().catch(() => null);
    } catch (err) { console.error('[content/drafts] publish threw:', errorCode(err)); }
    if (!res || res.status >= 500) {
      // The post may be up with its push failed, or some of the packs reached: only a person can tell.
      await settle('unclear');
      return NextResponse.json({ error: 'Publish failed', code: 'publish-unclear', result }, { status: 502 });
    }
    if (!res.ok) {
      const why = result as { code?: unknown; error?: unknown; unsure?: unknown } | null;
      // This approver may not publish such a thing themselves, or that was not read. An earlier try may still be out.
      const no = why?.code === MAY_NOT_APPROVE.code ? MAY_NOT_APPROVE : why?.code === APPROVER_NOT_READ.code ? APPROVER_NOT_READ : null;
      if (no) { await settle(b?.again === true ? 'unclear' : 'back'); return NextResponse.json(no, { status: no === MAY_NOT_APPROVE ? 403 : 409 }); }
      // Refused before anything went out: it waits as before, and one that an earlier try may have sent stays in doubt.
      await settle(b?.again === true ? 'unclear' : 'back');
      // A draft that may not go out as it is (kept before 22.12): the reason, in words.
      if (why?.code === PEOPLE_NEED_PUSH.code) return NextResponse.json({ error: why.error, code: why.code, result }, { status: 400 });
      // The hour passed between the mark and the send.
      if (why?.code === HOUR_PASSED.code) return NextResponse.json({ error: typeof why.error === 'string' ? why.error : HOUR_PASSED.error, code: HOUR_PASSED.code, ...(why.unsure === true ? { unsure: true } : {}) }, { status: 409 });
      // Whether an earlier try of it is out or saved is not known, so nothing was done: in its own words.
      if (why?.code === SAVED_UNSURE.code) return NextResponse.json({ error: typeof why.error === 'string' ? why.error : SAVED_UNSURE.error, code: SAVED_UNSURE.code, unsure: true }, { status: 409 });
      return NextResponse.json({ error: 'Publish failed', result }, { status: 502 });
    }
    await settle('out');
    await dropReturned(db, draft.id).catch((err) => console.error(`[content/drafts] ${draft.id} published, a returned copy may be left:`, errorCode(err)));
  }
  if (draft.byId) {
    await notifyAthlete({
      athleteId: draft.byId, kind: 'content_draft', url: '/dashboard/content', tag: `draft:${draft.id}:done`,
      copy: (locale) => draftDecisionCopy(locale, { approved: action === 'approve', title: draft.title, unclear: action === 'reject' && !!draft.publishing }),
    }).catch(() => null);
  }
  return NextResponse.json({ ok: true, result, ...(returned ? { returned } : {}) });
}
