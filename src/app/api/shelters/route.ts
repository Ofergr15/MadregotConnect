import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth/self-or-staff';
import { currentShelters } from '@/lib/shelters/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/shelters — the public shelters of Tel Aviv-Yafo that are fit and open now, from the city's open list.
 *
 * Any signed-in member. It takes no location and must never take one: the phone works out the nearest by itself
 * (lib/shelters/nearest.ts), and outside the city it asks Google itself with `googleKey` (lib/shelters/google.ts). The city not answering is not an error: the saved copy is given, `source: 'saved'`.
 */
export async function GET(request: Request) {
  const denied = await requireMember(request);
  if (denied) return denied;
  const googleKey = process.env.GOOGLE_PLACES_KEY || undefined;
  return NextResponse.json({ ...(await currentShelters()), googleKey }, { headers: { 'Cache-Control': 'private, max-age=300' } });
}
