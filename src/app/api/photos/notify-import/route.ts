/**
 * POST /api/photos/notify-import — staff-only.
 * Body: { date: string }
 *
 * Broadcasts "new photos are up" once an Import-tab run finishes a run date.
 * Nothing else in the photos pipeline ever tells athletes new photos exist —
 * without this, the only way to find out is opening Photos yourself.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyRequest, isStaff } from '@/lib/auth/verify';
import { sendNotification } from '@/lib/notifications/send';
import { photosImportCopy } from '@/lib/notifications/catalog';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const user = await verifyRequest(req);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!isStaff(user.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { date } = await req.json();
    if (!date) return NextResponse.json({ error: 'date required' }, { status: 400 });

    // Through the one sender (lib/notifications/send.ts): club broadcast, push-only, category from the kind.
    const { sent } = await sendNotification('photos_import', { audience: 'all' }, {
      copy: (locale) => photosImportCopy(locale, { date }),
      url: '/dashboard/photos', // the photos page is live (was /feed while it was off)
      tag: `photos-import-${date}`,
    });
    return NextResponse.json({ sent });
  } catch (error: unknown) {
    console.error('POST /api/photos/notify-import error:', error);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
