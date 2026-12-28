import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { joiningApproval } from '@/lib/athletes/joined';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { errorCode } from '@/lib/errors/swallowed';
import { resolveFeature } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { PACK_HISTORY_EPOCH } from '@/lib/groups/pack-history';
import { msg } from '@/lib/notifications/catalog';
import { firstNameOf } from '@/lib/packs/welcome';
import { CHANNEL_TYPE, getStreamServerClient, upsertStreamUsersFromAthletes } from '@/lib/stream/server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { isStaffRow } from '@/lib/youth/world';
import { chatExclusions } from './mutes';
import { groupChannelId, groupChatMembers } from './server';
import { withPackChat } from './switch';

/**
 * "X joined the pack", one line in the pack's chat (167b). Behind `pack_chat_joined_line`, OFF by default. Called by cron/tick.
 *
 * Not at the move itself: a line is written JOIN_SETTLES_MS after somebody came, and only if they are still there, so a
 * move that was undone at once leaves none in either pack. Nothing is written about leaving.
 *
 * Only about whoever is in the room themselves: a member who has the chat, did not leave it, is not staff, not a test
 * account and not under 21 (or of an unknown age, lib/youth/chat). A chat nobody opened yet is not opened for it.
 *
 * Nobody is told: `skip_push`, `silent` (no unread count), and it does not go through the route that sends our own pushes.
 * It is the joiner's own message (`type: 'system'`), so it goes with the rest of theirs when their account is erased.
 *
 * Once per join: the message's id is made of the pack, the person and when they came, and Stream refuses a second one,
 * also after it was deleted. So nothing is stored on our side.
 */
export const JOINED_LINE_FEATURE = 'pack_chat_joined_line' as const;
/** `pack_event` on the message: what a screen draws as a line and not as somebody's words. */
export const JOINED_LINE_EVENT = 'joined';
export const JOIN_SETTLES_MS = 10 * 60_000;
/** Runs that were missed are made up for this long; after it a line would be old news, also when the switch is turned on. */
export const JOIN_LINE_UNTIL_MS = 3 * 3_600_000;
/** Back in the pack within this time: they were never really out of it. */
export const AWAY_FOR_A_MOMENT_MS = 3_600_000;

export interface PackMove { group_id: string | null; from_date: string; created_at?: string | null }
export interface JoinDates { approved_at?: string | null; created_at?: string | null }

/** When this member of the pack came into it (ISO), or null when it is not known. `moves`: all of theirs. */
export function cameIntoPack(who: JoinDates, moves: readonly PackMove[], packId: string): string | null {
  const at = (m: PackMove) => (m.from_date.slice(0, 10) <= PACK_HISTORY_EPOCH ? 0 : Date.parse(m.created_at ?? '') || 0); // 0 = always
  const sorted = [...moves].sort((a, b) => at(a) - at(b));
  let i = sorted.length - 1;
  // A pack that was changed with no row of its own: nothing says when.
  if (i >= 0 && sorted[i].group_id !== packId) return null;
  while (i > 0) {
    const out = i - 1;
    let before = out;
    while (before >= 0 && sorted[before].group_id !== packId) before--;
    // The same pack twice in a row is one stay.
    if (before === out) { i = before; continue; }
    if (before < 0 || at(sorted[i]) - at(sorted[before + 1]) >= AWAY_FOR_A_MOMENT_MS) break;
    i = before;
  }
  const start = i >= 0 && at(sorted[i]) ? sorted[i].created_at! : null;
  // Never before they were let into the club: whoever chose a pack in the form waits for that. No start = in it from their first day.
  const joined = (who.approved_at ? joiningApproval(who) : who.created_at) ?? null;
  return start && joined ? (Date.parse(start) > Date.parse(joined) ? start : joined) : start ?? joined;
}

export const joinedLineId = (packId: string, athleteId: string, since: string) =>
  `joined-${createHash('sha256').update(`${packId}:${athleteId}:${Date.parse(since)}`).digest('hex').slice(0, 40)}`;

type Person = JoinDates & {
  id: string; name: string | null; group_id: string | null; status: string | null; approved: boolean | null;
  role: string | null; extra_roles: string[] | null; is_academy: boolean | null;
};
const PERSON = 'id, name, group_id, status, approved, approved_at, created_at, role, extra_roles, is_academy';

