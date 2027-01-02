import type { createServerClient } from '@/lib/supabase/server';
import { errorCode } from '@/lib/errors/swallowed';

export interface OwnPack { number: number; name: string }

/**
 * The academy pack a trainee is in now, for the signed-in person about themself: its number and its name as stored ("דבוקה 5", "סאב 3:20").
 * A number over 9 is an opened pack (bands.ts isOpenedPack): it goes by its name. null = no pack, not in the academy, or not read: a name
 * over the week is never a reason for the week to fail. Not cached: a move or a new name shows on the next read.
 */
export async function ownAcademyPack(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<OwnPack | null> {
  try {
    const { data: me, error } = await db.from('athletes').select('is_academy, academy_band_id').eq('id', athleteId).maybeSingle();
    if (error) throw error;
    const row = me as { is_academy?: boolean | null; academy_band_id?: string | null } | null;
    if (!row?.is_academy || !row.academy_band_id) return null;
    const { data, error: unread } = await db.from('academy_bands').select('band_number, name').eq('id', row.academy_band_id).maybeSingle();
    if (unread) throw unread;
    const band = data as { band_number?: number | null; name?: string | null } | null;
    const name = (band?.name ?? '').trim();
    return band && typeof band.band_number === 'number' && name ? { number: band.band_number, name } : null;
  } catch (error) {
    console.warn('weekly: own pack not read:', errorCode(error));
    return null;
  }
}
