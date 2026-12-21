import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Group chat mute / leave, one table: `group_chat_mutes` (migration 370, #305) with the columns
 * migration 385 adds (task 220): `muted`, `muted_until`, `left_at`, `updated_at`.
 *
 * Membership of a group chat is derived from `groups`; a row here only SUBTRACTS from it, per member:
 *  - muted: still in the room, reads and writes as before, but no push for this chat.
 *           `muted_until` NULL = no end ("always", and every row 370 wrote); a past time = not muted.
 *  - left:  out of the room: not on the chat list, not in the Stream channel, no push.
 *           The chat is still theirs to come back to (DELETE /api/group-chat/leave).
 * A row that is neither muted nor left is deleted, so a 370-era reader still reads "row = muted".
 *
 * Rules, pinned by groupChatMutes.test.ts and groupChatMuteLeave.test.ts:
 * - Reads FAIL OPEN: a missing table or any error means "nobody muted, nobody left", because a
 *   broken read must never silence or empty a chat. While 385 is unapplied (370 only) every row
 *   reads as an endless mute, which is exactly what 370 meant.
 * - Writes say so: `unavailable` while the table (or, for timed mute / leave, 385's columns) is
 *   missing; the routes answer 503. The on/off mute (PUT) keeps working on 370 alone.
 */
const TABLE = 'group_chat_mutes';
const MISSING_TABLE = new Set(['42P01', 'PGRST205']);
const MISSING_COLUMN = new Set(['42703', 'PGRST204']);

type DbError = { code?: string; message?: string } | null | undefined;

export function isMissingTable(err: DbError): boolean {
  if (!err) return false;
  return MISSING_TABLE.has(err.code ?? '') || (/group_chat_mutes/.test(err.message ?? '') && /does not exist|schema cache/.test(err.message ?? '') && !/column/.test(err.message ?? ''));
}

/** 370 is there, 385's columns are not. */
export function isMissingColumn(err: DbError): boolean {
  if (!err) return false;
  return MISSING_COLUMN.has(err.code ?? '') || /column .* does not exist/.test(err.message ?? '');
}

/** Table or columns missing: the feature is not migrated yet (503), as opposed to a real failure. */
export const unmigrated = (err: DbError) => isMissingTable(err) || isMissingColumn(err);

export const unmigratedResponse = () =>
  NextResponse.json({ error: 'group chat mute/leave not migrated yet (385)', migrated: false }, { status: 503 });

export const MUTE_DURATIONS = ['8h', '1w', 'always'] as const;
export type MuteDuration = (typeof MUTE_DURATIONS)[number];

const HOUR = 3600_000;

/** When a mute chosen at `now` ends; null = never ("always"). */
export function muteUntil(duration: MuteDuration, now: Date): string | null {
  if (duration === 'always') return null;
  const ms = duration === '8h' ? 8 * HOUR : 7 * 24 * HOUR;
  return new Date(now.getTime() + ms).toISOString();
}

export function parseMuteDuration(raw: unknown): MuteDuration | null {
  return MUTE_DURATIONS.includes(raw as MuteDuration) ? (raw as MuteDuration) : null;
}

export interface ChatMemberSetting { muted: boolean; mutedUntil: string | null; leftAt: string | null }

/** Muted right now. A mute that ran out is just "not muted": nothing has to clear it. */
export function isMutedAt(s: Pick<ChatMemberSetting, 'muted' | 'mutedUntil'> | null | undefined, now: Date): boolean {
  if (!s?.muted) return false;
  if (!s.mutedUntil) return true;
  const t = Date.parse(s.mutedUntil);
  return Number.isFinite(t) && t > now.getTime();
}

type Row = { athlete_id: string; group_id: string; muted?: boolean | null; muted_until?: string | null; left_at?: string | null };
const FULL = 'athlete_id, group_id, muted, muted_until, left_at';
const BASIC = 'athlete_id, group_id';

const toSetting = (r: Row): ChatMemberSetting => ({
  // 370-only rows (no `muted` column yet) are endless mutes.
  muted: r.muted ?? true, mutedUntil: r.muted_until ?? null, leftAt: r.left_at ?? null,
});

/** Rows for a filter, falling back to 370's columns while 385 is unapplied. Null = can't read. */
async function readRows(
  db: SupabaseClient, filter: (q: ReturnType<ReturnType<SupabaseClient['from']>['select']>) => PromiseLike<{ data: unknown; error: DbError }>,
): Promise<Row[] | null> {
  try {
    let { data, error } = await filter(db.from(TABLE).select(FULL));
    if (error && isMissingColumn(error)) ({ data, error } = await filter(db.from(TABLE).select(BASIC)));
    // Unmigrated table = nobody muted or left yet (a real answer, not a failure).
    if (error && isMissingTable(error)) return [];
    if (error) return null;
    return (data || []) as Row[];
  } catch {
    return null;
  }
}

/** Settings rows for one group (optionally only some members). Empty on any failure. */
export async function readChatSettings(
  db: SupabaseClient, groupId: string, athleteIds?: readonly string[],
): Promise<Map<string, ChatMemberSetting>> {
  if (athleteIds && athleteIds.length === 0) return new Map();
  const rows = await readRows(db, (q) => {
    const byGroup = q.eq('group_id', groupId);
    return athleteIds ? byGroup.in('athlete_id', [...athleteIds]) : byGroup;
  });
  return new Map((rows ?? []).map((r) => [r.athlete_id, toSetting(r)]));
}

/** One member's settings for their chats (all of them, or only `groupIds`). Empty on any failure. */
export async function settingsForMember(
  db: SupabaseClient, athleteId: string | null, groupIds?: readonly string[],
): Promise<Map<string, ChatMemberSetting>> {
  if (!athleteId || (groupIds && groupIds.length === 0)) return new Map();
  const rows = await readRows(db, (q) => {
    const byMe = q.eq('athlete_id', athleteId);
    return groupIds ? byMe.in('group_id', [...groupIds]) : byMe;
  });
  return new Map((rows ?? []).map((r) => [r.group_id, toSetting(r)]));
}

/**
 * Who in `members` is muted right now and who has left. On a read failure both sets are empty and
 * `readFailed` is true: fine for push (fails open), but a READ gate must deny on it (Q-097).
 */
export async function chatExclusions(
  db: SupabaseClient, groupId: string, members: readonly string[], now = new Date(),
): Promise<{ muted: Set<string>; left: Set<string>; readFailed: boolean }> {
  const muted = new Set<string>();
  const left = new Set<string>();
  if (members.length === 0) return { muted, left, readFailed: false };
  const rows = await readRows(db, (q) => q.eq('group_id', groupId).in('athlete_id', [...members]));
  if (!rows) return { muted, left, readFailed: true };
  const map = new Map(rows.map((r) => [r.athlete_id, toSetting(r)]));
  for (const [id, s] of map) {
    if (s.leftAt) left.add(id);
    else if (isMutedAt(s, now)) muted.add(id);
  }
  return { muted, left, readFailed: false };
}

/** Of these recipients, who muted this group right now. Empty on any failure. */
export async function mutedAmong(db: SupabaseClient, groupId: string, athleteIds: readonly string[], now = new Date()): Promise<Set<string>> {
  return (await chatExclusions(db, groupId, athleteIds, now)).muted;
}

/** The groups this athlete has muted right now. Empty on any failure. */
export async function mutedGroupsOf(db: SupabaseClient, athleteId: string | null, now = new Date()): Promise<Set<string>> {
  const map = await settingsForMember(db, athleteId);
  return new Set([...map].filter(([, s]) => isMutedAt(s, now)).map(([g]) => g));
}

/**
 * Write one member's row. Only the fields given change; the others keep their value
 * (read-then-write, so muting doesn't clear a leave or the other way round). A row left
 * neither muted nor left is deleted. Needs 385; the error tells `unmigrated` apart.
 */
export async function writeChatSetting(
  db: SupabaseClient, groupId: string, athleteId: string, patch: Partial<ChatMemberSetting>,
): Promise<{ error: DbError; setting: ChatMemberSetting | null }> {
  const { data: existing, error: readErr } = await db.from(TABLE).select('muted, muted_until, left_at')
    .eq('group_id', groupId).eq('athlete_id', athleteId).maybeSingle();
  if (readErr) return { error: readErr, setting: null };
  const prev = existing as { muted: boolean | null; muted_until: string | null; left_at: string | null } | null;
  const next: ChatMemberSetting = {
    muted: patch.muted !== undefined ? patch.muted : prev?.muted ?? false,
    mutedUntil: patch.mutedUntil !== undefined ? patch.mutedUntil : prev?.muted_until ?? null,
    leftAt: patch.leftAt !== undefined ? patch.leftAt : prev?.left_at ?? null,
  };
  if (!next.muted) next.mutedUntil = null;
  if (!next.muted && !next.leftAt) {
    const { error } = await db.from(TABLE).delete().eq('group_id', groupId).eq('athlete_id', athleteId);
    return { error: error ?? null, setting: error ? null : next };
  }
  const { error } = await db.from(TABLE).upsert({
    group_id: groupId, athlete_id: athleteId, muted: next.muted, muted_until: next.mutedUntil, left_at: next.leftAt,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'athlete_id,group_id' });
  return { error: error ?? null, setting: error ? null : next };
}

export type MuteWrite = 'ok' | 'unavailable' | 'failed';

/**
 * The b27 on/off mute (PUT /api/group-chat/mute). On = an endless mute, off = no mute (timed or not);
 * a leave on the row is kept. Works on 370 alone: without 385's columns it falls back to 370's
 * "row = muted" insert / delete.
 */
export async function setMuted(db: SupabaseClient, athleteId: string, groupId: string, muted: boolean): Promise<MuteWrite> {
  const { error } = await writeChatSetting(db, groupId, athleteId, { muted, mutedUntil: null });
  if (!error) return 'ok';
  if (isMissingTable(error)) return 'unavailable';
  if (!isMissingColumn(error)) return 'failed';
  const q = muted
    ? db.from(TABLE).upsert({ athlete_id: athleteId, group_id: groupId }, { onConflict: 'athlete_id,group_id', ignoreDuplicates: true })
    : db.from(TABLE).delete().eq('athlete_id', athleteId).eq('group_id', groupId);
  const { error: legacyErr } = await q;
  if (!legacyErr) return 'ok';
  return isMissingTable(legacyErr) ? 'unavailable' : 'failed';
}
