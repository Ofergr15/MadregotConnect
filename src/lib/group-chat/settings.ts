import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Group chat mute / leave (task 220, migration 370 `group_chat_member_settings`).
 *
 * Membership of a group chat is derived from `groups` (members, leaders, coaches, the manager
 * seat); this table only SUBTRACTS from it, per member:
 *  - muted: still in the room, reads and writes as before, but no push for this chat.
 *  - left:  out of the room — not on the chat list, not in the Stream channel, no push.
 *           The chat is still theirs to come back to (DELETE /api/group-chat/leave).
 *
 * Every read fails OPEN (missing table, read error → nobody muted, nobody left), because
 * migrations here are pasted by hand and an unapplied one must not empty a chat.
 */

const TABLE = 'group_chat_member_settings';

/** "Always" is a date nobody reaches, so one `muted_until > now` comparison answers every case. */
export const MUTE_FOREVER = '9999-12-31T00:00:00.000Z';

export const MUTE_DURATIONS = ['8h', '1w', 'always'] as const;
export type MuteDuration = (typeof MUTE_DURATIONS)[number];

const HOUR = 3600_000;

/** When a mute chosen at `now` ends. */
export function muteUntil(duration: MuteDuration, now: Date): string {
  if (duration === 'always') return MUTE_FOREVER;
  const ms = duration === '8h' ? 8 * HOUR : 7 * 24 * HOUR;
  return new Date(now.getTime() + ms).toISOString();
}

export function parseMuteDuration(raw: unknown): MuteDuration | null {
  return MUTE_DURATIONS.includes(raw as MuteDuration) ? (raw as MuteDuration) : null;
}

/** Muted right now. A mute that ran out is just "not muted" — nothing has to clear it. */
export function isMutedAt(mutedUntil: string | null | undefined, now: Date): boolean {
  if (!mutedUntil) return false;
  const t = Date.parse(mutedUntil);
  return Number.isFinite(t) && t > now.getTime();
}

export function settingsUnmigrated(e: { code?: string; message?: string } | null | undefined): boolean {
  if (!e) return false;
  return e.code === '42P01' || e.code === 'PGRST205' || (e.message || '').includes(TABLE);
}

export const settingsUnmigratedResponse = () =>
  NextResponse.json({ error: 'group chat settings not migrated yet (370)', migrated: false }, { status: 503 });

export interface ChatMemberSetting { mutedUntil: string | null; leftAt: string | null }

/** Settings rows for one group (optionally only some members). Null = the table can't be read. */
export async function readChatSettings(
  db: SupabaseClient, groupId: string, athleteIds?: readonly string[],
): Promise<Map<string, ChatMemberSetting> | null> {
  try {
    let q = db.from(TABLE).select('athlete_id, muted_until, left_at').eq('group_id', groupId);
    if (athleteIds) {
      if (athleteIds.length === 0) return new Map();
      q = q.in('athlete_id', [...athleteIds]);
    }
    const { data, error } = await q;
    if (error) return null;
    return new Map(((data || []) as Array<{ athlete_id: string; muted_until: string | null; left_at: string | null }>)
      .map((r) => [r.athlete_id, { mutedUntil: r.muted_until, leftAt: r.left_at }]));
  } catch {
    return null;
  }
}

/** Who in `members` is muted right now and who has left. Fails open: both empty. */
export async function chatExclusions(
  db: SupabaseClient, groupId: string, members: readonly string[], now = new Date(),
): Promise<{ muted: Set<string>; left: Set<string> }> {
  const map = await readChatSettings(db, groupId, members);
  const muted = new Set<string>();
  const left = new Set<string>();
  for (const [id, s] of map ?? []) {
    if (s.leftAt) left.add(id);
    else if (isMutedAt(s.mutedUntil, now)) muted.add(id);
  }
  return { muted, left };
}

/** One member's settings across many groups (the chat list). Fails open: empty map. */
export async function settingsForMember(
  db: SupabaseClient, athleteId: string, groupIds: readonly string[],
): Promise<Map<string, ChatMemberSetting>> {
  if (groupIds.length === 0) return new Map();
  try {
    const { data, error } = await db.from(TABLE).select('group_id, muted_until, left_at')
      .eq('athlete_id', athleteId).in('group_id', [...groupIds]);
    if (error) return new Map();
    return new Map(((data || []) as Array<{ group_id: string; muted_until: string | null; left_at: string | null }>)
      .map((r) => [r.group_id, { mutedUntil: r.muted_until, leftAt: r.left_at }]));
  } catch {
    return new Map();
  }
}

/**
 * Write one member's row. Only the fields given change; the others keep their value
 * (read-then-upsert, so muting doesn't clear a leave or the other way round).
 * Returns the error (`settingsUnmigrated` tells a missing table apart).
 */
export async function writeChatSetting(
  db: SupabaseClient, groupId: string, athleteId: string, patch: Partial<ChatMemberSetting>,
): Promise<{ error: { code?: string; message?: string } | null; setting: ChatMemberSetting | null }> {
  const { data: existing, error: readErr } = await db.from(TABLE).select('muted_until, left_at')
    .eq('group_id', groupId).eq('athlete_id', athleteId).maybeSingle();
  if (readErr) return { error: readErr, setting: null };
  const prev = existing as { muted_until: string | null; left_at: string | null } | null;
  const next: ChatMemberSetting = {
    mutedUntil: patch.mutedUntil !== undefined ? patch.mutedUntil : prev?.muted_until ?? null,
    leftAt: patch.leftAt !== undefined ? patch.leftAt : prev?.left_at ?? null,
  };
  const { error } = await db.from(TABLE).upsert({
    group_id: groupId, athlete_id: athleteId, muted_until: next.mutedUntil, left_at: next.leftAt,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'group_id,athlete_id' });
  return { error: error ?? null, setting: error ? null : next };
}
