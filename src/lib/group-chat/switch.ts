import type { SupabaseClient } from '@supabase/supabase-js';
import { readEnablementRows } from '@/lib/features/server';
import { resolveFeature, type FeatureKey } from '@/lib/features/flags';

/** The switch of the pack chat, in the app and on /chat. The server holds it too, not only the screens. */
export const PACK_CHAT_SWITCH: FeatureKey = 'native_pack_chat';
/** Either of these opens a screen on the pack chat; the second is the older app screen (POST /api/academy/threads, kind 'pack'). */
export const ANY_PACK_CHAT_SWITCH: readonly FeatureKey[] = [PACK_CHAT_SWITCH, 'academy_pack_chat'];

const CHUNK = 100;
type Row = { id: string; group_id?: string | null; role?: string | null; extra_roles?: string[] | null; is_academy?: boolean | null };

/**
 * Of these people, who has the pack chat switched on (any one of `features`). One read of the switch rows, and one of
 * the people. THROWS when a read failed: "not known" is neither a yes nor "you do not have it".
 */
export async function havePackChat(
  db: SupabaseClient, athleteIds: readonly string[], features: readonly FeatureKey[] = [PACK_CHAT_SWITCH],
): Promise<Set<string>> {
  const ids = [...new Set(athleteIds)].filter(Boolean);
  if (!ids.length) return new Set();
  const pages = Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, i) => ids.slice(i * CHUNK, (i + 1) * CHUNK));
  const [{ rows, failed }, ...people] = await Promise.all([
    readEnablementRows(features, db),
    ...pages.map((page) => db.from('athletes').select('id, group_id, role, extra_roles, is_academy').in('id', page)),
  ]);
  if (failed) throw new Error('pack chat switch not read');
  const on = new Set<string>();
  for (const { data, error } of people) {
    if (error) throw new Error(`pack chat switch: people not read: ${error.message}`);
    for (const a of (data ?? []) as Row[]) {
      const facts = { id: String(a.id), groupId: a.group_id ? String(a.group_id) : null, role: a.role, extraRoles: a.extra_roles ?? [], isAcademy: !!a.is_academy };
      if (features.some((f) => resolveFeature(f, rows ?? [], facts).enabled)) on.add(facts.id);
    }
  }
  return on;
}

/**
 * Of a pack's roster, who is put in the room: only people who can open it (either switch). Somebody put there without a
 * screen for it gets a number on the app icon and nothing to read. Throws like havePackChat: not read, nobody is put in or taken out.
 */
export async function withPackChat<R extends { ids: string[] }>(db: SupabaseClient, roster: R): Promise<R> {
  const having = await havePackChat(db, roster.ids, ANY_PACK_CHAT_SWITCH);
  return { ...roster, ids: roster.ids.filter((id) => having.has(id)) };
}

/** One person. Throws like havePackChat. */
export async function hasPackChat(db: SupabaseClient, athleteId: string, features?: readonly FeatureKey[]): Promise<boolean> {
  return (await havePackChat(db, [athleteId], features)).has(athleteId);
}
