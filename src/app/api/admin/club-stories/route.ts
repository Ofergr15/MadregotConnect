import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { createServerClient } from '@/lib/supabase/server';
import { requireContentStaff } from '@/lib/auth/require-content-staff';
import { publishGate } from '@/lib/access/publish-gate';
import { sendNotification } from '@/lib/notifications/send';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { PEOPLE_NO_CIRCLE, peopleInCircle } from '@/lib/publish/reach';
import { CLUB_STORIES_KEY, pruneClubStories, readClubStories, untilFor, type ClubStory } from '@/lib/feed/club-stories';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// POST { title, text, days, push } -> { id, until, sent }
//   "לפרסם › הודעה › עיגול מדרגות" (lib/feed/club-stories.ts). With `push`, everyone gets
//   it too, and the tap opens the feed, where the circle is.
//   `audience` (optional, the message it goes with): the circle is the whole club's, so named people → 400
//   `people_no_circle` and nothing is published.
// DELETE ?id= -> { ok }  Off the row now.
async function load(db: ReturnType<typeof createServerClient>) {
  const { data, error } = await db.from('app_settings').select('value').eq('key', CLUB_STORIES_KEY).maybeSingle();
  if (error) throw error; // the save writes the whole list back
  return readClubStories((data as { value?: string } | null)?.value);
}
async function save(db: ReturnType<typeof createServerClient>, list: ClubStory[]) {
  const { error } = await db.from('app_settings').upsert({ key: CLUB_STORIES_KEY, value: JSON.stringify(list) }, { onConflict: 'key' });
  if (error) throw error;
}

export async function POST(request: Request) {
  const g = await publishGate(request, 'circle', '/api/admin/club-stories', (u) => u.isSuperUser || u.isStaff || !!u.canApprove,
    (body) => (peopleInCircle(body) ? NextResponse.json(PEOPLE_NO_CIRCLE, { status: 400 }) : null));
  if (g.denied) return g.denied;
  const email = g.user.email ?? '';
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (peopleInCircle(b)) return NextResponse.json(PEOPLE_NO_CIRCLE, { status: 400 });
  const text = typeof b?.text === 'string' ? b.text.trim().slice(0, 1200) : '';
  const title = typeof b?.title === 'string' ? b.title.trim().slice(0, 80) : '';
  if (!text && !title) return NextResponse.json({ error: 'text required' }, { status: 400 });
  const days = Number(b?.days) || 1;
  const db = createServerClient();
  try {
    const today = israelToday();
    const story: ClubStory = {
      id: randomUUID(), title: title || 'מדרגות', text, from: today, until: untilFor(today, days),
      createdAt: new Date().toISOString(), createdBy: email ?? null,
    };
    await save(db, pruneClubStories([story, ...(await load(db))], today));
    let sent = 0;
    if (b?.push === true) {
      // Through the one sender (lib/notifications/send.ts): club broadcast, push-only, category from the kind.
      const r = await sendNotification('club_story', { audience: 'all' }, { title: story.title, body: story.text, url: '/feed', tag: `club-story-${story.id}` });
      sent = r.sent;
    }
    return NextResponse.json({ id: story.id, until: story.until, sent });
  } catch (err) {
    console.error('[club-stories] failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to publish' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const { denied } = await requireContentStaff(request);
  if (denied) return denied;
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
  const db = createServerClient();
  try {
    const today = israelToday();
    // Ended yesterday: off the row at once, and still listed as "ended" for a while.
    const yesterday = addDaysToDateStr(today, -1);
    const list = (await load(db)).map((s) => (s.id === id ? { ...s, until: yesterday } : s));
    await save(db, pruneClubStories(list, today));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[club-stories] delete failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
