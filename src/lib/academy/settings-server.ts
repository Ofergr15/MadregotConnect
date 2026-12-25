import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { AcademySettings, normalizeSettings, DEFAULT_ACADEMY_SETTINGS } from './settings';

/**
 * The saved settings as they are: the defaults only when nothing was ever saved (or the table isn't there yet).
 * THROWS when they could not be read. For the page that edits them and before a save (R3-13): there the defaults
 * would be shown as the club's own, and the next save would write them over it.
 */
export async function readAcademySettings(): Promise<AcademySettings> {
  const { data, error } = await createServerClient()
    .from('academy_settings')
    .select('settings')
    .eq('coach_id', COACH_ID)
    .maybeSingle();
  if (error && !isMissingTable(error)) throw error;
  if (!data) return { ...DEFAULT_ACADEMY_SETTINGS };
  return normalizeSettings(data.settings);
}

// The coach's academy settings for reading only (grading, reports): the defaults if unset, not migrated,
// or not readable right now. Never throws — callers get usable defaults, and must never save them back.
export async function loadAcademySettings(): Promise<AcademySettings> {
  try {
    return await readAcademySettings();
  } catch {
    return { ...DEFAULT_ACADEMY_SETTINGS };
  }
}
