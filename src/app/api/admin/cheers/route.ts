import { untilAfter } from '@/lib/feed/celebration-days';
import { israelToday } from '@/lib/utils';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireApprover } from '@/lib/auth/require-approver';
import { publishGate } from '@/lib/access/publish-gate';
import { COACH_ID } from '@/lib/constants';
import { sendNotification } from '@/lib/notifications/send';
import { cheerTitle } from '@/lib/notifications/catalog';
import { CHEER_REASONS, plainText, type CheerReason } from '@/lib/publish/model';
import { publishClubPost } from '@/lib/publish/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// POST { athleteId, reason, text, push } -> { feedItemId, sent }
//
// "לפרסם › ברכה / הישג" (mockup publish, C2): a club post on the feed tagging the person.
// Likes and comments reach them like on their own post (lib/feed/notify.ts, payload.honoreeId).
// The push to the club is optional.
export async function POST(request: Request) {
  const g = await publishGate(request, 'cheers', '/api/admin/cheers', (u) => !!u.canApprove);
  if (g.denied) return g.denied;
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const athleteId = typeof b?.athleteId === 'string' && /^[0-9a-f-]{36}$/i.test(b.athleteId) ? b.athleteId : '';
  const reason = (CHEER_REASONS as readonly string[]).includes(b?.reason as string) ? (b!.reason as CheerReason) : 'other';
  const text = typeof b?.text === 'string' ? b.text.trim().slice(0, 1000) : '';
  if (!athleteId || !text) return NextResponse.json({ error: 'athleteId and text required' }, { status: 400 });
  const db = createServerClient();
  try {
    const { data: who } = await db.from('athletes').select('id, name').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
    if (!who) return NextResponse.json({ error: 'not a member' }, { status: 404 });
    // How long on the circles (the editor's "כמה זמן בעיגולים"); the post itself stays.
    const days = Number(b?.days) || 1;
    const until = untilAfter(israelToday(), days);
    const id = await publishClubPost(db, { body: text, payload: { cheerFor: athleteId, honoreeId: athleteId, reason, until } });
    let sent = 0;
    if (b?.push === true && id) {
      // Through the one sender (lib/notifications/send.ts): club broadcast, push-only, category from the kind.
      const r = await sendNotification('cheer', { audience: 'all' }, {
        copy: (locale) => ({ title: cheerTitle(locale, { name: (who as { name: string }).name }), body: plainText(text).slice(0, 160) }),
        url: `/feed?item=${id}`, tag: `cheer-${id}`,
      });
      sent = r.sent;
    }
    return NextResponse.json({ feedItemId: id, sent });
  } catch (err) {
    console.error('[cheers] failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to publish' }, { status: 500 });
  }
}
