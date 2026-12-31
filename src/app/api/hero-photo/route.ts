import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireMember } from '@/lib/auth/self-or-staff';
import { HERO_PHOTO_KEY, heroPhotoUrl } from '@/lib/hero-photo/setting';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// The photo at the top of מקצועי: GET → { url } for any member; null = the app draws its own.
// It is set in api/admin/hero-photo. One picture for the whole club, nothing about a person.
export async function GET(request: Request) {
  const denied = await requireMember(request);
  if (denied) return denied;
  const headers = { 'Cache-Control': 'private, no-store' };
  const { data, error } = await createServerClient()
    .from('app_settings').select('value').eq('key', HERO_PHOTO_KEY).maybeSingle();
  if (error) {
    console.error('[api/hero-photo]', errorCode(error));
    return NextResponse.json({ error: 'failed', code: 'failed' }, { status: 500, headers });
  }
  return NextResponse.json({ url: heroPhotoUrl((data as { value?: unknown } | null)?.value) }, { headers });
}
