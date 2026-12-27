// Who may open the quality session: the super user, and anyone with the
// "אינסטגרם" switch on the roles screen (`athletes.is_story_editor`, migration
// 129). It is a person, not a page in the permission matrix, because admins skip
// the matrix and the screen lists every runner's name and laps for the morning.
//
// Server only. Before 129 is pasted the column is missing, and a missing column
// reads as nobody: nothing changes until it is there.

import type { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { noteSwallowed } from '@/lib/errors/swallowed';

type Db = ReturnType<typeof createServerClient>;

export async function isStoryEditor(supabase: Db, athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  const { data, error } = await supabase.from('athletes').select('is_story_editor').eq('id', athleteId).maybeSingle();
  if (!error && (data as { is_story_editor?: boolean } | null)?.is_story_editor === true) return true;
  // Given "שיתוף האימון" as a publisher in הרשאות (lib/access/grants) — the same door.
  const { readGrants } = await import('@/lib/access/grants');
  return ((await readGrants(supabase))[athleteId]?.content?.share ?? 0) >= 3;
}

/**
 * Everyone with the switch on; null only when the column is not there yet (no 129). A read that failed throws: the roles
 * screen would show the switch off for everybody, and the app sends it back with every save.
 */
export async function storyEditorIds(supabase: Db): Promise<string[] | null> {
  const { data, error } = await supabase.from('athletes').select('id').eq('is_story_editor', true);
  if (isMissingColumn(error)) return null;
  if (error) throw error;
  return ((data || []) as Array<{ id: string }>).map(a => a.id);
}

/**
 * Who is told about the quality morning (the 7:30 push, the photo folder): exactly the
 * people the screen opens for — every super user (the club's admin account included:
 * Ofer, 2026-10-20, "why didn't it reach admin?"), the super user's address, and every
 * story editor. One list, so a push never lands on someone the page then turns away.
 */
export async function qualitySessionRecipientIds(supabase: Db, superUserEmail: string): Promise<string[]> {
  const [supers, byEmail, editors] = await Promise.all([
    supabase.from('athletes').select('id').eq('is_super_user', true),
    supabase.from('athletes').select('id').eq('email', superUserEmail),
    // Not read: the super users are still told, as before.
    storyEditorIds(supabase).catch((err: unknown) => { noteSwallowed('quality-session.editors', err); return null; }),
  ]);
  return [...new Set([
    ...[...((supers.data || []) as Array<{ id: string }>), ...((byEmail.data || []) as Array<{ id: string }>)].map(a => a.id),
    ...(editors || []),
  ])];
}
