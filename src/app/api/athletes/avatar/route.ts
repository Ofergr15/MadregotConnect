import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { AVATAR_VARIANT_SIZES, IMMUTABLE_CACHE_SECONDS, withVariantMarker } from '@/lib/images/variants';
import { storeVariants } from '@/lib/images/variants-server';

export const dynamic = 'force-dynamic';

/** What the client is told when the upload fails; the cause stays in the server log. */
const UPLOAD_FAILED = 'Upload failed, please try again';

// Upload a manual profile photo → avatars bucket → save on the athlete.
//
// Self-or-staff on the `athleteId` in the form. The upload path is
// `${athleteId}.${ext}` with `upsert: true` and the avatar_url lands on that
// athlete's row, so an unchecked athleteId meant anyone could replace any
// club member's profile photo with any image — visible to the whole club in the
// feed, leaderboards and member list, with nothing to show who did it.
export async function POST(request: Request) {
  // Q-163: a body that isn't multipart is the caller's mistake, not a server failure.
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data/i.test(contentType)) {
    return NextResponse.json({ error: 'Content-Type must be multipart/form-data' }, { status: 400 });
  }
  try {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: 'Malformed multipart/form-data body' }, { status: 400 });
    }
    const file = form.get('file');
    const athleteId = form.get('athleteId');

    if (!file || !athleteId) {
      return NextResponse.json({ error: 'file and athleteId required' }, { status: 400 });
    }
    // Q-163: a text part named `file` (or a file part named `athleteId`) is a
    // malformed request, not a crash on `file.type` further down.
    if (typeof file === 'string' || typeof athleteId !== 'string') {
      return NextResponse.json({ error: 'file must be a file part and athleteId a text field' }, { status: 400 });
    }
    if (!file.type.startsWith('image/')) {
      return NextResponse.json({ error: 'file must be an image' }, { status: 400 });
    }

    const { denied } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const buffer = Buffer.from(await file.arrayBuffer());
    // Stable path per athlete (upsert) so re-uploads overwrite; cache-bust via ?v=,
    // which is also what makes the year-long cache safe: a new photo is a new URL.
    const path = `${athleteId}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from('avatars')
      .upload(path, buffer, { contentType: file.type, upsert: true, cacheControl: IMMUTABLE_CACHE_SECONDS });
    if (uploadError) {
      // The storage error names buckets, policies and paths: logged here, never sent.
      console.error('Avatar upload: storage rejected the upload:', uploadError.message);
      return NextResponse.json({ error: UPLOAD_FAILED }, { status: 500 });
    }

    const { data: urlData } = supabase.storage.from('avatars').getPublicUrl(path);
    const avatarUrl = `${urlData.publicUrl}?v=${Date.now()}`;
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
    console.error('Avatar upload error:', err);
    return NextResponse.json({ error: UPLOAD_FAILED }, { status: 500 });
  }
}