/** Whose line is due now. Throws when something was not read: the next run looks again. */
async function due(db: SupabaseClient, nowMs: number): Promise<Array<{ person: Person; packId: string; since: string }>> {
  const from = new Date(nowMs - JOIN_LINE_UNTIL_MS).toISOString();
  const [moved, approved, added] = await Promise.all([
    db.from('athlete_pack_history').select('athlete_id').gte('created_at', from),
    db.from('athletes').select('id').gte('approved_at', from),
    db.from('athletes').select('id').gte('created_at', from),
  ]);
  if (moved.error && !isSchemaMissing(moved.error)) throw moved.error;
  if (approved.error) throw approved.error;
  if (added.error) throw added.error;
  const ids = [...new Set([
    ...((moved.data ?? []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id),
    ...[...(approved.data ?? []), ...(added.data ?? [])].map((r) => (r as { id: string }).id),
  ])];
  if (!ids.length) return [];
  const [people, moves, tests] = await Promise.all([
    db.from('athletes').select(PERSON).in('id', ids),
    db.from('athlete_pack_history').select('athlete_id, group_id, from_date, created_at').in('athlete_id', ids),
    testAccountIds(db, { orThrow: true }),
  ]);
  if (people.error) throw people.error;
  if (moves.error && !isSchemaMissing(moves.error)) throw moves.error;
  const all = (moves.data ?? []) as Array<PackMove & { athlete_id: string }>;
  return ((people.data ?? []) as unknown as Person[]).flatMap((person) => {
    const packId = person.group_id;
    if (!packId || person.approved !== true || (person.status ?? 'active') !== 'active' || tests.has(person.id) || isStaffRow(person) || !firstNameOf(person.name)) return [];
    const since = cameIntoPack(person, all.filter((m) => m.athlete_id === person.id), packId);
    const age = nowMs - Date.parse(since ?? '');
    return since && age >= JOIN_SETTLES_MS && age < JOIN_LINE_UNTIL_MS ? [{ person, packId, since }] : [];
  });
}

/** Is this person in the chat of the pack? Throws when it was not read. */
async function inTheRoom(db: SupabaseClient, packId: string, athleteId: string): Promise<boolean> {
  const roster = await groupChatMembers(db, packId);
  if (!roster?.ids.includes(athleteId)) return false;
  const { left, readFailed } = await chatExclusions(db, packId, [athleteId]);
  if (readFailed) throw new Error('who left the chat was not read');
  return !left.has(athleteId) && (await withPackChat(db, { ids: [athleteId] })).ids.length > 0;
}

/** Writes the lines that are due. How many were written now. */
export async function runJoinedLines(db: SupabaseClient, now: Date): Promise<number> {
  // The switch first: while nobody has it, nothing else is read and nothing can fail.
  const { rows, failed } = await readEnablementRows([JOINED_LINE_FEATURE], db);
  if (failed || !rows?.some((r) => r.enabled)) return 0;
  const list = await due(db, now.getTime());
  if (!list.length) return 0;
  const stream = getStreamServerClient();
  let written = 0;
  for (const { person, packId, since } of list) {
    const facts = { id: person.id, groupId: packId, role: person.role, extraRoles: person.extra_roles ?? [], isAcademy: !!person.is_academy };
    if (!resolveFeature(JOINED_LINE_FEATURE, rows, facts).enabled) continue;
    try {
      if (!(await inTheRoom(db, packId, person.id))) continue;
      await upsertStreamUsersFromAthletes(stream, db, [person.id]);
      await stream.channel(CHANNEL_TYPE, groupChannelId(packId)).sendMessage({
        id: joinedLineId(packId, person.id, since), type: 'system', user_id: person.id, silent: true, pack_event: JOINED_LINE_EVENT,
        // One text for the whole room, so Hebrew; a screen may say it in its reader's language by `pack_event`.
        text: msg('he', 'packChat.joined', { name: firstNameOf(person.name) }),
      } as never, { skip_push: true });
      written++;
    } catch (err) {
      // There already, or a chat nobody opened yet: as it should be.
      if (/already exists|does not exist|can't find channel|not found/i.test(String(err))) continue;
      console.error('pack chat: the joined line was not written:', errorCode(err));
    }
  }
  return written;
}
