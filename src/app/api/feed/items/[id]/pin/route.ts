import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { parseJsonBody } from '@/lib/api/parse-body';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingColumn, MIGRATION_161, resolvePinUntil } from '@/lib/publish/pin';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const PinBody = z.object({
  pinned: z.boolean(),
  until: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'not a date').optional(),
});

/**
 * PATCH /api/feed/items/[id]/pin
 * Body: { pinned: boolean, until?: ISO string } -> 200 { id, pinnedUntil: string | null }
 *
 * Staff pin or unpin a club post after it was published ("נעוץ בראש הפיד",
 * migration 161). Staff identity comes from the JWT (requireStaffCaller), never the
 * body. pinned=true sets feed_items.pinned_until (see resolvePinUntil); pinned=false
 * clears it. GET /api/feed/pinned reads the column live, so the change shows on the
 * next fetch — there is no server cache to drop.
 *
 * Only club posts (author_athlete_id null) can be pinned: /api/feed/pinned shows only
 * those, so a member's post is refused rather than "pinned" invisibly.
 *
 * 400 bad body · 401 no session · 403 not staff · 404 unknown or deleted item ·
 * 409 `not-club-post` · 409 `migration-161` before the column exists.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireStaffCaller(request);
  if (denied) return denied;

  const parsed = await parseJsonBody(request, PinBody);
  if (!parsed.ok) return parsed.response;

  try {
    const { id } = await params;
    const db = createServerClient();
    const { data: item, error: readError } = await db
      .from('feed_items')
      .select('id, author_athlete_id, deleted_at')
      .eq('id', id)
      .maybeSingle();
    if (readError) throw readError;
    if (!item || item.deleted_at) {
      return NextResponse.json({ error: 'Feed item not found', code: 'not-found' }, { status: 404 });
    }
    if (item.author_athlete_id) {
      return NextResponse.json({ error: 'Only club posts can be pinned', code: 'not-club-post' }, { status: 409 });
    }

    const pinnedUntil = parsed.data.pinned ? resolvePinUntil(parsed.data.until, new Date()) : null;
    const { error } = await db.from('feed_items').update({ pinned_until: pinnedUntil }).eq('id', id).is('deleted_at', null);
    if (error) {
      if (isMissingColumn(error)) {
        return NextResponse.json({ error: 'Pinning needs migration 161', code: MIGRATION_161 }, { status: 409 });
      }
      throw error;
    }
    return NextResponse.json({ id, pinnedUntil });
  } catch (err: unknown) {
    console.error('[feed/items/pin] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to update the pin'), { status: 500 });
  }
}
