/**
 * POST /api/photos/notify-import — staff-only.
 * Body: { date: string, folderId?: string }
 *
 * Broadcasts "new photos are up" once an Import-tab run finishes a run date.
 * Nothing else in the photos pipeline ever tells athletes new photos exist —
 * without this, the only way to find out is opening Photos yourself.
 *
 * `folderId` (27.12) = the Drive folder that was imported: the tap opens that album, but only one the gallery shows now. The import
 * reads another Drive root than the gallery (lib/google-drive/client.ts), and a new folder is listed only after the copy job, so
 * anything else, and a caller that does not send it, opens the gallery as before.
 */
import { errorCode } from '@/lib/errors/swallowed';
import { NextRequest, NextResponse } from 'next/server';
import { verifyRequest, isStaff } from '@/lib/auth/verify';
import { sendNotification } from '@/lib/notifications/send';
import { photosImportCopy } from '@/lib/notifications/catalog';
import { listPhotoFolders } from '@/lib/photos/drive-browse';
import { photosFolderHref } from '@/lib/feed/club-stories';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

const GALLERY = '/dashboard/photos'; // the photos page is live (was /feed while it was off)

async function albumUrl(folderId: unknown): Promise<string> {
  if (typeof folderId !== 'string' || !folderId) return GALLERY;
  const shown = await listPhotoFolders().catch(() => null);
  return shown?.some((f) => f.id === folderId) ? photosFolderHref(folderId) : GALLERY;
}

export async function POST(req: NextRequest) {
  try {
    const user = await verifyRequest(req);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!isStaff(user.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { date, folderId } = await req.json();
    if (!date) return NextResponse.json({ error: 'date required' }, { status: 400 });

    const url = await albumUrl(folderId);
    // Through the one sender (lib/notifications/send.ts): club broadcast, push-only, category from the kind.
    const { sent } = await sendNotification('photos_import', { audience: 'all' }, {
      copy: (locale) => photosImportCopy(locale, { date }),
      url,
      tag: `photos-import-${date}`,
    });
    return NextResponse.json({ sent });
  } catch (error: unknown) {
    console.error('POST /api/photos/notify-import error:', errorCode(error));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
