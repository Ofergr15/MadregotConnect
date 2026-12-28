import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { isStoryEditor } from '@/lib/quality-session/access';
import { sanitizeMediaList, storedMediaEntry } from '@/lib/feed/media';
import { MAX_SESSION_PHOTOS, cleanPhotosLink, toSessionPhotos } from '@/lib/quality-session/photos';
import { cardFor, dayAnnounced, isOwnFolderLink, noteCardPublished, publishSessionPhotos, readFolderLedger, SessionPhotosBusyError, setSessionPhotosAuto } from '@/lib/quality-session/photos-server';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';


// /api/quality-session/photos — the day's "photos from the session" card (#106).
// Same gate as the quality-session screen it lives on: the super user and the
// "אינסטגרם" editors (lib/quality-session/access.ts).

async function gate(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth) } as const;
  const supabase = createServerClient();
  if (!auth.user.athleteId || (!auth.user.isSuperUser && !(await isStoryEditor(supabase, auth.user.athleteId)))) {
    return { denied: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const;
  }
  return { auth, supabase } as const;
}

// GET ?date= -> { card: { id, link, media } | null, folder: string | null, notify: { audience: 'coming', open } }
//   `notify` is how the app knows that this server tells only who marked "coming". `open`: publishing now
//   may tell them; false when a card is up, or when the day was announced before.
export async function GET(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const date = new URL(request.url).searchParams.get('date') || '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  const read = await Promise.all([
    cardFor(g.supabase, date).then(async (row) => ({ row, open: !row && !(await dayAnnounced(g.supabase, date)) })),
    readFolderLedger(g.supabase),
  ]).catch((err: unknown) => {
    console.error('[quality-session/photos] GET failed:', errorCode(err));
    return null;
  });
  if (!read) return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  const [{ row, open }, ledger] = read;
  const p = toSessionPhotos(row?.payload);
  return NextResponse.json({
    card: row && p ? { id: row.id, link: p.link, media: row.media || [] } : null,
    // The folder made the evening before (photos-server.ts), when there is one.
    folder: ledger[date]?.link || null,
    notify: { audience: 'coming', open },
  });
}

// POST { date, link, media?, notify? } -> { id, told }
//   Publishes the day's card, or updates it: one card per day, so a second POST
//   replaces the link and photos instead of adding a second card. Members who
//   marked "coming", and only they, are told once a day: not on an update, not when the
//   card was taken down and published again, and not when `notify` is false.
export async function POST(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const { auth, supabase } = g;
  const body = await request.json().catch(() => ({}));
  const date = typeof body?.date === 'string' ? body.date : '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  const link = cleanPhotosLink(body?.link);
  if (!link) return NextResponse.json({ error: 'bad-link' }, { status: 400 });
  const raw = Array.isArray(body?.media) ? body.media : [];
  if (raw.length > MAX_SESSION_PHOTOS) return NextResponse.json({ error: 'too-many' }, { status: 400 });
  // Only photos this caller uploaded (/api/feed/media files them under their id).
  // And the ones already on this day's card, as they are stored: another editor's, or the folder's. Left out, they
  // would fall off the card at the first change of its link.
  try {
    const card = await cardFor(supabase, date);
    const onCard = new Map((card?.media ?? []).map((m) => [m.path, m] as const));
    const media = raw.flatMap((one: { path?: unknown } | null) => {
      const stored = typeof one?.path === 'string' ? onCard.get(one.path) : undefined;
      if (stored) return [stored];
      // Keeps the `sz` marker, so the card draws the 640/1080 copies and not the original.
      return sanitizeMediaList([one], auth.user.athleteId!).map((m) =>
        storedMediaEntry(m, supabase.storage.from('feed-media').getPublicUrl(m.path).data.publicUrl));
    });
    // The day's own folder, sent back by a screen that only changes the photos, is not a pasted link.
    // Not read throws, and nothing is published: marked wrongly, the card would open the wrong place.
    // A day the folders' note no longer holds (two weeks) can't tell: with the same link, the card keeps the mark it has.
    const day = (await readFolderLedger(supabase))[date];
    const cannotTell = !day?.folderId && !!card && toSessionPhotos(card.payload)?.link === link;
    const fromLink = cannotTell ? undefined : !isOwnFolderLink(day, link);
    const out = await publishSessionPhotos(supabase, {
      date, link, media, byAthleteId: auth.user.athleteId!, notify: body?.notify !== false, fromLink,
    });
    await noteCardPublished(supabase, date, out.id);
    return NextResponse.json(out);
  } catch (err) {
    if (err instanceof SessionPhotosBusyError) return NextResponse.json({ error: 'busy', retryable: true }, { status: 409 });
    console.error('[quality-session/photos] POST failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to publish' }, { status: 500 });
  }
}

// DELETE ?date= -> { ok } — takes the day's card down (soft, like a post). The day's "publish by itself" goes
//   off first: left on, the photo job would put the card back within a quarter of an hour. Not switched off: 500, and the card stays.
export async function DELETE(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const date = new URL(request.url).searchParams.get('date') || '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  const row = await cardFor(g.supabase, date).catch((err: unknown) => {
    console.error('[quality-session/photos] DELETE failed:', errorCode(err));
    return undefined;
  });
  if (row === undefined) return NextResponse.json({ error: 'Failed to remove' }, { status: 500 });
  if (!row) return NextResponse.json({ ok: true });
  try {
    await setSessionPhotosAuto(g.supabase, date, false);
  } catch (err) {
    console.error('[quality-session/photos] DELETE: auto-publish not switched off:', errorCode(err));
    return NextResponse.json({ error: 'Failed to remove' }, { status: 500 });
  }
  const { error } = await g.supabase.from('feed_items').update({ deleted_at: new Date().toISOString() }).eq('id', row.id);
  if (error) return NextResponse.json({ error: 'Failed to remove' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
