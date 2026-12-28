import { NextResponse } from 'next/server';
import { visibleToViewer } from '@/lib/feed/audience';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { FEED_SELECT, projectFeedItem, type FeedItem } from '@/lib/feed/project';
import { loadFeedContext } from '@/lib/feed/context';
import { isTestCaller } from '@/lib/athletes/test-caller-scope';
import { isCelebrationActive, toCelebration, type Celebration } from '@/lib/feed/celebration';
import { israelToday } from '@/lib/utils';
import { israelDateOf } from '@/lib/reports/last-7-days';
import { readConfig as readBirthdayConfig } from '@/lib/birthday-year/server';

import { birthdayBodyAsOf } from '@/lib/feed/birthday';
import { CLUB_STORIES_KEY, PHOTOS_STORY_LABEL, PHOTOS_STORY_PREFIX, activeClubStories, photosFolderHref, readClubStories, storyAuthors, type ClubStory } from '@/lib/feed/club-stories';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

export interface CelebrationEntry {
  item: FeedItem;
  celebration: Celebration;
  honorees: Array<{ id: string; name: string; avatarUrl: string | null }>;
}

// GET /api/feed/celebrations -> { today, entries: CelebrationEntry[], club: { id, title, text, href, label, createdAt, author }[] }
//   The row of circles at the top of the feed (Ofer, 2026-10-18: "always at the top,
//   valid for that day, or longer when we say so"). Every celebration active today,
//   newest first, each with the same likes/comments context the feed builds and the
//   people it is for (their real photo is the circle). Any member.
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  try {
    const supabase = createServerClient();
    const today = israelToday();
    // A celebration can run for days, but never from further back than a month.
    const since = new Date(Date.now() - 31 * 86_400_000).toISOString();
    // Two waves instead of five: the items with the Madregot circle, then everything
    // that hangs off them together (on every feed open, 2026-10-20 measurement).
    // App Review (01.12): circles are real members' birthdays/photos and staff stories, so a
    // test-account caller gets none. Asked alongside the first wave, not in front of it.
    const testCallerRead = isTestCaller(supabase, auth.user);
    testCallerRead.catch(() => {});
    const [{ data, error }, { data: storiesRow }] = await Promise.all([
      supabase.from('feed_items').select(FEED_SELECT)
        .eq('type', 'announcement').is('deleted_at', null).gte('occurred_at', since)
        .order('occurred_at', { ascending: false }).limit(200),
      supabase.from('app_settings').select('value').eq('key', CLUB_STORIES_KEY).maybeSingle(),
    ]);
    if (error) throw error;
    if (await testCallerRead) return NextResponse.json({ today, entries: [], club: [] });
    const rows = (data || []).filter((r) => {
      const row = r as { payload: Record<string, unknown> | null; occurred_at: string };
      // T121: another pack's post is not this viewer's (lib/feed/audience.ts).
      if (!visibleToViewer(row, auth.user)) return false;
      // "post only" (story_instances.placement, 162): stays off the circles.
      if ((row.payload as { noCircle?: unknown } | null)?.noCircle) return false;
      return isCelebrationActive(row.payload, today, israelDateOf(row.occurred_at));
    });
    // The Madregot circle (lib/feed/club-stories.ts): read alongside, first on the row.
    const active = await withPhotoLinks(supabase, activeClubStories(readClubStories((storiesRow as { value?: string } | null)?.value), today));
    // "Who · when" for the native circle (night queue #81): a visible member's name + avatar, never the email.
    const authors = await storyAuthors(supabase, active.map((s) => s.createdBy));
    const club = active.map(({ id, title, text, href, label, createdAt, createdBy }) => ({
      id, title, text, href: href ?? null, label: label ?? null,
      createdAt: createdAt ?? null,
      author: (createdBy && authors.get(createdBy.trim().toLowerCase())) || null,
    }));
    if (rows.length === 0) return NextResponse.json({ today, entries: [], club });

    const payloads = rows.map((r) => ((r as { payload: Record<string, unknown> | null }).payload || {}) as Record<string, unknown>);
    const ids = [...new Set(payloads.flatMap((pl) => toCelebration(pl)?.honorees ?? []))];
    // A birthday whose story has a Hebrew name ("שליו") shows it on the circle and in the
    // greeting; the roster name stays Latin (Ofer, 2026-10-18: "שהכל יהיה שליו").
    const hebrew = new Map<string, string>();
    const [context, { data: people }] = await Promise.all([
      loadFeedContext(supabase, rows, { athleteId: auth.user.athleteId, isStaff: auth.user.isStaff }),
      ids.length
        ? supabase.from('athletes').select('id, name, avatar_url').in('id', ids)
        : Promise.resolve({ data: [] as Array<{ id: string; name: string | null; avatar_url: string | null }> }),
      Promise.all(payloads.map(async (p) => {
        if (typeof p.birthdayOf !== 'string' || typeof p.date !== 'string') return;
        const name = (await readBirthdayConfig(supabase, p.birthdayOf, p.date).catch(() => ({ displayName: null }))).displayName?.trim();
        if (name) hebrew.set(p.birthdayOf, name);
      })),
    ]);
    const items = rows.map((r) => projectFeedItem(r, context));
    const byId = new Map((people || []).map((p) => [p.id, { id: p.id, name: p.name || '', avatarUrl: p.avatar_url ?? null }]));

    const renamed = (body: string | null) => body && hebrew.size
      ? body.replace(/@\[([^\]]+)\]\(([0-9a-f-]{36})\)/gi, (m, _n: string, id: string) => (hebrew.has(id) ? `@[${hebrew.get(id)}](${id})` : m))
      : body;

    const entries: CelebrationEntry[] = items.map((item) => {
      const celebration = toCelebration(item.payload)!;
      const honorees = celebration.honorees.map((id) => byId.get(id)).filter((p): p is NonNullable<typeof p> => !!p)
        .map((p) => (hebrew.has(p.id) ? { ...p, name: hebrew.get(p.id)! } : p));
      const body = birthdayBodyAsOf(renamed(item.body) ?? item.body, (item.payload as Record<string, unknown> | null)?.date, today);
      return { item: { ...item, body }, celebration, honorees };
    });
    return NextResponse.json({ today, entries, club });
  } catch (err) {
    console.error('[feed/celebrations] failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

/**
 * A photos message posted before it carried its link (2026-10-23 morning) gets it here:
 * the day's folder from the photo-folder ledger. Only read when there is such a message.
 */
async function withPhotoLinks(supabase: ReturnType<typeof createServerClient>, list: ClubStory[]): Promise<ClubStory[]> {
  if (!list.some((s) => s.id.startsWith(PHOTOS_STORY_PREFIX) && !s.href)) return list;
  // Loaded only now: the photo-folder code stays off the feed's every open.
  const { readFolderLedger } = await import('@/lib/quality-session/photos-server');
  const ledger = await readFolderLedger(supabase as never).catch(() => ({} as Record<string, { folderId?: string }>));
  return list.map((s) => {
    if (!s.id.startsWith(PHOTOS_STORY_PREFIX) || s.href) return s;
    const folderId = ledger[s.id.slice(PHOTOS_STORY_PREFIX.length)]?.folderId;
    return folderId ? { ...s, href: photosFolderHref(folderId), label: s.label ?? PHOTOS_STORY_LABEL } : { ...s, label: s.label ?? PHOTOS_STORY_LABEL };
  });
}
