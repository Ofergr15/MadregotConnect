import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { fileRouteUrl } from '@/lib/storage/buckets';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { AVATAR_VARIANT_SIZES, withVariantMarker } from '@/lib/images/variants';
import { storeVariants } from '@/lib/images/variants-server';

export const dynamic = 'force-dynamic';

// Upload a manual profile photo → avatars bucket → save on the athlete.
//
// Self-or-staff on the `athleteId` in the form. The upload path is
// `${athleteId}.${ext}` with `upsert: true` and the avatar_url lands on that
// athlete's row, so an unchecked athleteId meant anyone could replace any
// club member's profile photo with any image — visible to the whole club in the
// feed, leaderboards and member list, with nothing to show who did it.
export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const file = form.get('file') as File | null;
    const athleteId = form.get('athleteId') as string | null;

    if (!file || !athleteId) {
      return NextResponse.json({ error: 'file and athleteId required' }, { status: 400 });
    }
    if (!file.type.startsWith('image/')) {
      return NextResponse.json({ error: 'file must be an image' }, { status: 400 });
    }

    const { denied } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const buffer = Buffer.from(await file.arrayBuffer());
    // Stable path per athlete (upsert) so re-uploads overwrite; cache-bust via ?v=.
    const path = `${athleteId}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from('avatars')
      .upload(path, buffer, { contentType: file.type, upsert: true });
    if (uploadError) {
      return NextResponse.json({ error: `Upload failed: ${uploadError.message}` }, { status: 500 });
    }

    // Private bucket: the row keeps the /api/files link (lib/storage/buckets.ts).
    const avatarUrl = `${fileRouteUrl('avatars', path)}?v=${Date.now()}`;
    // 128/512 px square WebP copies (lib/images/variants.ts). Best effort: a photo
    // sharp can't decode still saves, just without the `sz` marker.
    const sizes = await storeVariants(supabase.storage.from('avatars'), buffer, path, AVATAR_VARIANT_SIZES, { square: true });
    const storedUrl = withVariantMarker(avatarUrl, sizes);

    const { error: updateError } = await supabase
      .from('athletes')
      .update({ avatar_url: storedUrl })
      .eq('id', athleteId);
    if (updateError) throw updateError;

    return NextResponse.json({ avatarUrl: storedUrl });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message || 'Failed' }, { status: 500 });
  }
}
